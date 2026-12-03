import { RunsChart } from "@/components/RunsChart";
import { IconExternal } from "@/components/Icons";
import { BENCH, BURST, BURST_LEGS, fmtS, LEGS, onchain, stats } from "@/lib/benchmark";
import { REPO_URL, short, txUrl } from "@/lib/config";

export default function Performance() {
  const key = stats(BENCH.runs, "fillToRepaid");
  const whole = stats(BENCH.runs, "whole");
  const firstWhole = stats(BENCH.firstRuns, "whole");
  const firstKey = stats(BENCH.firstRuns, "fillToRepaid");
  const legs = LEGS.map((l) => ({ ...l, s: stats(BENCH.runs, l.key) }));
  const top = Math.ceil(Math.max(...legs.map((l) => l.s.max)));
  const pct = (v: number) => `${(v / top) * 100}%`;
  const ok = BENCH.runs.length;
  const oc = onchain();
  const bKey = stats(BURST.runs, "fillToRepaid");
  const bLegs = BURST_LEGS.map((l) => ({ ...l, s: stats(BURST.runs, l.key) }));

  return (
    <div className="stack">
      <p className="page-intro">
        Real orders on testnet: {ok} one at a time on {BENCH.date}, {BURST.opened} with five in flight on {BURST.date}, and a first run of{" "}
        {BENCH.firstRuns.length} with an earlier solver. All were repaid. Every number here is computed from the raw run logs in the
        repository, and every transaction is linked in the{" "}
        <a href={`${REPO_URL}/blob/main/${BENCH.reportPath}`} target="_blank" rel="noreferrer">
          full report
        </a>
        .
      </p>

      <section className="panel" aria-labelledby="oc-h">
        <h2 id="oc-h">On-chain: fill block to repayment block</h2>
        <p className="sub">
          Read from the chains themselves, with no polling or wall clock: the timestamp of the fill&rsquo;s block on Unichain Sepolia and of
          the repayment&rsquo;s block on Base Sepolia, for every benchmark order.
        </p>
        <div className="tiles" style={{ marginTop: 16, marginBottom: 0, gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          <div className="tile">
            <div className="label">Repaid within</div>
            <div className="value figure">
              {oc.max}
              <small>s</small>
            </div>
            <div className="foot">
              of the fill, in {oc.n} of {oc.n} orders
            </div>
          </div>
          <div className="tile">
            <div className="label">Within 1 s</div>
            <div className="value figure">
              {oc.within1}
              <small>/{oc.n}</small>
            </div>
            <div className="foot">orders</div>
          </div>
          <div className="tile">
            <div className="label">Median gap</div>
            <div className="value figure">
              {oc.median}
              <small>s</small>
            </div>
            <div className="foot">block timestamps are whole seconds</div>
          </div>
        </div>
      </section>

      <div className="tiles">
        <div className="tile">
          <div className="label">Fill → solver repaid, median</div>
          <div className="value figure">
            {key.median.toFixed(2)}
            <small>s</small>
          </div>
          <div className="foot">p90 {fmtS(key.p90)}</div>
        </div>
        <div className="tile">
          <div className="label">Slowest of {key.n}</div>
          <div className="value figure">
            {key.max.toFixed(2)}
            <small>s</small>
          </div>
          <div className="foot">fastest {fmtS(key.min)}</div>
        </div>
        <div className="tile">
          <div className="label">Whole loop, median</div>
          <div className="value figure">
            {whole.median.toFixed(2)}
            <small>s</small>
          </div>
          <div className="foot">order sent → solver repaid</div>
        </div>
        <div className="tile">
          <div className="label">Orders repaid</div>
          <div className="value figure">
            {ok}
            <small>/{ok}</small>
          </div>
          <div className="foot">none failed</div>
        </div>
      </div>

      <section className="panel" aria-labelledby="runs-h">
        <h2 id="runs-h">Fill confirmed to solver repaid, every order</h2>
        <p className="sub">Seconds from the solver&rsquo;s fill receipt on Unichain to the repayment seen on Base.</p>
        <RunsChart runs={BENCH.runs} median={key.median} />
      </section>

      <section className="panel" aria-labelledby="legs-h">
        <h2 id="legs-h">Each leg of the trip</h2>
        <p className="sub">Range from fastest to slowest, with the median and 90th percentile.</p>
        <div className="range-plot">
          {legs.map((l) => (
            <div className="range-row" key={l.key}>
              <span className="lbl">
                {l.label}
                {l.note && (
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>
                    {l.note}
                  </span>
                )}
              </span>
              <span className="range-track" aria-hidden>
                <span className="axis" />
                <span className="span" style={{ left: pct(l.s.min), width: `calc(${pct(l.s.max - l.s.min)})` }} />
                <span className="p90" style={{ left: pct(l.s.p90) }} />
                <span className="med" style={{ left: pct(l.s.median) }} />
              </span>
              <span className="val figure" aria-label={`median ${l.s.median.toFixed(2)} seconds`}>
                {fmtS(l.s.median)}
              </span>
            </div>
          ))}
        </div>
        <div className="chart-key">
          <span>
            <i style={{ width: 12, height: 12, borderRadius: "50%", background: "var(--primary)" }} /> median
          </span>
          <span>
            <i style={{ width: 2, height: 12, background: "var(--mint)" }} /> 90th percentile
          </span>
          <span>
            <i style={{ width: 18, height: 8, borderRadius: 4, background: "rgb(16 185 129 / 0.35)" }} /> fastest to slowest
          </span>
          <span>Scale 0 to {top} s</span>
        </div>
        <div className="table-wrap" style={{ marginTop: 24 }}>
          <table>
            <caption className="sr-only">Leg timings in seconds</caption>
            <thead>
              <tr>
                <th scope="col">Leg</th>
                <th scope="col" className="num">
                  Median
                </th>
                <th scope="col" className="num">
                  p90
                </th>
                <th scope="col" className="num">
                  Fastest
                </th>
                <th scope="col" className="num">
                  Slowest
                </th>
                <th scope="col" className="num">
                  n
                </th>
              </tr>
            </thead>
            <tbody>
              {legs.map((l) => (
                <tr key={l.key}>
                  <th scope="row" style={{ fontWeight: 500, color: "var(--text)", fontSize: 15, borderBottom: 0 }}>
                    {l.label}
                  </th>
                  <td className="num">{fmtS(l.s.median)}</td>
                  <td className="num">{fmtS(l.s.p90)}</td>
                  <td className="num">{fmtS(l.s.min)}</td>
                  <td className="num">{fmtS(l.s.max)}</td>
                  <td className="num">{l.s.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel" aria-labelledby="burst-h">
        <h2 id="burst-h">
          Under load: {BURST.opened} orders, {BURST.size} at a time
        </h2>
        <p className="sub">
          {BURST.date}. Orders sent in bursts of {BURST.size} back to back, so {BURST.size} were in flight together.{" "}
          {BURST.runs.length} of {BURST.opened} repaid.{" "}
          <a href={`${REPO_URL}/blob/main/${BURST.reportPath}`} target="_blank" rel="noreferrer">
            Full report
          </a>
          .
        </p>
        <RunsChart runs={BURST.runs} median={bKey.median} />
        <div className="table-wrap" style={{ marginTop: 24 }}>
          <table>
            <caption className="sr-only">Leg timings in seconds with {BURST.size} orders in flight</caption>
            <thead>
              <tr>
                <th scope="col">Leg</th>
                <th scope="col" className="num">
                  Median
                </th>
                <th scope="col" className="num">
                  p90
                </th>
                <th scope="col" className="num">
                  Fastest
                </th>
                <th scope="col" className="num">
                  Slowest
                </th>
                <th scope="col" className="num">
                  n
                </th>
              </tr>
            </thead>
            <tbody>
              {bLegs.map((l) => (
                <tr key={l.key}>
                  <th scope="row" style={{ fontWeight: 500, color: "var(--text)", fontSize: 15, borderBottom: 0 }}>
                    {l.label}
                  </th>
                  <td className="num">{fmtS(l.s.median)}</td>
                  <td className="num">{fmtS(l.s.p90)}</td>
                  <td className="num">{fmtS(l.s.min)}</td>
                  <td className="num">{fmtS(l.s.max)}</td>
                  <td className="num">{l.s.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="sub" style={{ marginTop: 16 }}>
          Fill → repaid is {fmtS(bKey.median - key.median)} slower at the median than with one order at a time, and none failed. Two legs are left out: with this many orders in flight the Reactive request and the repayment were often
          found in the same 200&nbsp;ms poll, and the solver often filled an order before the benchmark saw it opened.
        </p>
      </section>

      <div className="grid-2">
        <section className="panel prose" aria-labelledby="method-h">
          <h2 id="method-h">How this was measured</h2>
          <ul>
            <li>Wall-clock times on one machine. Each event was found by polling the chain&rsquo;s RPC every 200&nbsp;ms, so every time is an upper bound.</li>
            <li>One order in flight at a time, 2&nbsp;s apart, 10 sfUSD each, filled by the demo solver bot.</li>
            <li>By block timestamp, every repayment on Base landed within 1&nbsp;s of its fill on Unichain.</li>
            <li>
              An earlier run the same evening with a slower solver: whole loop {fmtS(firstWhole.median)} median, fill → repaid{" "}
              {fmtS(firstKey.median)}. The Reactive leg barely changed; the solver did.{" "}
              <a href={`${REPO_URL}/blob/main/${BENCH.firstReportPath}`} target="_blank" rel="noreferrer">
                That report
              </a>
              .
            </li>
          </ul>
        </section>
        <section className="panel" aria-labelledby="ev-h">
          <h2 id="ev-h">Check one yourself</h2>
          <p className="sub">The fastest order of the run, transaction by transaction.</p>
          {(() => {
            const r = [...BENCH.runs].sort((a, b) => (a.fillToRepaid ?? 1e9) - (b.fillToRepaid ?? 1e9))[0];
            const rows: [string, string | null, (h: string) => string][] = [
              ["Order opened on Base", r.openTx, txUrl.base],
              ["Filled on Unichain", r.fillTx, txUrl.unichain],
              ["Reactive request on Lasna", r.reactTx, txUrl.lasna],
              ["Solver repaid on Base", r.settleTx, txUrl.base],
            ];
            return (
              <div className="contracts">
                {rows.map(([l, h, u]) => (
                  <div key={l}>
                    <span>{l}</span>
                    {h ? (
                      <a className="hash" href={u(h)} target="_blank" rel="noreferrer">
                        {short(h)} <IconExternal />
                      </a>
                    ) : (
                      <span className="muted">not recorded</span>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}
        </section>
      </div>
    </div>
  );
}
