// Solver statistics, computed only from on-chain events (see history.ts). Every figure here has a
// definition the page shows next to it, and every order behind it keeps its transaction hashes.
import { getAddress, type Address, type Hex } from "viem";
import type { Rec } from "./history";

export const STALL_S = 600; // a fill not repaid 10 minutes after it was made counts as failed
export const MIN_FOR_SCORE = 10;

export type SolverOrder = {
  orderId: Hex;
  fillTx: string;
  settleTx?: string;
  fromState?: boolean; // repayment confirmed from contract state, not from an indexed event
  fillTs?: number;
  openTs?: number;
  settleTs?: number;
  fronted: bigint; // what the solver paid out on Unichain
  recovered?: bigint; // what Reactive released to it on Base
  state: "repaid" | "waiting" | "failed";
  why?: string;
};

export type SolverStats = {
  solver: Address;
  orders: SolverOrder[];
  fills: number;
  repaid: number;
  waiting: number;
  failed: number;
  successRate?: number; // repaid / (repaid + failed)
  fronted: bigint;
  recovered: bigint;
  earned: bigint; // recovered - fronted, over repaid orders
  lockedNow: bigint; // fronted and not yet repaid
  peakLocked: bigint; // most capital out at once
  turnover?: number; // fronted / peakLocked
  lockMedian?: number; // seconds, fill -> repaid, block timestamps
  lockP90?: number;
  execMedian?: number; // seconds, order opened -> filled
  first?: number;
  last?: number;
  score?: number;
};

const median = (v: number[]) => {
  if (!v.length) return undefined;
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const p90 = (v: number[]) => {
  if (!v.length) return undefined;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)];
};

/** Speed component of the score: 1 at a median of 5 s or less, falling linearly to 0 at 60 s. */
export const speedFactor = (m: number) => Math.max(0, Math.min(1, (60 - m) / 55));
export const SCORE_FORMULA = "Score = 70 × success rate + 30 × speed, where speed is 1 for a median repayment of 5 s or less, falling to 0 at 60 s.";

export function solverStats(records: Iterable<Rec>, nowS: number): SolverStats[] {
  const by = new Map<string, SolverOrder[]>();
  for (const r of records) {
    if (!r.fill) continue;
    const key = r.fill.filler.toLowerCase();
    const fronted = r.fill.outputAmount;
    let state: SolverOrder["state"];
    let why: string | undefined;
    if (r.settle) state = "repaid";
    else if (r.rejectedTx) (state = "failed"), (why = "Reactive rejected the fill");
    else if (r.ignoredTx) (state = "failed"), (why = "the order was no longer open when the callback arrived");
    else if (r.refundTx || r.refundedFromState) (state = "failed"), (why = "refunded to the user instead of repaid");
    else if (r.fill.ts !== undefined && nowS - r.fill.ts > STALL_S) (state = "failed"), (why = "not repaid within 10 minutes");
    else state = "waiting";
    const list = by.get(key) ?? [];
    list.push({
      orderId: r.orderId,
      fillTx: r.fill.tx,
      settleTx: r.settle?.tx,
      fromState: r.settle?.fromState,
      fillTs: r.fill.ts,
      openTs: r.openTs,
      settleTs: r.settle?.ts,
      fronted,
      recovered: r.settle?.amount,
      state,
      why,
    });
    by.set(key, list);
  }

  const out: SolverStats[] = [];
  for (const [key, orders] of by) {
    orders.sort((a, b) => (a.fillTs ?? 0) - (b.fillTs ?? 0));
    const repaid = orders.filter((o) => o.state === "repaid");
    const failed = orders.filter((o) => o.state === "failed");
    const waiting = orders.filter((o) => o.state === "waiting");
    const locks = repaid.filter((o) => o.fillTs !== undefined && o.settleTs !== undefined).map((o) => o.settleTs! - o.fillTs!);
    const execs = orders.filter((o) => o.fillTs !== undefined && o.openTs !== undefined).map((o) => o.fillTs! - o.openTs!);

    // Capital out over time: +fronted at the fill, -fronted at the repayment.
    const steps: [number, bigint][] = [];
    for (const o of orders) {
      if (o.fillTs === undefined) continue;
      steps.push([o.fillTs, o.fronted]);
      if (o.state === "repaid" && o.settleTs !== undefined) steps.push([o.settleTs, -o.fronted]);
    }
    steps.sort((a, b) => a[0] - b[0] || (a[1] < 0n ? -1 : 1)); // repayments first within a second
    let cur = 0n;
    let peak = 0n;
    for (const [, d] of steps) {
      cur += d;
      if (cur > peak) peak = cur;
    }

    const fronted = orders.reduce((a, o) => a + o.fronted, 0n);
    const recovered = repaid.reduce((a, o) => a + (o.recovered ?? 0n), 0n);
    const earned = repaid.reduce((a, o) => a + ((o.recovered ?? 0n) - o.fronted), 0n);
    const lockedNow = [...waiting, ...failed].reduce((a, o) => a + o.fronted, 0n);
    const decided = repaid.length + failed.length;
    const successRate = decided ? repaid.length / decided : undefined;
    const lockMedian = median(locks);
    const score =
      decided >= MIN_FOR_SCORE && successRate !== undefined && lockMedian !== undefined
        ? Math.round(70 * successRate + 30 * speedFactor(lockMedian))
        : undefined;
    out.push({
      solver: getAddress(key),
      orders,
      fills: orders.length,
      repaid: repaid.length,
      waiting: waiting.length,
      failed: failed.length,
      successRate,
      fronted,
      recovered,
      earned,
      lockedNow,
      peakLocked: peak,
      turnover: peak > 0n ? Number(fronted) / Number(peak) : undefined,
      lockMedian,
      lockP90: p90(locks),
      execMedian: median(execs),
      first: orders[0]?.fillTs,
      last: orders[orders.length - 1]?.fillTs,
      score,
    });
  }
  return out.sort((a, b) => b.fills - a.fills);
}
