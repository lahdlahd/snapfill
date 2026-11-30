// Results of the 20-order testnet benchmark on 30 Nov 2026 (docs/benchmarks/2026-11-30-20-orders-fast-solver.md).
// Copied from the committed report; the dashboard does not compute or estimate these.
export const BENCHMARK = {
  date: "30 Nov 2026",
  orders: 20,
  settled: 20,
  reportPath: "docs/benchmarks/2026-11-30-20-orders-fast-solver.md",
  legs: [
    { label: "Solver's fill confirmed on Unichain → solver repaid on Base", median: 1.8, p90: 2.3, min: 0.9, max: 2.6, key: true },
    { label: "Same, timed from just before the fill was sent", median: 2.3, p90: 2.8, min: 1.4, max: 3.1 },
    { label: "Solver's fill confirmed → Reactive settlement request on Lasna", median: 1.4, p90: 1.9, min: 0.8, max: 2.4 },
    { label: "Order confirmed on Base → filled on Unichain (demo solver)", median: 0.55, p90: 0.72, min: 0.49, max: 1.2 },
    { label: "Order sent → solver repaid (whole loop)", median: 3.3, p90: 3.8, min: 2.2, max: 4.5, key: true },
  ],
} as const;
