"use client";
import { useState } from "react";

export type Bar = { key: string; v: number; label?: string; tip: React.ReactNode };

// A single-series column chart with a labelled median line. Hover or focus a column for its details.
export function BarsChart({ bars, median, unit, ariaLabel }: { bars: Bar[]; median?: number; unit: string; ariaLabel: string }) {
  const [hot, setHot] = useState<number>();
  const W = 720;
  const H = 240;
  const pad = { l: 40, r: 8, t: 16, b: 28 };
  const top = Math.max(1, Math.ceil(Math.max(...bars.map((b) => b.v), median ?? 0) * 1.1));
  const step = top <= 5 ? 1 : top <= 20 ? 5 : top <= 60 ? 10 : 30;
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const band = iw / Math.max(1, bars.length);
  const bw = Math.max(2, Math.min(24, band - 2));
  const y = (v: number) => pad.t + ih - (v / top) * ih;
  const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step);
  const labelEvery = Math.max(1, Math.ceil(bars.length / 8));
  return (
    <div className="chart" onMouseLeave={() => setHot(undefined)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
        <g className="grid">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end">
                {t} {unit}
              </text>
            </g>
          ))}
        </g>
        {bars.map((b, i) => {
          const x = pad.l + i * band + (band - bw) / 2;
          const h = Math.max(1, (b.v / top) * ih);
          const yy = pad.t + ih - h;
          const rr = Math.min(4, h, bw / 2);
          const d = `M${x},${pad.t + ih} V${yy + rr} Q${x},${yy} ${x + rr},${yy} H${x + bw - rr} Q${x + bw},${yy} ${x + bw},${yy + rr} V${pad.t + ih} Z`;
          return (
            <g key={b.key}>
              <path className={`bar ${hot === i ? "is-hot" : ""}`} d={d} />
              <rect
                x={pad.l + i * band}
                y={pad.t}
                width={band}
                height={ih}
                fill="transparent"
                tabIndex={0}
                aria-label={`${b.label ?? b.key}: ${b.v} ${unit}`}
                onMouseEnter={() => setHot(i)}
                onFocus={() => setHot(i)}
                onBlur={() => setHot(undefined)}
              />
              {b.label && i % labelEvery === 0 && (
                <text x={pad.l + i * band + band / 2} y={H - 8} textAnchor="middle">
                  {b.label}
                </text>
              )}
            </g>
          );
        })}
        {median !== undefined && (
          <g className="ref" pointerEvents="none">
            <line x1={pad.l} x2={W - pad.r} y1={y(median)} y2={y(median)} />
            <text x={W - pad.r} y={y(median) - 6} textAnchor="end">
              median {median} {unit}
            </text>
          </g>
        )}
      </svg>
      {hot !== undefined && bars[hot] && (
        <div className="tip" style={{ left: `${((pad.l + hot * band + band / 2) / W) * 100}%`, top: `${(y(bars[hot].v) / H) * 100}%` }}>
          {bars[hot].tip}
        </div>
      )}
    </div>
  );
}
