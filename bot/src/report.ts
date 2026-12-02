// Writes the benchmark report (runs.json, runs.csv, summary.md). Can also rebuild a report from a saved
// runs.json, filling in any Reactive transaction hashes that were not caught during the run:
//
//   npm run report -- ../deployments/benchmarks/<time>
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Hash, Hex } from "viem";
import { snapfillReactiveAbi } from "./abi.js";
import { addr, base, explorers, pub } from "./config.js";
import { log, short, stats } from "./util.js";

export type Run = {
  i: number;
  ok: boolean;
  error?: string;
  orderId?: Hex;
  openTx?: Hash;
  fillTx?: Hash;
  reactTx?: Hash;
  settleTx?: Hash;
  // wall clock, ms since epoch, all on the benchmark machine's clock
  openSentAt?: number;
  openConfirmedAt?: number;
  fillSentAt?: number; // just before the solver submitted its fill
  fillConfirmedAt?: number; // when the fill receipt came back (Unichain can return preconfirmed receipts)
  reactSeenAt?: number; // only set when the Reactive log was seen before the settlement
  settleSeenAt?: number;
  // block timestamps, seconds
  openBlockTs?: number;
  fillBlockTs?: number;
  reactBlockTs?: number;
  settleBlockTs?: number;
};

export type Meta = {
  startedAt: string;
  inAmount: string;
  outAmount: string;
  gapMs: number;
  pollMs: number;
  burst?: number; // orders sent back to back and in flight together (1 = one at a time)
};

const link = (h: string | undefined, url: string) => (h ? `[${short(h)}](${url}${h})` : "–");

export function writeReport(dir: string, meta: Meta, runs: Run[]) {
  const ok = runs.filter((r) => r.ok);
  const d = (a?: number, b?: number) => (a !== undefined && b !== undefined ? b - a : undefined);
  const col = (f: (r: Run) => number | undefined) => ok.map(f).filter((x): x is number => x !== undefined);
  const legs = {
    "Fill confirmed → Reactive request seen (Lasna)": stats(col((r) => d(r.fillConfirmedAt, r.reactSeenAt))),
    "Fill confirmed → solver repaid (Base)": stats(col((r) => d(r.fillConfirmedAt, r.settleSeenAt))),
    "Fill submitted → solver repaid (Base)": stats(col((r) => d(r.fillSentAt, r.settleSeenAt))),
    "Order confirmed → filled (solver bot)": stats(col((r) => d(r.openConfirmedAt, r.fillConfirmedAt))),
    "Order sent → solver repaid (whole loop)": stats(col((r) => d(r.openSentAt, r.settleSeenAt))),
  };
  const blockLeg = stats(
    col((r) => (r.fillBlockTs !== undefined && r.settleBlockTs !== undefined ? r.settleBlockTs - r.fillBlockTs : undefined)),
  );

  writeFileSync(resolve(dir, "runs.json"), JSON.stringify({ meta, runs }, null, 2));
  const head =
    "run,ok,order_id,open_tx,fill_tx,reactive_tx,settle_tx,fill_to_react_ms,fill_to_settle_ms,fill_sent_to_settle_ms,open_to_settle_ms,fill_to_settle_block_s,error";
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
      d(r.fillSentAt, r.settleSeenAt) ?? "",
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
    `- Started: ${meta.startedAt}`,
    `- Route: Base Sepolia (${base.id}) → Unichain Sepolia → Reactive Lasna → Base Sepolia`,
    `- Orders: ${runs.length} opened, **${ok.length} settled**, ${runs.length - ok.length} failed`,
    `- Order size: ${Number(meta.inAmount) / 1e6} sfUSD locked, ${Number(meta.outAmount) / 1e6} sfUSD delivered`,
    (meta.burst ?? 1) > 1
      ? `- Bursts of ${meta.burst} orders sent back to back and in flight together, ${meta.gapMs} ms between bursts`
      : `- One order in flight at a time, ${meta.gapMs} ms apart`,
    ``,
    `## Results (milliseconds, wall clock)`,
    ``,
    `| Leg | Median | p90 | Min | Max | n |`,
    `|---|---|---|---|---|---|`,
    ...Object.entries(legs).map(([k, s]) => `| ${k} | ${fmt(s)} |`),
    ``,
    `Block timestamps, fill block (Unichain) → settle block (Base), whole seconds: ${
      blockLeg ? `median ${blockLeg.median} s, p90 ${blockLeg.p90} s, max ${blockLeg.max} s (n ${blockLeg.n})` : "n/a"
    }`,
    ``,
    `## How this was measured`,
    ``,
    `- All wall-clock times are on one machine's clock. "Fill confirmed" is when the solver's fill receipt came back;`,
    `  "Fill submitted" is just before the fill was sent, so it also counts the time for Unichain to include it.`,
    `- Reactive and settlement events are found by one watcher polling each chain's RPC every ${meta.pollMs} ms, so each "seen" time`,
    `  can be up to one polling interval plus one RPC round trip later than the event really happened. The real`,
    `  latency is therefore at most what is shown here.`,
    `- When the settlement on Base was found before the Reactive log on Lasna (the Lasna RPC answering late), that run`,
    `  has no Reactive-pickup time; its Reactive transaction hash is still listed. So the first row can have a smaller n.`,
    `- Block timestamps are whole seconds on both chains, so they are a coarse on-chain cross-check, not a precise measure.`,
    ``,
    `## Every run`,
    ``,
    `| # | Order (Base) | Fill (Unichain) | Reactive (Lasna) | Settle (Base) | Fill → repaid |`,
    `|---|---|---|---|---|---|`,
    ...runs.map(
      (r) =>
        `| ${r.i} | ${link(r.openTx, explorers.base)} | ${link(r.fillTx, explorers.unichain)} | ${link(r.reactTx, explorers.lasna)} | ${link(
          r.settleTx,
          explorers.base,
        )} | ${r.ok ? `${d(r.fillConfirmedAt, r.settleSeenAt)} ms` : `failed: ${r.error}`} |`,
    ),
    ``,
  ].join("\n");
  writeFileSync(resolve(dir, "summary.md"), md);
  console.log("\n" + md);
  log("report", `saved to ${dir}`);
}

/** Looks up the Reactive settlement-request transaction for an order on Lasna. */
export async function findReactTx(orderId: Hex, fromBlock: bigint): Promise<Hash | undefined> {
  const r = await pub.lasna.getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], args: { orderId }, fromBlock });
  return r[0]?.transactionHash;
}

// Rebuild a report from a saved runs.json.
if (process.argv[1]?.endsWith("report.ts")) {
  const dir = resolve(process.argv[2] ?? "");
  const saved = JSON.parse(readFileSync(resolve(dir, "runs.json"), "utf8")) as { meta?: Meta; runs?: Run[] } | Run[];
  const runs = Array.isArray(saved) ? saved : (saved.runs ?? []);
  const meta: Meta = (!Array.isArray(saved) && saved.meta) || {
    startedAt: new Date(Math.min(...runs.map((r) => r.openSentAt ?? Infinity))).toISOString(),
    inAmount: "10000000",
    outAmount: "9990000",
    gapMs: 2000,
    pollMs: 200,
  };
  const head = await pub.lasna.getBlockNumber();
  for (const r of runs) {
    if (r.ok && r.orderId && !r.reactTx) {
      // Search back far enough to cover a benchmark from the last few hours, in chunks.
      for (let to = head, n = 0; n < 40 && to >= 0n && !r.reactTx; n++, to -= 5_000n) {
        try {
          const logs = await pub.lasna.getLogs({
            address: addr.reactive,
            event: snapfillReactiveAbi[0],
            args: { orderId: r.orderId },
            fromBlock: to > 4_999n ? to - 4_999n : 0n,
            toBlock: to,
          });
          if (logs[0]) r.reactTx = logs[0].transactionHash;
        } catch {
          break;
        }
      }
      log("report", `run ${r.i}: Reactive tx ${r.reactTx ?? "not found"}`);
    }
  }
  writeReport(dir, meta, runs);
}
