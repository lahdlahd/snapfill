"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useChainData } from "@/lib/chainStore";
import { CHAIN_NAME, type ChainKey } from "@/lib/config";
import { useTrack } from "./AppState";
import { IconAlert } from "./Icons";
import { OutcomeBadge, Stages, useLifecycle } from "./Lifecycle";

const clockTime = (s: number) => new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The order you just opened, stage by stage, timed from its confirmation on Base. */
export function LiveTrack({ compact = false }: { compact?: boolean }) {
  const { track } = useTrack();
  const { refundGrace } = useChainData();
  const lc = useLifecycle(track?.facts, refundGrace);
  const [now, setNow] = useState(() => Date.now());
  const running = !!track && !track.facts.repaid && !track.facts.refunded && !track.quiet && !track.finished;

  useEffect(() => {
    if (!running) return;
    let raf = 0;
    const loop = () => {
      setNow(Date.now());
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  if (!track || !lc) {
    return (
      <section className="panel" aria-label="Order progress">
        <div className="clock-head">
          <div className="clock">
            <span className="clock-digits figure" style={{ color: "var(--text-2)" }}>
              0.00
            </span>
            <span className="clock-unit">s</span>
          </div>
        </div>
        <p className="clock-caption">Open an order and its five stages appear here, each with its transaction.</p>
        {!compact && (
          <Stages
            stages={(["open", "fill", "validate", "request", "repaid"] as const).map((key) => ({
              key,
              label: { open: "Order open", fill: "Fill detected", validate: "Reactive validating", request: "Settlement requested", repaid: "Solver repaid" }[key],
              chain: key === "fill" ? "unichain" : key === "validate" || key === "request" ? "lasna" : "base",
              state: "waiting",
            }))}
          />
        )}
      </section>
    );
  }

  const f = track.facts;
  const end = f.repaid?.at ?? (track.quiet || track.finished ? undefined : now);
  const elapsed = end !== undefined ? end - track.openedAt : undefined;
  const errors = Object.entries(track.errors) as [ChainKey, string][];

  let caption = "";
  if (lc.outcome === "settled")
    caption =
      f.repaid?.at !== undefined
        ? `Solver repaid ${((f.repaid.at - track.openedAt) / 1000).toFixed(2)} s after your order opened` +
          (f.filled?.at !== undefined && f.repaid.at > f.filled.at ? `, ${((f.repaid.at - f.filled.at) / 1000).toFixed(2)} s after the fill.` : ".")
        : "Solver repaid.";
  else if (lc.outcome === "failed") caption = "This order cannot settle. See the failed stage below.";
  else if (lc.outcome === "refunded")
    caption = f.refunded?.note ? "Refunded automatically by Reactive. Your sfUSD is back on Base Sepolia." : "Refunded. Your sfUSD is back on Base Sepolia.";
  else if (lc.outcome === "refundable")
    caption = "No solver filled this order. Reactive refunds it automatically on its next timer tick (within about 17 minutes), or refund it now from Activity.";
  else if (lc.outcome === "expired")
    caption = `No solver filled this order before its deadline. From ${clockTime(lc.refundableAt + 60)} Reactive refunds it automatically within about 17 minutes; you can also refund it yourself from Activity.`;
  else if (f.filled) caption = f.requested ? "Reactive requested the repayment. Waiting for it to land on Base…" : "Filled on Unichain. Reactive is matching the fill to your order…";
  else if (track.quiet)
    caption = `No solver has filled this order in 3 minutes. It stays open until ${clockTime(f.fillDeadline)}; if nothing fills it, Reactive refunds it automatically after ${clockTime(lc.refundableAt + 60)}.`;
  else caption = "Waiting for a solver to fill your order on Unichain…";

  return (
    <section className="panel" aria-label="Order progress">
      <div className="clock-head">
        <div className={`clock ${running ? "is-running" : ""}`} aria-live="off">
          <span className="clock-digits figure">{elapsed !== undefined ? (elapsed / 1000).toFixed(2) : "–"}</span>
          <span className="clock-unit">s</span>
        </div>
        <OutcomeBadge outcome={lc.outcome} />
      </div>
      <p className="clock-caption" aria-live="polite">
        {caption}
      </p>
      {errors.length > 0 && (
        <div className="notice error" style={{ marginBottom: 16 }} role="status">
          <IconAlert />
          <span>
            {errors.map(([c, e]) => `${CHAIN_NAME[c]}: ${e}`).join(". ")}. Retrying; stages already shown are confirmed on-chain.
          </span>
        </div>
      )}
      <Stages stages={lc.stages} startMs={track.openedAt} />
      {(lc.outcome === "refundable" || lc.outcome === "expired" || track.quiet) && !f.filled && (
        <p style={{ marginTop: 16 }}>
          <Link href="/app/activity" className="btn small">
            Go to Activity
          </Link>
        </p>
      )}
      {track.finished && (lc.outcome === "settled" || lc.outcome === "refunded") && (
        <p style={{ marginTop: 16 }}>
          <Link href={`/app/order?id=${f.orderId}`} className="btn small">
            Check the on-chain evidence
          </Link>
        </p>
      )}
      <p className="track-foot">
        Times are measured in this browser from your order&rsquo;s confirmation on Base. The fill time uses Unichain&rsquo;s
        preconfirmations, about 200&nbsp;ms after the fill is included. A stage shows as done only once its event is on-chain.
      </p>
    </section>
  );
}
