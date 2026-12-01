"use client";
import { useEffect, useState } from "react";
import { CHAIN_NAME, short, txUrl } from "@/lib/config";
import { lifecycle, OUTCOME_LABEL, type OrderFacts, type Outcome, type Stage } from "@/lib/lifecycle";
import { IconAlert, IconCheck, IconClock, IconExternal, IconX } from "./Icons";

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  const icon =
    outcome === "settled" ? (
      <IconCheck size={14} />
    ) : outcome === "failed" ? (
      <IconX size={14} />
    ) : outcome === "in-progress" ? (
      <IconClock size={14} />
    ) : outcome === "refundable" ? (
      <IconAlert size={14} />
    ) : outcome === "refunded" ? (
      <IconCheck size={14} />
    ) : (
      <IconClock size={14} />
    );
  return (
    <span className={`badge s-${outcome}`}>
      {icon}
      {OUTCOME_LABEL[outcome]}
    </span>
  );
}

const STATE_TEXT: Record<Stage["state"], string> = {
  done: "Done",
  pending: "Pending",
  waiting: "Not started",
  failed: "Failed",
  expired: "Expired",
  skipped: "Not reached",
};

export function StageDot({ state }: { state: Stage["state"] }) {
  return (
    <span className="stage-dot" aria-hidden>
      {state === "done" ? <IconCheck size={15} /> : state === "failed" ? <IconX size={15} /> : state === "expired" ? <IconClock size={14} /> : null}
    </span>
  );
}

export function Pips({ stages }: { stages: Stage[] }) {
  const label = stages.map((s) => `${s.label}: ${STATE_TEXT[s.state]}`).join(", ");
  return (
    <span className="pips" role="img" aria-label={label} title={label}>
      {stages.map((s) => (
        <span key={s.key} className={`pip ${s.state} ${s.chain}`} />
      ))}
    </span>
  );
}

const secs = (ms: number) => (ms / 1000).toFixed(2);

/** The five stages, top to bottom, each with its evidence. `startMs` turns live sightings into "+1.23 s". */
export function Stages({ stages, startMs }: { stages: Stage[]; startMs?: number }) {
  return (
    <ol className="stages">
      {stages.map((s) => {
        const ev = s.ev;
        const time = ev?.at !== undefined && startMs !== undefined && s.key !== "open" ? `+${secs(ev.at - startMs)} s` : undefined;
        return (
          <li key={s.key} className={`stage is-${s.state} chain-${s.chain}`}>
            <StageDot state={s.state} />
            <span className="stage-title">
              {s.label}
              <span className="stage-chain">{CHAIN_NAME[s.chain]}</span>
            </span>
            <span className="stage-time figure">
              {time ?? <span className="stage-state">{STATE_TEXT[s.state]}</span>}
            </span>
            <span className="stage-detail">
              {s.detail && <span>{s.detail}</span>}
              {ev?.tx ? (
                <a href={txUrl[s.chain](ev.tx)} target="_blank" rel="noreferrer">
                  {short(ev.tx)} <IconExternal />
                </a>
              ) : ev?.inferred ? (
                <span>{ev.note}</span>
              ) : s.state === "done" ? (
                <span>{ev?.note ?? "finding the transaction…"}</span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Re-renders every second so expiry states change on time. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function useLifecycle(f: OrderFacts | undefined, grace: number) {
  const now = useNow();
  return f ? lifecycle(f, Math.floor(now / 1000), grace) : undefined;
}
