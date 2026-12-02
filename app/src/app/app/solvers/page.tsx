"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { BarsChart } from "@/components/BarsChart";
import { IconAlert, IconExternal, IconInfo } from "@/components/Icons";
import { useNow } from "@/components/Lifecycle";
import { useChainData } from "@/lib/chainStore";
import { addressUrl, errText, KNOWN_SOLVERS, REPO_URL, sfusd, short, txUrl } from "@/lib/config";
import { loadHistory, mergeLive, reconcile, type Rec } from "@/lib/history";
import { MIN_FOR_SCORE, SCORE_FORMULA, solverStats, STALL_S, type SolverStats } from "@/lib/solvers";

type Loaded = {
  records: Map<`0x${string}`, Rec>;
  since?: number;
  complete: boolean;
  pages: { base: number; unichain: number };
  reconciled?: number;
};

const day = (s?: number) => (s === undefined ? "–" : new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC");
const pct = (x?: number) => (x === undefined ? "–" : `${(x * 100).toFixed(x === 1 ? 0 : 1)}%`);

function Profile({ s }: { s: SolverStats }) {
  const name = KNOWN_SOLVERS[s.solver.toLowerCase()];
  const decided = s.repaid + s.failed;
  const recent = s.orders.filter((o) => o.state === "repaid" && o.fillTs !== undefined && o.settleTs !== undefined).slice(-60);
  return (
    <div className="stack">
      <section className="panel" aria-label="Solver">
        <div className="panel-head">
          <h2 style={{ overflowWrap: "anywhere", minWidth: 0 }}>
            <a className="hash" href={addressUrl.unichain(s.solver)} target="_blank" rel="noreferrer">
              {s.solver}
            </a>
          </h2>
          <span className="muted">{name ?? "Operator unknown"}</span>
        </div>
        <p className="muted" style={{ fontSize: 14 }}>
          First fill {day(s.first)}. Latest fill {day(s.last)}.
        </p>
      </section>

      <div className="tiles" aria-label="Reliability and speed">
        <div className="tile">
          <div className="label">Orders filled</div>
          <div className="value figure">{s.fills}</div>
          <div className="foot">
            {s.repaid} repaid, {s.waiting} waiting, {s.failed} failed
          </div>
        </div>
        <div className="tile">
          <div className="label">Settlement success</div>
          <div className="value figure">{pct(s.successRate)}</div>
          <div className="foot">repaid ÷ (repaid + failed), n {decided}</div>
        </div>
        <div className="tile">
          <div className="label">Median fill → repaid</div>
          <div className="value figure">
            {s.lockMedian ?? "–"}
            <small>s</small>
          </div>
          <div className="foot">p90 {s.lockP90 ?? "–"} s, block timestamps</div>
        </div>
        <div className="tile">
          <div className="label">Median order → filled</div>
          <div className="value figure">
            {s.execMedian ?? "–"}
            <small>s</small>
          </div>
          <div className="foot">the solver&rsquo;s own speed</div>
        </div>
      </div>

      <div className="tiles" aria-label="Capital">
        <div className="tile">
          <div className="label">Capital fronted</div>
          <div className="value figure">
            {sfusd(s.fronted)}
            <small>sfUSD</small>
          </div>
          <div className="foot">paid out on Unichain</div>
        </div>
        <div className="tile">
          <div className="label">Capital recovered</div>
          <div className="value figure">
            {sfusd(s.recovered)}
            <small>sfUSD</small>
          </div>
          <div className="foot">released on Base, incl. {sfusd(s.earned)} in fees</div>
        </div>
        <div className="tile">
          <div className="label">Locked right now</div>
          <div className="value figure">
            {sfusd(s.lockedNow)}
            <small>sfUSD</small>
          </div>
          <div className="foot">fronted, not yet repaid</div>
        </div>
        <div className="tile">
          <div className="label">Capital turnover</div>
          <div className="value figure">
            {s.turnover !== undefined ? s.turnover.toFixed(1) : "–"}
            <small>×</small>
          </div>
          <div className="foot">fronted ÷ peak out at once ({sfusd(s.peakLocked)})</div>
        </div>
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="lock-h">
          <h2 id="lock-h">How long capital stayed locked</h2>
          <p className="sub">Fill to repayment for each of the last {recent.length} repaid orders, by block timestamp (whole seconds).</p>
          {recent.length ? (
            <BarsChart
              unit="s"
              median={s.lockMedian}
              ariaLabel={`Seconds from fill to repayment for ${recent.length} orders`}
              bars={recent.map((o) => ({
                key: o.orderId,
                v: o.settleTs! - o.fillTs!,
                label: new Date(o.fillTs! * 1000).toISOString().slice(5, 10),
                tip: (
                  <>
                    <strong>{short(o.orderId)}</strong> · {sfusd(o.fronted)} sfUSD · locked <strong className="num">{o.settleTs! - o.fillTs!} s</strong>
                    <br />
                    <span className="muted">filled {day(o.fillTs)}</span>
                  </>
                ),
              }))}
            />
          ) : (
            <p className="muted">No repaid orders yet.</p>
          )}
        </section>
        <section className="panel" aria-labelledby="score-h">
          <h2 id="score-h">Performance score</h2>
          {s.score !== undefined ? (
            <p className="figure" style={{ fontSize: 56, lineHeight: 1 }}>
              {s.score}
              <small style={{ fontSize: 22, color: "var(--text-2)" }}> / 100</small>
            </p>
          ) : (
            <p className="muted">
              Needs at least {MIN_FOR_SCORE} fills that were repaid or failed; this solver has {decided}.
            </p>
          )}
          <p className="muted" style={{ fontSize: 14, marginTop: 12 }}>
            {SCORE_FORMULA} A fill counts as failed if Reactive rejected it, Base ignored its callback, or it was not repaid within{" "}
            {STALL_S / 60} minutes. The score describes this solver&rsquo;s own record; it is not a ranking against other solvers.
          </p>
        </section>
      </div>

      <section className="panel" aria-labelledby="hist-h">
        <h2 id="hist-h">Latest fills</h2>
        <p className="sub">Each row links to its fill on Unichain, its repayment on Base, and the full evidence.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col" className="num">
                  Fronted
                </th>
                <th scope="col">State</th>
                <th scope="col" className="num">
                  Fill → repaid
                </th>
                <th scope="col">Fill</th>
                <th scope="col">Repayment</th>
              </tr>
            </thead>
            <tbody>
              {[...s.orders]
                .reverse()
                .slice(0, 25)
                .map((o) => (
                  <tr key={o.orderId}>
                    <td>
                      <Link href={`/app/order?id=${o.orderId}`} className="hash">
                        {short(o.orderId)}
                      </Link>
                    </td>
                    <td className="num">{sfusd(o.fronted)}</td>
                    <td>
                      <span className={`badge s-${o.state === "repaid" ? "settled" : o.state === "failed" ? "failed" : "in-progress"}`} title={o.why}>
                        {o.state === "repaid" ? "Repaid" : o.state === "failed" ? "Failed" : "Waiting"}
                      </span>
                    </td>
                    <td className="num">{o.settleTs !== undefined && o.fillTs !== undefined ? `${o.settleTs - o.fillTs} s` : "–"}</td>
                    <td>
                      <a href={txUrl.unichain(o.fillTx)} target="_blank" rel="noreferrer" className="hash">
                        {short(o.fillTx)} <IconExternal />
                      </a>
                    </td>
                    <td>
                      {o.fromState ? (
                        <span className="muted" title="The explorer index has not caught up; OriginSettler.orders() says Settled">
                          repaid, per contract state
                        </span>
                      ) : o.settleTx ? (
                        <a href={txUrl.base(o.settleTx)} target="_blank" rel="noreferrer" className="hash">
                          {short(o.settleTx)} <IconExternal />
                        </a>
                      ) : (
                        <span className="muted">{o.why ?? "–"}</span>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function Solvers() {
  const d = useChainData();
  const nowS = Math.floor(useNow(10_000) / 1000);
  const [hist, setHist] = useState<{ loading: boolean; data?: Loaded; err?: string }>({ loading: true });
  const [pick, setPick] = useState<string>();

  useEffect(() => {
    let live = true;
    loadHistory()
      .then((r) => live && setHist({ loading: false, data: r }))
      .catch((e) => live && setHist({ loading: false, err: errText(e) }));
    return () => {
      live = false;
    };
  }, []);

  // Fills without a repayment on record are checked against the contract once the live hour is in.
  const [rev, setRev] = useState(0);
  const merged = useMemo(() => {
    const m = new Map(hist.data?.records ?? []);
    mergeLive(m, d.orders);
    return m;
  }, [hist.data, d.orders]);
  useEffect(() => {
    if (!hist.data || !d.loaded.base || hist.data.reconciled !== undefined) return;
    reconcile(merged)
      .then((n) => {
        hist.data!.reconciled = n;
        // keep the corrections in the history map so they survive later merges
        for (const [id, r] of merged) if (r.settle?.fromState || r.refundedFromState) hist.data!.records.set(id, r);
        setRev((x) => x + 1);
      })
      .catch(() => {
        hist.data!.reconciled = 0;
      });
  }, [hist.data, d.loaded.base, merged]);
  const stats = useMemo(() => solverStats(merged.values(), nowS), [merged, nowS, rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !hist.loading && d.loaded.base;
  const selected = stats.find((s) => s.solver === pick) ?? stats[0];

  return (
    <div className="stack">
      <p className="page-intro">
        How each solver that has filled SNAPFILL orders has performed, and how hard its capital worked. Every figure is computed in your browser
        from on-chain events: fills on Unichain, repayments on Base.
      </p>

      <div className="notice" role="note">
        <IconInfo />
        <span>
          {hist.data ? (
            <>
              <strong>History covered:</strong> all OriginSettler and DestinationSettler events since {day(hist.data.since)}
              {hist.data.complete ? "" : " (older events beyond the page limit are not included)"}, from Blockscout&rsquo;s public index of Base
              Sepolia and Unichain Sepolia, decoded here with SNAPFILL&rsquo;s own ABI. The last hour is also read directly from the chains.
              Reactive rejections on Lasna are included for the last hour only.
              {hist.data.reconciled ? ` ${hist.data.reconciled} fills newer than the index were confirmed against OriginSettler's state directly.` : ""}
            </>
          ) : hist.err ? (
            <>
              <strong>History unavailable</strong> ({hist.err}). Showing the last hour only, read directly from the chains.
            </>
          ) : (
            <>Loading history since deployment…</>
          )}
        </span>
      </div>

      {ready && stats.length === 1 && (
        <div className="notice" role="note">
          <IconInfo />
          <span>
            One solver has filled orders so far: {KNOWN_SOLVERS[stats[0].solver.toLowerCase()] ?? short(stats[0].solver)}. This is a profile of
            its record, not a ranking. Anyone can fill orders;{" "}
            <a href={`${REPO_URL}#4-solver-bot-and-latency-benchmark`} target="_blank" rel="noreferrer">
              run your own solver
            </a>{" "}
            and it will appear here.
          </span>
        </div>
      )}

      {!ready ? (
        <p className="muted">Reading fills and repayments…</p>
      ) : stats.length === 0 ? (
        <div className="notice warn">
          <IconAlert />
          <span>No fills found in the data available.</span>
        </div>
      ) : (
        <>
          {stats.length > 1 && (
            <section className="panel" aria-labelledby="all-h">
              <h2 id="all-h">Solvers</h2>
              <p className="sub">Sorted by number of fills. Select one to see its profile.</p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Solver</th>
                      <th scope="col" className="num">
                        Fills
                      </th>
                      <th scope="col" className="num">
                        Success
                      </th>
                      <th scope="col" className="num">
                        Median fill → repaid
                      </th>
                      <th scope="col" className="num">
                        Volume
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.map((s) => (
                      <tr key={s.solver} className="row-btn" onClick={() => setPick(s.solver)} aria-selected={selected?.solver === s.solver}>
                        <td>
                          <button className="link-btn hash" onClick={() => setPick(s.solver)}>
                            {short(s.solver)}
                          </button>{" "}
                          <span className="muted">{KNOWN_SOLVERS[s.solver.toLowerCase()] ? "SNAPFILL team" : ""}</span>
                        </td>
                        <td className="num">{s.fills}</td>
                        <td className="num">{pct(s.successRate)}</td>
                        <td className="num">{s.lockMedian ?? "–"} s</td>
                        <td className="num">{sfusd(s.fronted)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {selected && <Profile s={selected} />}
        </>
      )}
    </div>
  );
}
