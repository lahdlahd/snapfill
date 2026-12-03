"use client";
import { useState } from "react";
import type { Run } from "@/lib/benchmark";

// One column per order: fill confirmed on Unichain -> solver repaid on Base. Single series, so no
// legend; the median is a labelled reference line. Hover or focus a column for its numbers.
export function RunsChart({ runs, median }: { runs: Run[]; median: number }) {
  const [hot, setHot] = useState<number>();
  const W = 720;
  const H = 260;
  const pad = { l: 40, r: 8, t: 16, b: 28 };
  const vals = runs.map((r) => (r.fillToRepaid ?? 0) / 1000);
  const top = Math.ceil(Math.max(...vals, 1));
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const band = iw / runs.length;
  const bw = Math.min(24, band - 2);
  const y = (v: number) => pad.t + ih - (v / top) * ih;
  const ticks = Array.from({ length: top + 1 }, (_, i) => i);
  const r = hot !== undefined ? runs[hot] : undefined;

  return (
    <div className="chart" onMouseLeave={() => setHot(undefined)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Fill to repaid time for each of ${runs.length} orders; median ${median.toFixed(2)} seconds`}>
        <g className="grid">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end">
                {t} s
              </text>
            </g>
          ))}
        </g>
        {runs.map((run, i) => {
          const v = vals[i];
          const x = pad.l + i * band + (band - bw) / 2;
          const h = Math.max(1, (v / top) * ih);
          const yy = pad.t + ih - h;
          const rr = Math.min(4, h);
          // rounded data end, square at the baseline
          const d = `M${x},${pad.t + ih} V${yy + rr} Q${x},${yy} ${x + rr},${yy} H${x + bw - rr} Q${x + bw},${yy} ${x + bw},${yy + rr} V${pad.t + ih} Z`;
          return (
            <g key={run.i}>
              <path className={`bar ${hot === i ? "is-hot" : ""}`} d={d} />
              <rect
                x={pad.l + i * band}
                y={pad.t}
                width={band}
                height={ih}
                fill="transparent"
                tabIndex={0}
                aria-label={`Order ${run.i}: ${v.toFixed(2)} seconds`}
                onMouseEnter={() => setHot(i)}
                onFocus={() => setHot(i)}
                onBlur={() => setHot(undefined)}
              />
              {(i === 0 || (i + 1) % 5 === 0) && (
                <text x={pad.l + i * band + band / 2} y={H - 8} textAnchor="middle">
                  #{run.i}
                </text>
              )}
            </g>
          );
        })}
        <g className="ref" pointerEvents="none">
          <line x1={pad.l} x2={W - pad.r} y1={y(median)} y2={y(median)} />
          {/* the label sits on a small panel-coloured plate so it stays readable where it crosses a bar */}
          {(() => {
            const label = `median ${median.toFixed(2)} s`;
            const w = label.length * 8.6 + 14;
            const x = W - pad.r - w;
            const yy = Math.max(pad.t, y(median) - 30);
            return (
              <>
                <rect x={x} y={yy} width={w} height={24} rx={5} fill="var(--card)" stroke="var(--line)" />
                <text x={x + w / 2} y={yy + 17} textAnchor="middle">
                  {label}
                </text>
              </>
            );
          })()}
        </g>
      </svg>
      {r && hot !== undefined && (
        <div className="tip" style={{ left: `${((pad.l + hot * band + band / 2) / W) * 100}%`, top: `${(y(vals[hot]) / H) * 100}%` }}>
          <strong>Order #{r.i}</strong> · fill → repaid <strong className="num">{vals[hot].toFixed(2)} s</strong>
          <br />
          <span className="muted">
            fill → request {r.fillToRequest !== null ? `${(r.fillToRequest / 1000).toFixed(2)} s` : "not seen"} · whole loop{" "}
            {r.whole !== null ? `${(r.whole / 1000).toFixed(2)} s` : "–"}
          </span>
        </div>
      )}
    </div>
  );
}
