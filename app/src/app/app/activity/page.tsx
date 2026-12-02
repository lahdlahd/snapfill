"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useConnection } from "wagmi";
import { IconInfo } from "@/components/Icons";
import { isMine, OrdersTable } from "@/components/OrdersTable";
import { hasOrder, useChainData } from "@/lib/chainStore";
import { errText } from "@/lib/config";
import { lookupOrder, rememberedOrders } from "@/lib/lookup";

export default function Activity() {
  const d = useChainData();
  const { address } = useConnection();
  const [remembered, setRemembered] = useState<string[]>([]);
  const [looked, setLooked] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [state, setState] = useState<{ busy?: boolean; msg?: string; err?: string }>({});
  const fetched = useRef(false);

  // Orders opened from this browser earlier may be older than the hour the app reads; fetch their
  // current state from the contract, one at a time.
  useEffect(() => {
    const ids = rememberedOrders();
    setRemembered(ids);
    if (fetched.current || !d.loaded.base) return;
    fetched.current = true;
    (async () => {
      for (const id of ids) if (!hasOrder(id as `0x${string}`)) await lookupOrder(id).catch(() => undefined);
    })();
  }, [d.loaded.base]);

  const lookup = async () => {
    setState({ busy: true });
    try {
      const r = await lookupOrder(q);
      if ("error" in r) setState({ err: r.error });
      else {
        setLooked((l) => [r.orderId, ...l.filter((x) => x !== r.orderId)]);
        setState({ msg: `Found it. Its status on Base Sepolia is ${r.status}.` });
      }
    } catch (e) {
      setState({ err: `Could not look it up: ${errText(e)}.` });
    }
  };

  const ids = new Set([...remembered, ...looked].map((x) => x.toLowerCase()));
  const mine = d.orders.filter((o) => isMine(o, address) || ids.has(o.orderId.toLowerCase()));

  return (
    <div className="stack">
      <p className="page-intro">
        Your orders: those you own or receive, plus any opened from this browser. An order that no solver filled becomes
        refundable {Math.round(d.refundGrace / 60)} minutes after its deadline. Reactive then refunds it automatically within about 17
        minutes (orders opened from 2 Dec), and anyone can also refund it by hand here; the funds always go back to the order&rsquo;s
        owner.
      </p>
      <section className="panel">
        <div className="panel-head">
          <h2>Your orders</h2>
          <Link href="/app/create" className="btn small">
            Create order
          </Link>
        </div>
        {!address && remembered.length === 0 ? (
          <div className="notice">
            <IconInfo />
            <span>Connect a wallet to see your orders, or look one up by its ID below.</span>
          </div>
        ) : !d.loaded.base ? (
          <p className="muted">Reading Base Sepolia…</p>
        ) : (
          <OrdersTable orders={mine} grace={d.refundGrace} me={address} actions empty="No orders from this wallet or browser yet." />
        )}
      </section>

      <section className="panel">
        <h2>Look up an order</h2>
        <p className="sub">Paste an order ID or the hash of the transaction that opened it. Works for orders of any age.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            lookup();
          }}
          style={{ display: "flex", flexWrap: "wrap", gap: 10 }}
        >
          <span className="input-wrap" style={{ flex: "1 1 320px" }}>
            <label className="sr-only" htmlFor="lookup">
              Order ID or transaction hash
            </label>
            <input id="lookup" value={q} onChange={(e) => setQ(e.target.value.trim())} placeholder="0x…" spellCheck={false} />
          </span>
          <button className="btn primary" disabled={!q || state.busy}>
            {state.busy ? "Looking up…" : "Look up"}
          </button>
        </form>
        <p className="form-status" aria-live="polite">
          {state.msg}
          {state.err && <span className="error-text">{state.err}</span>}
        </p>
      </section>
    </div>
  );
}
