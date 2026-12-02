# Benchmarks

Real orders on Base Sepolia → Unichain Sepolia → Reactive Lasna → Base Sepolia, measured by
`bot/src/bench.ts`. Each report links every transaction. `raw/` holds the benchmark's own output for each run:
`runs.json` (every timestamp and transaction hash) and `runs.csv`, so the reported figures can be recomputed.

| When (UTC) | Run | Settled | Fill → repaid (median, p90) | Whole loop (median) | Report | Raw data |
|---|---|---|---|---|---|---|
| 2 Dec 2026 20:13 | 5 orders in flight at once | 50 / 50 | 2.5 s, 3.0 s | 4.9 s | [report](2026-12-02-50-orders-burst.md) | [raw](raw/2026-12-02T20-13-04Z/) |
| 30 Nov 2026 19:41 | one at a time, fast solver | 20 / 20 | 1.8 s, 2.3 s | 3.3 s | [report](2026-11-30-20-orders-fast-solver.md) | [raw](raw/2026-11-30T19-41-24Z/) |
| 30 Nov 2026 19:23 | one at a time, first solver | 20 / 20 | 2.1 s, 3.3 s | 11.1 s | [report](2026-11-30-20-orders.md) | [raw](raw/2026-11-30T19-23-21Z/) |

An earlier attempt at 19:10 UTC was stopped after 8 orders because of a bug in the benchmark itself: it asked
a load-balanced RPC for a block the RPC had not yet received and counted that as a failed run. The orders
themselves were filled; the fix (retrying block reads, made non-fatal) is in the commit that followed. That
attempt produced no timings and is not included.

A 50-order burst attempt on 2 Dec at 20:03 UTC is not included: the hosted demo solver was still running with the same
key and raced the benchmark's solver for every order (details in the [burst report](2026-12-02-50-orders-burst.md)).
