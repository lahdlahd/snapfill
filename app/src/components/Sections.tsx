import { BENCHMARK } from "@/lib/benchmark";
import { addr, addressUrl, REPO_URL } from "@/lib/config";

const num = (s: number) => s.toFixed(s < 1 ? 2 : 1);
const fmt = (s: number) => `${num(s)} s`;

export function Results() {
  return (
    <section className="results" aria-labelledby="results-h">
      <h2 id="results-h">Measured on testnet</h2>
      <p className="lede">
        {BENCHMARK.orders} orders, one at a time, on {BENCHMARK.date}. {BENCHMARK.settled} of {BENCHMARK.orders} settled.
        Every transaction is linked in the{" "}
        <a href={`${REPO_URL}/blob/main/${BENCHMARK.reportPath}`} target="_blank" rel="noreferrer">
          full report
        </a>
        .
      </p>
      <div className="table-wrap">
        <table>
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
                Range
              </th>
            </tr>
          </thead>
          <tbody>
            {BENCHMARK.legs.map((l) => (
              <tr key={l.label} className={"key" in l && l.key ? "is-key" : ""}>
                <th scope="row">{l.label}</th>
                <td className="num">{fmt(l.median)}</td>
                <td className="num">{fmt(l.p90)}</td>
                <td className="num">
                  {num(l.min)}–{fmt(l.max)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        Wall-clock times on one machine, with events found by polling every 200 ms, so they are upper bounds. By block
        timestamp, every settlement on Base landed within 1 s of its fill on Unichain.
      </p>
    </section>
  );
}

export function HowItWorks() {
  const contracts = [
    { name: "OriginSettler", chain: "Base Sepolia", a: addr.originSettler, url: addressUrl.base, role: "Holds the locked tokens and repays the solver." },
    { name: "DestinationSettler", chain: "Unichain Sepolia", a: addr.destSettler, url: addressUrl.unichain, role: "Records each fill." },
    { name: "SnapfillReactive", chain: "Reactive Lasna", a: addr.reactive, url: addressUrl.lasna, role: "Matches fills to orders and requests the repayment." },
  ];
  return (
    <section className="how" aria-labelledby="how-h">
      <h2 id="how-h">How it works</h2>
      <ol className="how-steps">
        <li>
          <strong>You open an order on Base Sepolia.</strong> Your sfUSD is locked in the OriginSettler. The order&rsquo;s ID is a
          hash of every term: amounts, recipient, chains and deadline.
        </li>
        <li>
          <strong>A solver pays you on Unichain Sepolia.</strong> The DestinationSettler recomputes the ID from the terms the
          solver actually honoured, so a fill that pays less, pays someone else or uses another chain matches no order.
        </li>
        <li>
          <strong>Reactive Network checks the fill.</strong> The SnapfillReactive contract on Lasna watches both chains. When a
          fill matches an open order, it asks Reactive to call the OriginSettler on Base. Each order is paid once, in either
          order of arrival.
        </li>
        <li>
          <strong>The solver is repaid on Base Sepolia.</strong> Only Reactive&rsquo;s callback proxy, carrying our Reactive
          contract&rsquo;s address, can release the locked tokens. No relayer, keeper or oracle is involved.
        </li>
      </ol>
      <ul className="contracts">
        {contracts.map((c) => (
          <li key={c.name}>
            <a href={c.url(c.a)} target="_blank" rel="noreferrer">
              {c.name}
            </a>{" "}
            <span className="muted">on {c.chain}.</span> {c.role}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Limits() {
  return (
    <section className="limits" aria-labelledby="limits-h">
      <h2 id="limits-h">Limits</h2>
      <ul>
        <li>Testnets and test tokens only. sfUSD has no value.</li>
        <li>One direction, Base Sepolia to Unichain Sepolia, with a single demo solver run by the SNAPFILL team. Anyone can fill.</li>
        <li>
          Reactive repays as soon as it sees the fill, before the fill is final. A reorg on Unichain after repayment is not
          handled; that is the trade for speed.
        </li>
        <li>SNAPFILL follows the open, fill and settle flow of ERC-7683 but uses its own order format.</li>
      </ul>
    </section>
  );
}
