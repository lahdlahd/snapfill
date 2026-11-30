// SNAPFILL latency benchmark. Runs the solver in-process, opens real orders on Base Sepolia one at a
// time, and times every leg of the loop:
//
//   open (Base) -> fill (Unichain, by the solver) -> react (Lasna) -> settle (Base, Reactive callback)
//
// Results go to deployments/benchmarks/<timestamp>/ as runs.json, runs.csv and summary.md.
//
//   npm run bench -- --runs 20
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatEther, maxUint256, nonceManager, parseEventLogs, type Hash, type Hex } from "viem";
import { erc20Abi, originSettlerAbi, payableAbi, snapfillReactiveAbi } from "./abi.js";
import { addr, base, explorers, num, pub, ROOT, solverAccount, userAccount, wallet } from "./config.js";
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

type Run = {
  i: number;
  ok: boolean;
  error?: string;
  orderId?: Hex;
  openTx?: Hash;
  fillTx?: Hash;
  reactTx?: Hash;
  settleTx?: Hash;
  // wall clock, ms since epoch, all on this machine's clock
  openSentAt?: number;
  openConfirmedAt?: number;
  fillConfirmedAt?: number;
  reactSeenAt?: number;
  settleSeenAt?: number;
  // block timestamps, seconds
  openBlockTs?: number;
  fillBlockTs?: number;
  reactBlockTs?: number;
  settleBlockTs?: number;
};

const fills = new Map<Hex, FillRecord>();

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
      }),
    () => nonceManager.reset({ address: userAccount.address, chainId: base.id }),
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
        run.fillConfirmedAt = f.fillConfirmedAt;
        fillBlock = f.fillBlock;
      }
      if (run.fillTx && !run.reactTx) {
        const r = await pub.lasna.getLogs({
          address: addr.reactive,
          event: snapfillReactiveAbi[0],
          args: { orderId },
          fromBlock: lasnaFrom,
        });
        if (r[0]) {
          run.reactSeenAt = Date.now();
          run.reactTx = r[0].transactionHash;
          reactBlock = r[0].blockNumber;
        }
      }
      if (run.fillTx) {
        const s = await pub.base.getLogs({
          address: addr.originSettler,
          event: originSettlerAbi[1],
          args: { orderId },
          fromBlock: baseFrom,
        });
        if (s[0]) {
          run.settleSeenAt = Date.now();
          run.settleTx = s[0].transactionHash;
          settleBlock = s[0].blockNumber;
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
      `fill→settle ${run.settleSeenAt! - run.fillConfirmedAt!} ms, open→settle ${run.settleSeenAt! - run.openSentAt!} ms`,
  );
  return run;
}

function report(runs: Run[], startedAt: Date) {
  const ok = runs.filter((r) => r.ok);
  const d = (a?: number, b?: number) => (a !== undefined && b !== undefined ? b - a : undefined);
  const col = (f: (r: Run) => number | undefined) => ok.map(f).filter((x): x is number => x !== undefined);
  const legs = {
    "Fill confirmed → Reactive request seen (Lasna)": stats(col((r) => d(r.fillConfirmedAt, r.reactSeenAt))),
    "Fill confirmed → solver repaid (Base)": stats(col((r) => d(r.fillConfirmedAt, r.settleSeenAt))),
    "Order confirmed → filled (solver bot)": stats(col((r) => d(r.openConfirmedAt, r.fillConfirmedAt))),
    "Order sent → solver repaid (whole loop)": stats(col((r) => d(r.openSentAt, r.settleSeenAt))),
  };
  const blockLeg = stats(col((r) => (r.fillBlockTs !== undefined && r.settleBlockTs !== undefined ? r.settleBlockTs - r.fillBlockTs : undefined)));

  const dir = resolve(ROOT, "deployments/benchmarks", startedAt.toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "runs.json"), JSON.stringify(runs, null, 2));
  const head = "run,ok,order_id,open_tx,fill_tx,reactive_tx,settle_tx,fill_to_react_ms,fill_to_settle_ms,open_to_settle_ms,fill_to_settle_block_s,error";
  const rows = runs.map((r) =>
    [
      r.i,
      r.ok,
      r.orderId ?? "",
      r.openTx ?? "",
      r.fillTx ?? "",
      r.reactTx ?? "",
      r.settleTx ?? "",
      d(r.fillConfirmedAt, r.reactSeenAt) ?? "",
      d(r.fillConfirmedAt, r.settleSeenAt) ?? "",
      d(r.openSentAt, r.settleSeenAt) ?? "",
      r.fillBlockTs !== undefined && r.settleBlockTs !== undefined ? r.settleBlockTs - r.fillBlockTs : "",
      r.error ?? "",
    ].join(","),
  );
  writeFileSync(resolve(dir, "runs.csv"), [head, ...rows].join("\n") + "\n");

  const fmt = (s: ReturnType<typeof stats>) => (s ? `${s.median} | ${s.p90} | ${s.min} | ${s.max} | ${s.n}` : "– | – | – | – | 0");
  const md = [
    `# SNAPFILL latency benchmark`,
    ``,
    `- Started: ${startedAt.toISOString()}`,
    `- Route: Base Sepolia (${base.id}) → Unichain Sepolia → Reactive Lasna → Base Sepolia`,
    `- Orders: ${runs.length} opened, **${ok.length} settled**, ${runs.length - ok.length} failed`,
    `- Order size: ${Number(IN_AMOUNT) / 1e6} sfUSD locked, ${Number(OUT_AMOUNT) / 1e6} sfUSD delivered`,
    `- One order in flight at a time, ${GAP_MS} ms apart`,
    ``,
    `## Results (milliseconds, wall clock)`,
    ``,
    `| Leg | Median | p90 | Min | Max | n |`,
    `|---|---|---|---|---|---|`,
    ...Object.entries(legs).map(([k, s]) => `| ${k} | ${fmt(s)} |`),
    ``,
    `Block timestamps, fill block (Unichain) → settle block (Base), whole seconds: ${blockLeg ? `median ${blockLeg.median} s, p90 ${blockLeg.p90} s, max ${blockLeg.max} s` : "n/a"}`,
    ``,
    `## How this was measured`,
    ``,
    `- All wall-clock times are on one machine's clock. "Fill confirmed" is when the solver's fill receipt came back.`,
    `- Reactive and settlement events are found by polling each chain's RPC every ${POLL_MS} ms, so each "seen" time can be`,
    `  up to one polling interval plus one RPC round trip later than the event really happened. The real latency is`,
    `  therefore at most what is shown here.`,
    `- Block timestamps are whole seconds on both chains, so they are a coarse on-chain cross-check, not a precise measure.`,
    ``,
    `## Every run`,
    ``,
    `| # | Fill (Unichain) | Reactive (Lasna) | Settle (Base) | Fill → repaid |`,
    `|---|---|---|---|---|`,
    ...runs.map((r) =>
      r.ok
        ? `| ${r.i} | [${short(r.fillTx!)}](${explorers.unichain}${r.fillTx}) | [${short(r.reactTx!)}](${explorers.lasna}${r.reactTx}) | [${short(r.settleTx!)}](${explorers.base}${r.settleTx}) | ${d(r.fillConfirmedAt, r.settleSeenAt)} ms |`
        : `| ${r.i} | ${r.fillTx ? `[${short(r.fillTx)}](${explorers.unichain}${r.fillTx})` : "–"} | ${r.reactTx ? `[${short(r.reactTx)}](${explorers.lasna}${r.reactTx})` : "–"} | – | failed: ${r.error} |`,
    ),
    ``,
  ].join("\n");
  writeFileSync(resolve(dir, "summary.md"), md);
  console.log("\n" + md);
  log("bench", `saved to ${dir}`);
}

async function main() {
  const startedAt = new Date();
  await preflight();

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
      const msg = String((e as Error).message).split("\n")[0];
      log(`#${i}`, `error: ${msg}`);
      runs.push({ i, ok: false, error: msg });
    }
    if (i < RUNS && !stop) await sleep(GAP_MS);
  }
  ac.abort();
  await solverDone.catch(() => {});
  report(runs, startedAt);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
