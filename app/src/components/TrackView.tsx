"use client";
import { useEffect, useState } from "react";
import { short, txUrl } from "@/lib/config";
import type { Track } from "@/lib/useOrderTrack";

type Station = {
  key: string;
  note?: string;
  leg: "base" | "unichain" | "lasna";
  chain: string;
  title: string;
  at?: number;
  tx?: string;
  link: (h: string) => string;
};

const secs = (ms: number) => (ms / 1000).toFixed(2);
const NB = "\u00a0"; // keeps a number and its unit on one line

export function TrackView({ track }: { track?: Track }) {
  const [now, setNow] = useState(() => Date.now());
  const running = !!track && !track.repaid && !track.timedOut;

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

  const elapsed = !track ? 0 : track.repaid ? track.repaid.at - track.openedAt : (track.timedOut ? track.openedAt + 180_000 : now) - track.openedAt;

  const stations: Station[] = [
    { key: "opened", leg: "base", chain: "Base Sepolia", title: "Order opened", at: track?.openedAt, tx: track?.openTx, link: txUrl.base },
    { key: "filled", leg: "unichain", chain: "Unichain Sepolia", title: "Solver paid the recipient", at: track?.filled?.at, tx: track?.filled?.tx, note: track?.filled?.note, link: txUrl.unichain },
    { key: "matched", leg: "lasna", chain: "Reactive Lasna", title: "Reactive matched the fill", at: track?.matched?.at, tx: track?.matched?.tx, note: track?.matched?.note, link: txUrl.lasna },
    { key: "repaid", leg: "base", chain: "Base Sepolia", title: "Solver repaid", at: track?.repaid?.at, tx: track?.repaid?.tx, link: txUrl.base },
  ];
  const reached = stations.filter((s) => s.tx || (s.at !== undefined && !Number.isNaN(s.at))).length;

  return (
    <section className="track" aria-label="Order progress across the three chains">
      <div className={`clock ${running ? "is-running" : ""}`} aria-live="off">
        <span className="clock-digits">{secs(elapsed)}</span>
        <span className="clock-unit">s</span>
      </div>
      <p className="clock-caption" aria-live="polite">
        {!track && "Open an order below to start the clock."}
        {running && !track.filled && "Waiting for a solver to fill your order on Unichain…"}
        {running && track.filled && !track.repaid && "Filled. Waiting for Reactive to repay the solver on Base…"}
        {track?.repaid &&
          `Repaid ${secs(track.repaid.at - track.openedAt)}${NB}s after your order opened` +
            (track.filled && track.repaid.at > track.filled.at
              ? `, ${secs(track.repaid.at - track.filled.at)}${NB}s after the fill was seen.`
              : ".")}
        {track?.timedOut && "Not settled within 3 minutes. Check that the solver is running; your order can be refunded after its deadline."}
      </p>

      <ol className="stations" style={{ ["--reached" as string]: reached }}>
        {stations.map((s) => {
          const timeKnown = s.at !== undefined && !Number.isNaN(s.at);
          const done = !!s.tx || timeKnown;
          return (
            <li key={s.key} className={`station leg-${s.leg} ${done ? "is-done" : ""}`}>
              <span className="dot" aria-hidden />
              <span className="station-title">{s.title}</span>
              <span className="station-chain">{s.chain}</span>
              <span className="station-time">
                {!track ? "" : timeKnown ? `+${secs(s.at! - track.openedAt)}${NB}s` : done ? (s.note ?? "not timed") : "waiting"}
              </span>
              {s.tx ? (
                <a className="station-tx" href={s.link(s.tx)} target="_blank" rel="noreferrer">
                  {short(s.tx)}
                </a>
              ) : (
                done && <span className="station-note">transaction link loading…</span>
              )}
              {s.key === "matched" && track?.lasnaUnreachable && !done && (
                <span className="station-note">Lasna's RPC is not answering this browser. Repayment on Base still proves the match.</span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="track-footnote">
        Times are measured in your browser, from your order&rsquo;s confirmation on Base. The fill time uses Unichain&rsquo;s
        preconfirmations, which arrive about 200&nbsp;ms after the fill is included.
      </p>
    </section>
  );
}
