"use client";
import Link from "next/link";
import { Fragment, useState } from "react";
import { useConnection, useSwitchChain, useWriteContract } from "wagmi";
import { originSettlerAbi } from "@/lib/abi";
import type { OrderRow } from "@/lib/chainStore";
import { addr, AUTO_REFUND_SINCE, baseSepolia, clients, isDemo, sfusd, short, txUrl, walletErr } from "@/lib/config";
import { lifecycle, type Outcome } from "@/lib/lifecycle";

import { OutcomeBadge, Pips, Stages, useNow } from "./Lifecycle";

const ago = (s: number, nowS: number) => {
  const d = Math.max(0, nowS - s);
  return d < 60 ? `${d} s ago` : d < 3600 ? `${Math.floor(d / 60)} min ago` : d < 86400 ? `${Math.floor(d / 3600)} h ago` : `${Math.floor(d / 86400)} d ago`;
};
const clock = (s: number) => new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function isMine(o: OrderRow, me?: string) {
  if (!me) return false;
  const m = me.toLowerCase();
  return o.user.toLowerCase() === m || o.recipient.toLowerCase() === m;
}

function Evidence({ o }: { o: OrderRow }) {
  const items: [string, string | undefined, (h: string) => string][] = [
    ["Open", o.opened.tx, txUrl.base],
    ["Fill", o.filled?.tx, txUrl.unichain],
    ["Reactive", o.requested?.tx ?? o.rejected?.tx, txUrl.lasna],
    [o.refunded ? "Refund" : "Repay", o.refunded?.tx ?? o.repaid?.tx, txUrl.base],
  ];
  return (
    <span className="evidence">
      {items.map(([label, h, url]) =>
        h ? (
          <a key={label} href={url(h)} target="_blank" rel="noreferrer" title={h}>
            {label}
          </a>
        ) : (
          <span key={label} className="muted" title="No transaction yet">
            {label}
          </span>
        ),
      )}
    </span>
  );
}

export function RefundButton({ o, onDone }: { o: OrderRow; onDone?: () => void }) {
  const { isConnected, chainId } = useConnection();
  const write = useWriteContract();
  const switchChain = useSwitchChain();
  const [state, setState] = useState<string>();
  const [err, setErr] = useState<string>();
  if (!isConnected) return <span className="muted">Connect a wallet to refund</span>;
  if (chainId !== baseSepolia.id)
    return (
      <button className="btn small" onClick={() => switchChain.mutate({ chainId: baseSepolia.id })}>
        Switch to Base Sepolia
      </button>
    );
  const go = async () => {
    setErr(undefined);
    try {
      setState("Confirm in your wallet…");
      const hash = await write.mutateAsync({ chainId: baseSepolia.id, address: addr.originSettler, abi: originSettlerAbi, functionName: "refund", args: [o.orderId] });
      setState("Refunding…");
      const r = await clients.base.waitForTransactionReceipt({ hash, pollingInterval: 500 });
      if (r.status !== "success") throw new Error("The refund reverted on Base Sepolia.");
      setState("Refund confirmed. It will show here in a few seconds.");
      onDone?.();
    } catch (e) {
      const w = walletErr(e);
      setErr(/NotRefundable/.test(w.text) ? "Not refundable yet, or already settled." : w.text);
      setState(undefined);
    }
  };
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <button className="btn small primary" onClick={go} disabled={!!state}>
        Refund {sfusd(o.inputAmount)} sfUSD
      </button>
      {state && <span className="muted">{state}</span>}
      {err && <span className="error-text">{err}</span>}
    </span>
  );
}

export const FILTERS: { key: "all" | Outcome; label: string }[] = [
  { key: "all", label: "All" },
  { key: "in-progress", label: "In progress" },
  { key: "settled", label: "Repaid" },
  { key: "expired", label: "Expired" },
  { key: "refundable", label: "Refundable" },
  { key: "refunded", label: "Refunded" },
  { key: "failed", label: "Failed" },
];

export function OrdersTable({ orders, grace, me, actions = false, empty }: { orders: OrderRow[]; grace: number; me?: string; actions?: boolean; empty: React.ReactNode }) {
  const now = useNow();
  const nowS = Math.floor(now / 1000);
  const [openId, setOpenId] = useState<string>();
  if (orders.length === 0) return <div className="empty">{empty}</div>;

  const rows = orders.map((o) => ({ o, lc: lifecycle(o, nowS, grace) }));
  const timing = (o: OrderRow) => (o.repaid?.ts !== undefined && o.opened.ts !== undefined ? `${o.repaid.ts - o.opened.ts} s` : "–");
  const detail = (o: OrderRow, lc: ReturnType<typeof lifecycle>) => (
    <div className="stack" style={{ gap: 16 }}>
      <Stages stages={lc.stages} />
      <p className="muted" style={{ fontSize: 14 }}>
        Order <span className="hash">{o.orderId}</span>
        <br />
        Owner <span className="hash">{short(o.user)}</span> · recipient <span className="hash">{short(o.recipient)}</span> · deadline {clock(o.fillDeadline)}
        {lc.outcome === "expired" && ` · refundable after ${clock(lc.refundableAt)}`}
        {(lc.outcome === "expired" || lc.outcome === "refundable") &&
          o.opened.ts !== undefined &&
          o.opened.ts >= AUTO_REFUND_SINCE &&
          " · Reactive refunds it automatically on the next timer tick after that (about every 17 minutes)"}
        {lc.outcome === "refunded" && o.refunded?.note && ` · ${o.refunded.note}`}
      </p>
      <p>
        <Link href={`/app/order?id=${o.orderId}`} className="btn small">
          Full on-chain evidence
        </Link>
      </p>
      {lc.outcome === "refundable" && <RefundButton o={o} />}
    </div>
  );

  return (
    <>
      <div className="table-wrap orders-table">
        <table>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col" className="num">
                Amount
              </th>
              <th scope="col">Status</th>
              <th scope="col">Stages</th>
              <th scope="col">Opened</th>
              <th scope="col" className="num" title="By block timestamps on Base, whole seconds">
                Open → repaid
              </th>
              <th scope="col">Evidence</th>
              {actions && <th scope="col">Action</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ o, lc }) => {
              const expanded = openId === o.orderId;
              return (
                <Fragment key={o.orderId}>
                  <tr className={`row-btn ${isMine(o, me) ? "is-mine" : ""}`} onClick={() => setOpenId(expanded ? undefined : o.orderId)}>
                    <td>
                      <button className="link-btn hash" aria-expanded={expanded} onClick={(e) => (e.stopPropagation(), setOpenId(expanded ? undefined : o.orderId))}>
                        {short(o.orderId)}
                      </button>
                      {isDemo(o.user) && (
                        <span className="demo-tag" title="Opened by the SNAPFILL team's scheduled demo traffic. A real order, settled on-chain like any other.">
                          demo
                        </span>
                      )}
                    </td>
                    <td className="num">{sfusd(o.inputAmount)}</td>
                    <td>
                      <OutcomeBadge outcome={lc.outcome} />
                    </td>
                    <td>
                      <Pips stages={lc.stages} />
                    </td>
                    <td className="muted" style={{ whiteSpace: "nowrap" }}>
                      {o.opened.ts !== undefined ? ago(o.opened.ts, nowS) : "…"}
                    </td>
                    <td className="num">{timing(o)}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <Evidence o={o} />
                    </td>
                    {actions && <td onClick={(e) => e.stopPropagation()}>{lc.outcome === "refundable" ? <RefundButton o={o} /> : <span className="muted">–</span>}</td>}
                  </tr>
                  {expanded && (
                    <tr className="detail-row">
                      <td colSpan={actions ? 8 : 7}>{detail(o, lc)}</td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="order-cards">
        {rows.map(({ o, lc }) => {
          const expanded = openId === o.orderId;
          return (
            <div key={o.orderId} className="order-card" style={isMine(o, me) ? { boxShadow: "inset 2px 0 0 var(--primary)" } : undefined}>
              <div className="top">
                <span className="hash">{short(o.orderId)}</span>
                <OutcomeBadge outcome={lc.outcome} />
              </div>
              <div className="top">
                <span className="num">{sfusd(o.inputAmount)} sfUSD</span>
                <Pips stages={lc.stages} />
              </div>
              <div className="top muted" style={{ fontSize: 14 }}>
                <span>{o.opened.ts !== undefined ? ago(o.opened.ts, nowS) : "…"}</span>
                <span>Open → repaid {timing(o)}</span>
              </div>
              <Evidence o={o} />
              {lc.outcome === "refundable" && actions && <RefundButton o={o} />}
              <button className="link-btn" style={{ justifySelf: "start", fontSize: 14 }} aria-expanded={expanded} onClick={() => setOpenId(expanded ? undefined : o.orderId)}>
                {expanded ? "Hide stages" : "Show stages"}
              </button>
              {expanded && detail(o, lc)}
            </div>
          );
        })}
      </div>
    </>
  );
}

