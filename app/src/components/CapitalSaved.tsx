"use client";

import { useState } from "react";
import { ACROSS } from "@/lib/baseline";

/**
 * How much capital a solver needs just to cover the wait for repayment: fill volume per hour × hours waiting.
 * The baseline wait is Across's documented capital lock-up; SNAPFILL's is its measured on-chain worst case.
 */
export function CapitalSaved({ snapfillWaitS, evidence }: { snapfillWaitS: number; evidence: string }) {
  const [volume, setVolume] = useState(1_000_000);
  const [waitMin, setWaitMin] = useState(ACROSS.lockupMinutes);

  const baseWaitS = Math.max(0, waitMin) * 60;
  const perSecond = volume / 3600;
  const baseCapital = perSecond * baseWaitS;
  const ourCapital = perSecond * snapfillWaitS;
  const freed = Math.max(0, baseCapital - ourCapital);
  const faster = snapfillWaitS > 0 ? baseWaitS / snapfillWaitS : 0;
  const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const ourWidth = baseCapital > 0 ? Math.max(0.4, (ourCapital / baseCapital) * 100) : 0;

  return (
    <div className="capital">
      <div className="capital-inputs">
        <div className="field">
          <label htmlFor="cap-vol">Your fill volume per hour</label>
          <div className="input-wrap">
            <span className="unit" style={{ margin: "0 6px 0 0" }}>
              $
            </span>
            <input
              id="cap-vol"
              className="big"
              inputMode="numeric"
              value={volume.toLocaleString("en-US")}
              onChange={(e) => setVolume(Number(e.target.value.replace(/[^0-9]/g, "")) || 0)}
              aria-describedby="vol-help"
            />
          </div>
          <div className="chips" id="vol-help">
            {[100_000, 1_000_000, 10_000_000].map((v) => (
              <button key={v} type="button" className={`chip ${volume === v ? "on" : ""}`} onClick={() => setVolume(v)}>
                {usd(v)}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="cap-wait">Wait for repayment today</label>
          <div className="input-wrap">
            <input id="cap-wait" className="big" inputMode="numeric" value={waitMin} onChange={(e) => setWaitMin(Number(e.target.value.replace(/[^0-9]/g, "")) || 0)} />
            <span className="unit">minutes</span>
          </div>
          <div className="chips">
            <button type="button" className={`chip ${waitMin === ACROSS.lockupMinutes ? "on" : ""}`} onClick={() => setWaitMin(ACROSS.lockupMinutes)}>
              Across, about {ACROSS.lockupMinutes / 60} h
            </button>
            <button type="button" className={`chip ${waitMin === 15 ? "on" : ""}`} onClick={() => setWaitMin(15)}>
              15 min
            </button>
          </div>
        </div>
      </div>

      <div className="capital-out" aria-live="polite">
        <div className="cap-row">
          <div className="cap-k">Capital tied up waiting, today</div>
          <div className="cap-bar">
            <span style={{ width: baseCapital > 0 ? "100%" : 0 }} />
          </div>
          <div className="cap-v">{usd(baseCapital)}</div>
        </div>
        <div className="cap-row is-us">
          <div className="cap-k">With SNAPFILL, repaid within {snapfillWaitS} s</div>
          <div className="cap-bar">
            <span style={{ width: `${ourWidth}%` }} />
          </div>
          <div className="cap-v">{usd(ourCapital)}</div>
        </div>
        <div className="cap-sum">
          <div>
            <div className="cap-big figure">{usd(freed)}</div>
            <div className="cap-note">freed to fill more orders</div>
          </div>
          <div>
            <div className="cap-big figure">{faster >= 10 ? Math.round(faster).toLocaleString("en-US") : faster.toFixed(1)}&times;</div>
            <div className="cap-note">sooner repaid</div>
          </div>
        </div>
        <p className="cap-fine">
          Capital needed = volume per hour &times; time waiting. The Across figure is the relayer capital lock-up stated in{" "}
          <a href={ACROSS.source} target="_blank" rel="noreferrer">
            Across&rsquo;s documentation
          </a>{" "}
          (fills are bundled about every 1.5 hours, then pass a challenge window). SNAPFILL&rsquo;s figure is measured on testnet: {evidence}{" "}
          Across&rsquo;s wait buys protection from a dispute window on mainnet; SNAPFILL relies on Reactive verifying the events, and
          settles before Unichain finality.
        </p>
      </div>
    </div>
  );
}
