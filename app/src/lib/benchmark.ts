// Benchmark figures, computed from the raw runs committed in docs/benchmarks/raw (copied to
// src/data/benchmarks.json). The app does not estimate or invent any of these numbers.
import data from "@/data/benchmarks.json";

export type Run = {
  i: number;
  fillToRepaid: number | null;
  fillToRequest: number | null;
  requestToRepaid: number | null;
  openToFill: number | null;
  whole: number | null;
  blockGap?: number | null;
  openTx: string;
  fillTx: string;
  reactTx: string | null;
  settleTx: string;
};
export type LegKey = "fillToRepaid" | "fillToRequest" | "requestToRepaid" | "openToFill" | "whole";

const q = (sorted: number[], p: number) => {
  // nearest-rank percentile, the same method as the committed reports
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
};

export function stats(runs: Run[], key: LegKey) {
  const v = runs.map((r) => r[key]).filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
  const median = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { n: v.length, median: median / 1000, p90: q(v, 0.9) / 1000, min: v[0] / 1000, max: v[v.length - 1] / 1000 };
}

export const BENCH = {
  date: "30 Nov 2026",
  runs: data.fast.runs as Run[],
  firstRuns: data.first.runs as Run[],
  source: data.fast.source,
  reportPath: "docs/benchmarks/2026-11-30-20-orders-fast-solver.md",
  firstReportPath: "docs/benchmarks/2026-11-30-20-orders.md",
};

/** 50 orders sent in bursts of 5, all in flight together (2 Dec 2026). */
export const BURST = {
  date: "2 Dec 2026",
  runs: data.burst.runs as Run[],
  opened: data.burst.opened,
  size: data.burst.meta.burst,
  source: data.burst.source,
  reportPath: "docs/benchmarks/2026-12-02-50-orders-burst.md",
};


export const LEGS: { key: LegKey; label: string; note?: string }[] = [
  { key: "fillToRequest", label: "Fill confirmed → Reactive settlement request", note: "Unichain → Lasna" },
  { key: "requestToRepaid", label: "Settlement request → solver repaid", note: "Lasna → Base" },
  { key: "fillToRepaid", label: "Fill confirmed → solver repaid", note: "The number solvers care about" },
  { key: "openToFill", label: "Order confirmed → filled", note: "Demo solver's own speed" },
  { key: "whole", label: "Order sent → solver repaid", note: "The whole loop" },
];

// With 5 orders in flight, the Lasna request and the Base repayment were often found in the same 200 ms poll,
// and the solver often filled an order before the benchmark saw it opened, so only these legs are meaningful.
export const BURST_LEGS = LEGS.filter((l) => l.key === "fillToRequest" || l.key === "fillToRepaid" || l.key === "whole");

/**
 * The on-chain measure: whole seconds from the fill block on Unichain to the repayment block on Base, by block
 * timestamp, across every benchmark order. No polling or wall clock is involved, so this is the figure to
 * compare with other event → callback measurements.
 */
export function onchain() {
  const all = [...BENCH.firstRuns, ...BENCH.runs, ...BURST.runs].map((r) => r.blockGap).filter((x): x is number => typeof x === "number");
  const max = Math.max(...all);
  const within1 = all.filter((x) => x <= 1).length;
  const sorted = [...all].sort((a, b) => a - b);
  return { n: all.length, max, within1, median: sorted[Math.floor(sorted.length / 2)] };
}

export const fmtS = (s: number) => `${s.toFixed(s < 1 ? 2 : 1)} s`;
