"use client";
import Link from "next/link";
import { useState } from "react";
import { useConnection } from "wagmi";
import { SolverStatus } from "@/components/ChainHealth";
import { useNow } from "@/components/Lifecycle";
import { FILTERS, isMine, OrdersTable } from "@/components/OrdersTable";
import { useChainData } from "@/lib/chainStore";
import { CHAIN_NAME, type ChainKey } from "@/lib/config";
import { lifecycle } from "@/lib/lifecycle";
import { IconAlert } from "@/components/Icons";

export default function LiveOrders() {
  const d = useChainData();
  const { address } = useConnection();
  const nowS = Math.floor(useNow(2000) / 1000);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [onlyMine, setOnlyMine] = useState(false);

  const failing = (Object.keys(d.health) as ChainKey[]).filter((k) => d.health[k].state === "retrying");
  const rows = d.orders.filter((o) => (filter === "all" || lifecycle(o, nowS, d.refundGrace).outcome === filter) && (!onlyMine || isMine(o, address)));

  return (
    <div className="stack">
      <p className="page-intro">
        Every order opened on Base Sepolia in the last hour, joined with its fill on Unichain, Reactive&rsquo;s record on Lasna and
        its repayment on Base. Read directly from the three chains every few seconds. Orders tagged &ldquo;demo&rdquo; are scheduled
        demo traffic from the SNAPFILL team: real orders, settled on-chain like any other. <SolverStatus />
      </p>
      {failing.length > 0 && (
        <div className="notice error" role="status">
          <IconAlert />
          <span>
            {failing.map((k) => `${CHAIN_NAME[k]}: ${d.health[k].error}`).join(". ")}. Retrying with backoff; the stages from that chain may
            lag until it answers. <Link href="/app#network">Network status</Link>
          </span>
        </div>
      )}
      <section className="panel">
        <div className="panel-head">
          <div className="filters" role="group" aria-label="Filter by status">
            {FILTERS.map((f) => (
              <button key={f.key} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label}
              </button>
            ))}
          </div>
          {address && (
            <label className="muted" style={{ fontSize: 14, display: "inline-flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> Only my orders
            </label>
          )}
        </div>
        {!d.loaded.base ? (
          <p className="muted">Reading the last hour from Base Sepolia…</p>
        ) : (
          <OrdersTable
            orders={rows}
            grace={d.refundGrace}
            me={address}
            actions
            empty={d.orders.length ? "No orders match this filter." : <>No orders in the last hour. <Link href="/app/create">Create one</Link>.</>}
          />
        )}
        <p className="track-foot">
          Select an order to see its five stages. Open → repaid uses block timestamps on Base, which are whole seconds. Your orders
          have an emerald edge.
        </p>
      </section>
    </div>
  );
}
