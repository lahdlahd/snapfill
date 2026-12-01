import { StageDot } from "@/components/Lifecycle";
import { Route } from "@/components/Route";
import { addr, addressUrl, REPO_URL, short } from "@/lib/config";
import { IconExternal } from "@/components/Icons";

const contracts = [
  { name: "OriginSettler", chain: "Base Sepolia", a: addr.originSettler, url: addressUrl.base, role: "Locks the user's tokens. Releases them to the solver only on a callback from Reactive, or back to the user after the deadline." },
  { name: "DestinationSettler", chain: "Unichain Sepolia", a: addr.destSettler, url: addressUrl.unichain, role: "Takes the solver's payment to the user and records the fill. Recomputes the order ID from the terms actually honoured." },
  { name: "SnapfillReactive", chain: "Reactive Lasna", a: addr.reactive, url: addressUrl.lasna, role: "Subscribed to both contracts. Matches each fill to an open order and requests the repayment callback on Base." },
];

const states = [
  { state: "done" as const, label: "Done", text: "The event that proves this stage is on-chain. Its transaction is linked." },
  { state: "pending" as const, label: "Pending", text: "This is the stage the order is waiting on now." },
  { state: "failed" as const, label: "Failed", text: "Reactive rejected the fill, or Base ignored the callback. The order cannot settle." },
  { state: "expired" as const, label: "Expired", text: "No solver filled the order before its deadline. It can be refunded after the grace period." },
  { state: "waiting" as const, label: "Not started", text: "An earlier stage has to finish first." },
];

export default function HowItWorks() {
  return (
    <div className="stack">
      <section className="mechanism" aria-labelledby="mech-h">
        <h2 id="mech-h">A fill on one chain repays the solver on another, in seconds</h2>
        <p>
          A Reactive Network contract watches Unichain for fills and Base for orders. When a fill matches an open order, it asks
          Reactive to call Base, and the locked funds go to the solver. No relayer, keeper or oracle sits in between.
        </p>
        <Route />
      </section>

      <div className="grid-2">
        <section className="panel prose" aria-labelledby="life-h">
          <h2 id="life-h">The five stages of an order</h2>
          <p className="sub">Every order in the app shows these stages, each backed by an on-chain event.</p>
          <ol style={{ paddingLeft: 20, display: "grid", gap: 10, margin: 0 }}>
            <li>
              <strong>Order open</strong> <span className="muted">· Base.</span> The user locks sfUSD in OriginSettler. The order ID is a
              hash of every term: amounts, recipient, chains and deadline.
            </li>
            <li>
              <strong>Fill detected</strong> <span className="muted">· Unichain.</span> A solver pays the recipient through
              DestinationSettler, which emits <code>Filled</code>.
            </li>
            <li>
              <strong>Reactive validating</strong> <span className="muted">· Lasna.</span> Reactive delivers the fill to SnapfillReactive,
              which checks it names this origin and an order it has seen. A fill that pays less or pays someone else produces a
              different ID and matches nothing.
            </li>
            <li>
              <strong>Settlement requested</strong> <span className="muted">· Lasna.</span> SnapfillReactive emits{" "}
              <code>SettlementRequested</code> and asks Reactive for a callback to Base. Each order is requested once.
            </li>
            <li>
              <strong>Solver repaid</strong> <span className="muted">· Base.</span> Reactive&rsquo;s callback proxy calls OriginSettler,
              which checks the sender is our Reactive contract and pays the solver.
            </li>
          </ol>
        </section>

        <section className="panel" aria-labelledby="states-h">
          <h2 id="states-h">How states are shown</h2>
          <p className="sub">A stage is never shown as done before its event is on-chain.</p>
          <ul className="legend-states">
            {states.map((s) => (
              <li key={s.state} className={`stage is-${s.state}`} style={{ display: "flex", padding: 0, opacity: 1 }}>
                <StageDot state={s.state} />
                <span>
                  <strong>{s.label}.</strong> <span className="muted">{s.text}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="muted" style={{ marginTop: 16, fontSize: 14 }}>
            One inference is allowed: a repayment on Base can only come from Reactive&rsquo;s callback, so it also proves the
            validation and settlement request if Lasna&rsquo;s RPC could not be read. Those stages then say so instead of linking a
            transaction.
          </p>
        </section>
      </div>

      <section className="panel" aria-labelledby="contracts-h">
        <h2 id="contracts-h">The contracts</h2>
        <p className="sub">
          Deployed on testnets. Source, tests and deploy scripts are on{" "}
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          .
        </p>
        <div className="contracts">
          {contracts.map((c) => (
            <div key={c.name}>
              <strong>
                {c.name} <span className="muted" style={{ fontWeight: 400 }}>on {c.chain}</span>
              </strong>
              <a href={c.url(c.a)} target="_blank" rel="noreferrer" className="hash">
                {short(c.a)} <IconExternal />
              </a>
              <span className="role">{c.role}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel prose" aria-labelledby="limits-h">
        <h2 id="limits-h">Limits</h2>
        <ul>
          <li>Testnets and test tokens only. sfUSD has no value.</li>
          <li>One direction, Base Sepolia to Unichain Sepolia, with one demo solver run by the SNAPFILL team. Anyone can fill.</li>
          <li>Reactive repays as soon as it sees the fill, before the fill is final. A reorg on Unichain after repayment is not handled; that is the trade for speed.</li>
          <li>If no solver fills an order, it is refundable after its deadline plus a grace period. Refunds are not automatic: anyone can send one, and the funds go to the order&rsquo;s owner.</li>
          <li>SNAPFILL follows the open, fill and settle flow of ERC-7683 but uses its own order format.</li>
        </ul>
      </section>
    </div>
  );
}
