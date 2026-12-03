import Link from "next/link";
import { Mark } from "@/components/Icons";
import { Route } from "@/components/Route";
import { BENCH, onchain, stats } from "@/lib/benchmark";
import { REPO_URL } from "@/lib/config";

export default function Landing() {
  const key = stats(BENCH.runs, "fillToRepaid");
  const n = BENCH.runs.length;
  const oc = onchain();
  return (
    <div className="site">
      <header className="site-nav">
        <Link href="/" className="wordmark">
          <Mark />
          SNAPFILL
        </Link>
        <nav aria-label="Site">
          <a href="#how">How it works</a>
          <Link href="/app/performance">Performance</Link>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <Link href="/app" className="btn primary small">
            Open the app
          </Link>
        </nav>
      </header>

      <main>
        <section className="hero">
          <h1>
            Your capital shouldn&rsquo;t wait for <span style={{ whiteSpace: "nowrap" }}>cross-chain</span> settlement.
          </h1>
          <p>SNAPFILL detects and verifies fills across chains, then uses Reactive to trigger solver repayments in seconds.</p>
          <div className="hero-actions">
            <Link href="/app/create" className="btn primary">
              Create a test order
            </Link>
            <Link href="/app/orders" className="btn">
              Watch live orders
            </Link>
          </div>
        </section>

        <section className="hero-route" aria-labelledby="route-h">
          <div className="hero-route-caption">
            <h2 id="route-h" style={{ fontSize: 15, fontVariationSettings: '"wdth" 100', letterSpacing: 0, fontWeight: 500, color: "var(--text-2)" }}>
              From a solver&rsquo;s fill to its repayment
            </h2>
            <span>
              <strong>
                Repaid within {oc.max} s of the fill in {oc.n} of {oc.n} testnet orders
              </strong>{" "}
              by block timestamp ({oc.within1} within 1 s). {key.median.toFixed(1)} s median by wall clock.
            </span>
          </div>
          <Route />
        </section>

        <section className="band" aria-labelledby="problem-h">
          <div className="split">
            <div>
              <h2 id="problem-h">Solvers front the money. Then they wait.</h2>
              <p className="lede">
                In an intent-based bridge, a solver pays the user on the destination chain with its own funds, and is repaid from
                the user&rsquo;s locked deposit on the origin chain. Until that repayment arrives, the solver&rsquo;s capital is stuck.
              </p>
              <p className="lede">
                Repayment usually waits on batching, a challenge window or an off-chain relayer. The longer the wait, the more
                capital a solver needs to keep filling, and the higher the fee it has to charge.
              </p>
            </div>
            <div className="wait-compare" role="group" aria-label="Time a solver's capital is locked">
              <div className="wait-row">
                <div className="k">Typical intent bridges</div>
                <div className="v">Minutes to hours</div>
                <div className="note">Repayments batched, or held behind a dispute window</div>
              </div>
              <div className="wait-row is-us">
                <div className="k">SNAPFILL on testnet, fill block to repayment block</div>
                <div className="v figure">&le; {oc.max} s</div>
                <div className="note">
                  {oc.n} of {oc.n} orders by block timestamp, {oc.within1} within 1 s. By wall clock, {key.median.toFixed(2)} s median.{" "}
                  <Link href="/app/performance">See every run</Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="band" id="how" aria-labelledby="how-h">
          <h2 id="how-h">How it works</h2>
          <p className="lede">
            Three contracts on three chains. The middle one runs on Reactive Network and is the only thing that can release funds.
            The solver is any market participant who chooses to fill; settling it needs no bot, relayer or keeper.
          </p>
          <ol className="steps-list">
            <li>
              <h3>The user opens an order</h3>
              <p>sfUSD is locked in OriginSettler on Base Sepolia. The order ID is a hash of every term of the order.</p>
            </li>
            <li>
              <h3>A solver fills it</h3>
              <p>The solver pays the recipient on Unichain Sepolia. DestinationSettler records the fill under the same ID.</p>
            </li>
            <li>
              <h3>Reactive verifies</h3>
              <p>SnapfillReactive sees both events, checks they match, and requests a callback to Base. No relayer is involved.</p>
            </li>
            <li>
              <h3>The solver is repaid</h3>
              <p>The callback reaches OriginSettler, which releases the locked funds to the solver. If nobody fills, the user is refunded.</p>
            </li>
          </ol>
        </section>

        <section className="band" aria-labelledby="why-h">
          <div className="split">
            <h2 id="why-h">Why it matters to solvers</h2>
            <ul className="reasons">
              <li>
                <h3>The same capital fills more orders</h3>
                <p>Repaid seconds after filling, a solver can recycle one balance through many orders instead of parking it until settlement.</p>
              </li>
              <li>
                <h3>Nothing to trust but the chains</h3>
                <p>Repayment is triggered by on-chain events and executed by Reactive&rsquo;s callback. There is no relayer to run, pay or wait for.</p>
              </li>
              <li>
                <h3>Every step is on-chain evidence</h3>
                <p>Each order&rsquo;s fill, verification and repayment are separate transactions anyone can check. The app links every one.</p>
              </li>
            </ul>
          </div>
        </section>

        <section className="band" aria-labelledby="start-h">
          <h2 id="start-h">Getting started</h2>
          <p className="lede">Everything runs on testnets with a free test token. Nothing here has real value.</p>
          <div className="start-grid">
            <div className="start-card">
              <h3>Send an order</h3>
              <ol>
                <li>Get Base Sepolia ETH for gas from a faucet.</li>
                <li>Open the app and connect your wallet.</li>
                <li>Mint 100 test sfUSD and approve SNAPFILL.</li>
                <li>Open an order and watch each stage settle.</li>
              </ol>
              <Link href="/app/create" className="btn primary">
                Create a test order
              </Link>
            </div>
            <div className="start-card">
              <h3>Run a solver</h3>
              <ol>
                <li>Clone the repository and fund a key on Unichain Sepolia.</li>
                <li>Start the solver bot. It fills new orders and is repaid by Reactive.</li>
              </ol>
              <code className="code">{`cd bot && npm install\nnpm run solver`}</code>
              <a href={REPO_URL} className="btn" target="_blank" rel="noreferrer">
                Read the setup guide
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="site-foot">
        <span>Built for the Reactive Omni Buildathon, track Every Second Counts.</span>
        <span>Testnets only: Base Sepolia, Unichain Sepolia, Reactive Lasna.</span>
      </footer>
    </div>
  );
}
