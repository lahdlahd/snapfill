"use client";
import Link from "next/link";
import { useConnection } from "wagmi";
import { useTrack } from "@/components/AppState";
import { ChainHealth, SettlementFunds, SolverStatus } from "@/components/ChainHealth";
import { LiveTrack } from "@/components/LiveTrack";
import { useNow } from "@/components/Lifecycle";
import { isMine, OrdersTable } from "@/components/OrdersTable";
import { Route } from "@/components/Route";
import { useChainData } from "@/lib/chainStore";
import { lifecycle } from "@/lib/lifecycle";

export default function Overview() {
  const d = useChainData();
  const { address } = useConnection();
  const { track } = useTrack();
  const nowS = Math.floor(useNow(5000) / 1000);
  const ready = d.loaded.base;
  const outcomes = d.orders.map((o) => lifecycle(o, nowS, d.refundGrace).outcome);
  const repaid = outcomes.filter((x) => x === "settled").length;
  const times = d.orders
    .filter((o) => o.repaid?.ts !== undefined && o.opened.ts !== undefined)
    .map((o) => o.repaid!.ts! - o.opened.ts!)
    .sort((a, b) => a - b);
  const median = times.length ? (times.length % 2 ? times[(times.length - 1) / 2] : (times[times.length / 2 - 1] + times[times.length / 2]) / 2) : undefined;
  const mine = d.orders.filter((o) => isMine(o, address)).length;

  const dash = <span className="muted">–</span>;
  return (
    <div className="stack">
      <div className="tiles" aria-label="Last hour on testnet">
        <div className="tile">
          <div className="label">Orders opened, last hour</div>
          <div className="value figure">{ready ? d.orders.length : dash}</div>
          <div className="foot">Read from Base Sepolia</div>
        </div>
        <div className="tile">
          <div className="label">Solvers repaid</div>
          <div className="value figure">{ready ? repaid : dash}</div>
          <div className="foot">{ready && d.orders.length ? `of ${d.orders.length} orders` : "–"}</div>
        </div>
        <div className="tile">
          <div className="label">Median open → repaid</div>
          <div className="value figure">
            {median !== undefined ? (
              <>
                {median}
                <small>s</small>
              </>
            ) : (
              dash
            )}
          </div>
          <div className="foot">Block timestamps, whole seconds</div>
        </div>
        <div className="tile">
          <div className="label">Your orders, last hour</div>
          <div className="value figure">{address ? (ready ? mine : dash) : dash}</div>
          <div className="foot">{address ? "Owner or recipient is you" : "Connect a wallet to see yours"}</div>
        </div>
      </div>

      <div className="grid-2">
        <section className="panel" id="network" aria-labelledby="net-h">
          <div className="panel-head">
            <h2 id="net-h">Network</h2>
            <Link href="/app/create" className="btn primary small">
              Create order
            </Link>
          </div>
          <ChainHealth />
          <SettlementFunds />
          <p style={{ marginTop: 16, fontSize: 15 }}>
            <SolverStatus />
          </p>
        </section>
        {track ? (
          <LiveTrack compact />
        ) : (
          <section className="panel" aria-labelledby="route-h">
            <h2 id="route-h">The settlement route</h2>
            <p className="sub">What happens after a solver fills an order. Times are medians of 20 testnet orders.</p>
            <Route compact />
          </section>
        )}
      </div>

      <section className="panel" aria-labelledby="recent-h">
        <div className="panel-head">
          <h2 id="recent-h">Latest orders</h2>
          <Link href="/app/orders">All live orders</Link>
        </div>
        {d.health.base.state === "retrying" && !ready ? (
          <p className="error-text">Base Sepolia is not answering: {d.health.base.error}. Retrying.</p>
        ) : !ready ? (
          <p className="muted">Reading the last hour from Base Sepolia…</p>
        ) : (
          <OrdersTable orders={d.orders.slice(0, 5)} grace={d.refundGrace} me={address} empty="No orders in the last hour." />
        )}
      </section>
    </div>
  );
}
