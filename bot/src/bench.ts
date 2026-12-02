// SNAPFILL latency benchmark. Runs the solver in-process, opens real orders on Base Sepolia (one at a
// time, or in bursts sent back to back with --burst), and times every leg of the loop:
//
//   open (Base) -> fill (Unichain, by the solver) -> react (Lasna) -> settle (Base, Reactive callback)
//
// Results go to deployments/benchmarks/<timestamp>/ as runs.json, runs.csv and summary.md.
//
//   npm run bench -- --runs 20
//   npm run bench -- --runs 50 --burst 5     # 10 bursts of 5 orders in flight together
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { formatEther, maxUint256, nonceManager, parseEventLogs, type Hash, type Hex } from "viem";
import { erc20Abi, originSettlerAbi, payableAbi, snapfillReactiveAbi } from "./abi.js";
import { FeeCache, LocalNonce } from "./fees.js";
import { findReactTx, writeReport, type Run } from "./report.js";
import { addr, base, num, pub, ROOT, solverAccount, userAccount, wallet } from "./config.js";
import { runSolver, type FillRecord } from "./solver.js";
import { blockTimestamp, log, sendWithRetry, short, sleep, stats, waitReceipt } from "./util.js";

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};

const RUNS = arg("runs", 20);
const IN_AMOUNT = BigInt(arg("in", 10_000_000)); // 10 sfUSD
const OUT_AMOUNT = BigInt(arg("out", 9_990_000)); // 9.99 sfUSD (0.1% solver fee)
const GAP_MS = arg("gap", 2_000);
const BURST = Math.max(1, arg("burst", 1)); // orders sent back to back, then followed together
const TIMEOUT_MS = arg("timeout", 120_000);
const POLL_MS = num("BENCH_POLL_MS", 200);


const fills = new Map<Hex, FillRecord>();
/** open() uses about 170k gas; a fixed limit skips eth_estimateGas. */
const OPEN_GAS = 350_000n;
let baseFees: FeeCache;
let baseNonce: LocalNonce;

async function preflight() {
  const me = userAccount.address;
  log("bench", `user ${me}, solver ${solverAccount.address}`);
  const [rcBal, rcDebt, osBal, osDebt] = await Promise.all([
    pub.lasna.getBalance({ address: addr.reactive }),
    pub.lasna.readContract({ address: addr.lasnaSystem, abi: payableAbi, functionName: "debt", args: [addr.reactive] }),
    pub.base.getBalance({ address: addr.originSettler }),
    pub.base.readContract({ address: addr.baseCallbackProxy, abi: payableAbi, functionName: "debt", args: [addr.originSettler] }),
  ]);
  log("bench", `SnapfillReactive: ${formatEther(rcBal)} lREACT, debt ${formatEther(rcDebt)}`);
  log("bench", `OriginSettler:    ${formatEther(osBal)} ETH for callbacks, debt ${formatEther(osDebt)}`);
  if (rcDebt > 0n || osDebt > 0n) throw new Error("A contract has unpaid fees; top it up first (README > If it stalls).");

  const bal = await pub.base.readContract({ address: addr.baseToken, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  if (bal < IN_AMOUNT * BigInt(RUNS)) {
    const h = await sendWithRetry(() =>
      wallet.userBase.writeContract({ address: addr.baseToken, abi: erc20Abi, functionName: "mint", args: [me, 10_000_000_000n] }),
    );
    await waitReceipt(pub.base, h);
    log("setup", "minted 10,000 test sfUSD for the user on Base Sepolia");
  }
  const allowance = await pub.base.readContract({
    address: addr.baseToken,
    abi: erc20Abi,
    functionName: "allowance",
    args: [me, addr.originSettler],
  });
  if (allowance < IN_AMOUNT * BigInt(RUNS)) {
    const h = await sendWithRetry(() =>
      wallet.userBase.writeContract({
        address: addr.baseToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [addr.originSettler, maxUint256],
      }),
    );
    await waitReceipt(pub.base, h);
    log("setup", "approved OriginSettler to spend user sfUSD");
  }
}

// One shared watcher finds Reactive requests on Lasna and repayments on Base for every order in flight,
// so the RPC load stays the same whether one order or ten are open at once.
const seenReact = new Map<Hex, { at: number; tx: Hash; block: bigint }>();
const seenSettle = new Map<Hex, { at: number; tx: Hash; block: bigint }>();
function startWatcher(signal: AbortSignal, from: { base: bigint; lasna: bigint }) {
  let baseCur = from.base;
  let lasnaCur = from.lasna;
  const back = (n: bigint) => (n > 2n ? n - 2n : 0n); // re-read two blocks in case a node lagged
  return (async () => {
    while (!signal.aborted) {
      try {
        const [bh, lh] = await Promise.all([pub.base.getBlockNumber(), pub.lasna.getBlockNumber()]);
        const [st, r] = await Promise.all([
          bh >= baseCur ? pub.base.getLogs({ address: addr.originSettler, event: originSettlerAbi[1], fromBlock: back(baseCur), toBlock: bh }) : [],
          lh >= lasnaCur ? pub.lasna.getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], fromBlock: back(lasnaCur), toBlock: lh }) : [],
        ]);
        const now = Date.now();
        for (const l of r) if (!seenReact.has(l.args.orderId!)) seenReact.set(l.args.orderId!, { at: now, tx: l.transactionHash, block: l.blockNumber });
        for (const l of st) if (!seenSettle.has(l.args.orderId!)) seenSettle.set(l.args.orderId!, { at: now, tx: l.transactionHash, block: l.blockNumber });
        baseCur = bh + 1n;
        lasnaCur = lh + 1n;
      } catch (e) {
        // A lagging load-balanced RPC node; try again on the next poll.
        log("watch", `poll retry: ${String((e as Error).message).split("\n")[0]}`);
      }
      await sleep(POLL_MS);
    }
  })();
}

/** Sends one open() without waiting for it, so a burst of orders lands in consecutive blocks. */
async function sendOpen(i: number): Promise<Run> {
  const run: Run = { i, ok: false };
  const deadline = Math.floor(Date.now() / 1000) + 600;
  run.openSentAt = Date.now();
  run.openTx = await sendWithRetry(
    () =>
      wallet.userBase.writeContract({
        address: addr.originSettler,
        abi: originSettlerAbi,
        functionName: "open",
        args: [addr.baseToken, IN_AMOUNT, addr.uniToken, OUT_AMOUNT, userAccount.address, deadline],
        gas: OPEN_GAS,
        nonce: baseNonce.take(),
        ...baseFees.get(),
      }),
    () => {
      nonceManager.reset({ address: userAccount.address, chainId: base.id });
      return baseNonce.sync();
    },
  );
  return run;
}

let otherSolver = false;

/** Follows one sent order to repayment (or a timeout) and records every leg. */
async function track(run: Run): Promise<Run> {
  const i = run.i;
  const openRcpt = await waitReceipt(pub.base, run.openTx!);
  run.openConfirmedAt = Date.now();
  const opened = parseEventLogs({ abi: originSettlerAbi, logs: openRcpt.logs, eventName: "Open" });
  const orderId = opened[0]?.args.orderId;
  if (!orderId) throw new Error("open receipt has no Open event");
  run.orderId = orderId;
  log(`#${i}`, `opened ${short(orderId)}`);

  const until = Date.now() + TIMEOUT_MS;
  let fillBlock: bigint | undefined;
  while (Date.now() < until && !seenSettle.has(orderId)) await sleep(50);
  const f = fills.get(orderId);
  if (f) {
    run.fillTx = f.fillTx;
    run.fillSentAt = f.fillSentAt;
    run.fillConfirmedAt = f.fillConfirmedAt;
    fillBlock = f.fillBlock;
  }
  const r = seenReact.get(orderId);
  const st = seenSettle.get(orderId);
  // A Reactive request only counts as "seen first" if it was found before the repayment.
  if (r && (!st || r.at <= st.at)) run.reactSeenAt = r.at;
  run.reactTx = r?.tx;
  if (st) {
    run.settleSeenAt = st.at;
    run.settleTx = st.tx;
  }
  if (run.settleTx && !run.fillTx) {
    // Repaid on Base, but not for a fill this run made: another solver with access to the order filled it first.
    run.error = "filled by another solver";
    otherSolver = true;
    log(`#${i}`, `SKIPPED: repaid for a fill this benchmark did not make. Another solver is running (is Railway paused?)`);
    return run;
  }
  if (!run.settleTx || !run.fillTx) {
    run.error = !run.fillTx ? "not filled" : !run.reactTx ? "no Reactive settlement request" : "callback not delivered";
    log(`#${i}`, `TIMEOUT: ${run.error}`);
    return run;
  }
  // The settlement was seen before the Lasna RPC returned the Reactive log. The Reactive transaction
  // exists (nothing else can trigger the callback), so look up its hash for the record.
  for (let k = 0; k < 10 && !run.reactTx; k++) {
    run.reactTx = seenReact.get(orderId)?.tx;
    if (!run.reactTx) await sleep(1000);
  }
  const reactBlock = seenReact.get(orderId)?.block;
  // Block timestamps are a secondary cross-check, read after the timing is done.
  [run.openBlockTs, run.fillBlockTs, run.reactBlockTs, run.settleBlockTs] = await Promise.all([
    blockTimestamp(pub.base, openRcpt.blockNumber),
    blockTimestamp(pub.unichain, fillBlock),
    blockTimestamp(pub.lasna, reactBlock),
    blockTimestamp(pub.base, st?.block),
  ]);
  run.ok = true;
  log(
    `#${i}`,
    `settled: fill→react ${run.reactSeenAt ? run.reactSeenAt - run.fillConfirmedAt! : "?"} ms, ` +
      `fill→settle ${run.settleSeenAt! - run.fillConfirmedAt!} ms (from submit ${run.settleSeenAt! - run.fillSentAt!} ms), ` +
      `open→settle ${run.settleSeenAt! - run.openSentAt!} ms`,
  );
  return run;
}

async function main() {
  const startedAt = new Date();
  await preflight();
  baseFees = new FeeCache(pub.base, "Base");
  await baseFees.start();
  baseNonce = new LocalNonce(pub.base, userAccount.address);
  await baseNonce.sync();

  const ac = new AbortController();
  let ready!: () => void;
  const solverReady = new Promise<void>((r) => (ready = r));
  const solverDone = runSolver({ signal: ac.signal, onFill: (f) => fills.set(f.orderId, f), onReady: ready });
  await solverReady; // the solver is watching from the current block before the first order is opened

  const watchAc = new AbortController();
  const [b0, l0] = await Promise.all([pub.base.getBlockNumber(), pub.lasna.getBlockNumber()]);
  const watcher = startWatcher(watchAc.signal, { base: b0, lasna: l0 });

  const runs: Run[] = [];
  let stop = false;
  process.on("SIGINT", () => {
    log("bench", "stopping after this batch; the report will cover the finished runs");
    stop = true;
  });
  for (let i = 1; i <= RUNS && !stop; i += BURST) {
    const ids = Array.from({ length: Math.min(BURST, RUNS - i + 1) }, (_, k) => i + k);
    if (BURST > 1) log("bench", `burst of ${ids.length}: orders #${ids[0]}–#${ids[ids.length - 1]} sent back to back`);
    const sent: (Run | { i: number; err: string })[] = [];
    for (const n of ids) {
      try {
        sent.push(await sendOpen(n));
      } catch (e) {
        await baseNonce.sync().catch(() => {});
        sent.push({ i: n, err: String((e as Error).message).split("\n")[0] ?? "send failed" });
      }
    }
    const done = await Promise.all(
      sent.map(async (s) => {
        if ("err" in s) {
          log(`#${s.i}`, `error: ${s.err}`);
          return { i: s.i, ok: false, error: s.err } as Run;
        }
        try {
          return await track(s);
        } catch (e) {
          const msg = String((e as Error).message).split("\n")[0];
          log(`#${s.i}`, `error: ${msg}`);
          return { ...s, ok: false, error: msg };
        }
      }),
    );
    runs.push(...done);
    if (otherSolver) {
      log("bench", "STOPPED: another solver is filling these orders, so the timings would not be this solver's.");
      log("bench", "Stop the other solver (Railway: remove the Active deployment), then run the benchmark again.");
      process.exitCode = 1;
      break;
    }
    if (i + BURST <= RUNS && !stop) await sleep(GAP_MS);
  }
  watchAc.abort();
  await watcher;
  ac.abort();
  baseFees.stop();
  await solverDone.catch(() => {});
  const dir = resolve(ROOT, "deployments/benchmarks", startedAt.toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeReport(
    dir,
    { startedAt: startedAt.toISOString(), inAmount: String(IN_AMOUNT), outAmount: String(OUT_AMOUNT), gapMs: GAP_MS, pollMs: POLL_MS, burst: BURST },
    runs,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
