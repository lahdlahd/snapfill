// SNAPFILL latency benchmark. Runs the solver in-process, opens real orders on Base Sepolia one at a
// time, and times every leg of the loop:
//
//   open (Base) -> fill (Unichain, by the solver) -> react (Lasna) -> settle (Base, Reactive callback)
//
// Results go to deployments/benchmarks/<timestamp>/ as runs.json, runs.csv and summary.md.
//
//   npm run bench -- --runs 20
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

async function runOne(i: number): Promise<Run> {
  const run: Run = { i, ok: false };
  const lasnaFrom = await pub.lasna.getBlockNumber();
  const baseFrom = await pub.base.getBlockNumber();

  // 1. open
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
  const openRcpt = await waitReceipt(pub.base, run.openTx);
  run.openConfirmedAt = Date.now();
  const opened = parseEventLogs({ abi: originSettlerAbi, logs: openRcpt.logs, eventName: "Open" });
  const orderId = opened[0]?.args.orderId;
  if (!orderId) throw new Error("open receipt has no Open event");
  run.orderId = orderId;
  log(`#${i}`, `opened ${short(orderId)}`);

  // 2-4. wait for fill (solver), react (Lasna), settle (Base)
  const until = Date.now() + TIMEOUT_MS;
  let reactBlock: bigint | undefined;
  let settleBlock: bigint | undefined;
  let fillBlock: bigint | undefined;
  while (Date.now() < until) {
    try {
      const f = fills.get(orderId);
      if (f && !run.fillTx) {
        run.fillTx = f.fillTx;
        run.fillSentAt = f.fillSentAt;
        run.fillConfirmedAt = f.fillConfirmedAt;
        fillBlock = f.fillBlock;
      }
      if (run.fillTx) {
        // Lasna and Base are polled in parallel: one round trip per cycle.
        const [r, st] = await Promise.all([
          run.reactTx
            ? Promise.resolve([])
            : pub.lasna.getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], args: { orderId }, fromBlock: lasnaFrom }),
          pub.base.getLogs({ address: addr.originSettler, event: originSettlerAbi[1], args: { orderId }, fromBlock: baseFrom }),
        ]);
        const now = Date.now();
        if (r[0] && !run.reactTx) {
          run.reactSeenAt = now;
          run.reactTx = r[0].transactionHash;
          reactBlock = r[0].blockNumber;
        }
        if (st[0]) {
          run.settleSeenAt = now;
          run.settleTx = st[0].transactionHash;
          settleBlock = st[0].blockNumber;
          break;
        }
      }
    } catch (e) {
      // A lagging load-balanced RPC node; try again on the next poll.
      log(`#${i}`, `poll retry: ${String((e as Error).message).split("\n")[0]}`);
    }
    await sleep(POLL_MS);
  }
  if (!run.settleTx) {
    run.error = !run.fillTx ? "not filled" : !run.reactTx ? "no Reactive settlement request" : "callback not delivered";
    log(`#${i}`, `TIMEOUT: ${run.error}`);
    return run;
  }
  // The settlement was seen before the Lasna RPC returned the Reactive log. The Reactive transaction
  // exists (nothing else can trigger the callback), so look up its hash for the record. No pickup time
  // is recorded for this run, because the moment it was first visible is unknown.
  for (let k = 0; k < 10 && !run.reactTx; k++) {
    try {
      run.reactTx = await findReactTx(orderId, lasnaFrom);
    } catch {}
    if (!run.reactTx) await sleep(1000);
  }
  if (run.reactTx && reactBlock === undefined) {
    reactBlock = (await pub.lasna.getTransactionReceipt({ hash: run.reactTx }).catch(() => undefined))?.blockNumber;
  }
  // Block timestamps are a secondary cross-check, read after the timing is done. Load-balanced public
  // RPCs can briefly not know a block that another node just returned, so these retry and may be absent.
  [run.openBlockTs, run.fillBlockTs, run.reactBlockTs, run.settleBlockTs] = await Promise.all([
    blockTimestamp(pub.base, openRcpt.blockNumber),
    blockTimestamp(pub.unichain, fillBlock),
    blockTimestamp(pub.lasna, reactBlock),
    blockTimestamp(pub.base, settleBlock),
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

  const runs: Run[] = [];
  let stop = false;
  process.on("SIGINT", () => {
    log("bench", "stopping after this order; the report will cover the finished runs");
    stop = true;
  });
  for (let i = 1; i <= RUNS && !stop; i++) {
    try {
      runs.push(await runOne(i));
    } catch (e) {
      await baseNonce.sync().catch(() => {});
      const msg = String((e as Error).message).split("\n")[0];
      log(`#${i}`, `error: ${msg}`);
      runs.push({ i, ok: false, error: msg });
    }
    if (i < RUNS && !stop) await sleep(GAP_MS);
  }
  ac.abort();
  baseFees.stop();
  await solverDone.catch(() => {});
  const dir = resolve(ROOT, "deployments/benchmarks", startedAt.toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeReport(
    dir,
    { startedAt: startedAt.toISOString(), inAmount: String(IN_AMOUNT), outAmount: String(OUT_AMOUNT), gapMs: GAP_MS, pollMs: POLL_MS },
    runs,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
