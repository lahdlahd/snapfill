"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { IconAlert, IconCheck, IconExternal, IconX } from "@/components/Icons";
import { addr, addressUrl, CHAIN_NAME, errText, sfusd, short, txUrl } from "@/lib/config";
import { collectEvidence, type Evidence, type Step } from "@/lib/evidence";

function StepRow({
  title,
  what,
  step,
  t0,
  extra,
  confirmed,
}: {
  title: string;
  what: string;
  step?: Step;
  t0?: number;
  extra?: React.ReactNode;
  confirmed?: boolean; // done per contract state, transaction not located
}) {
  const done = !!step || !!confirmed;
  const delta = step?.ts !== undefined && t0 !== undefined ? step.ts - t0 : undefined;
  return (
    <li className={`stage ${done ? "is-done" : "is-waiting"} chain-${step?.chain ?? "base"}`}>
      <span className="stage-dot" aria-hidden>
        {done && <IconCheck size={15} />}
      </span>
      <span className="stage-title">
        {title}
        <span className="stage-chain">{step ? CHAIN_NAME[step.chain] : confirmed ? "Base Sepolia" : "not on-chain"}</span>
      </span>
      <span className="stage-time figure">
        {delta !== undefined ? `${delta < 0 ? "−" : "+"}${Math.abs(delta)} s` : step ? "" : <span className="stage-state">–</span>}
      </span>
      <span className="stage-detail">
        <span>{what}</span>
        {step?.tx && (
          <a href={txUrl[step.chain](step.tx)} target="_blank" rel="noreferrer">
            {short(step.tx)} <IconExternal />
          </a>
        )}
        {step?.block !== undefined && <span className="num">block {step.block.toLocaleString("en-US")}</span>}
        {step?.ts !== undefined && <span className="num">{new Date(step.ts * 1000).toISOString().slice(11, 19)} UTC</span>}
        {extra}
      </span>
    </li>
  );
}

function View() {
  const params = useSearchParams();
  const router = useRouter();
  const id = params.get("id") ?? "";
  const [q, setQ] = useState(id);
  const [state, setState] = useState<{ loading?: boolean; ev?: Evidence; err?: string }>({});

  useEffect(() => {
    setQ(id);
    if (!id) return setState({});
    let live = true;
    setState({ loading: true });
    collectEvidence(id)
      .then((r) => live && setState("error" in r ? { err: r.error } : { ev: r }))
      .catch((e) => live && setState({ err: `Could not read the chains: ${errText(e)}. Try again in a moment.` }));
    return () => {
      live = false;
    };
  }, [id]);

  const ev = state.ev;
  const t0 = ev?.open?.ts;
  const passed = ev?.checks.filter((c) => c.ok).length ?? 0;

  return (
    <div className="stack">
      <p className="page-intro">
        Every hop of one order, read straight from Base Sepolia, Unichain Sepolia and Reactive Lasna, with each hop checked against the one
        before it. Times are block timestamps in whole seconds; Lasna and Base keep separate clocks, so a difference of a second either way is
        clock rounding.
      </p>
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          router.push(`/app/order?id=${q.trim()}`);
        }}
        style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
      >
        <label className="sr-only" htmlFor="oid">
          Order ID or opening transaction hash
        </label>
        <span className="input-wrap" style={{ flex: "1 1 360px" }}>
          <input id="oid" value={q} onChange={(e) => setQ(e.target.value.trim())} placeholder="Order ID or opening transaction hash, 0x…" spellCheck={false} />
        </span>
        <button className="btn primary" disabled={!q || state.loading}>
          {state.loading ? "Reading three chains…" : "Show evidence"}
        </button>
      </form>

      {state.err && (
        <div className="notice error" role="alert">
          <IconAlert />
          <span>{state.err}</span>
        </div>
      )}
      {!id && !state.err && (
        <p className="muted">
          Pick any order from <Link href="/app/orders">Live orders</Link> or <Link href="/app/activity">Activity</Link>, or paste its ID above.
        </p>
      )}

      {ev && (
        <>
          <section className="panel" aria-labelledby="checks-h">
            <div className="panel-head">
              <h2 id="checks-h">Checks</h2>
              <span className="muted num">
                {passed} of {ev.checks.length} passed · status on Base: {ev.status}
              </span>
            </div>
            <ul className="legend-states">
              {ev.checks.map((c) => (
                <li key={c.label} className={`stage is-${c.ok ? "done" : c.ok === false ? "failed" : "waiting"}`} style={{ display: "flex", padding: 0, opacity: 1, alignItems: "flex-start" }}>
                  <span className="stage-dot" aria-hidden>
                    {c.ok ? <IconCheck size={15} /> : c.ok === false ? <IconX size={15} /> : null}
                  </span>
                  <span>
                    <strong>{c.label}</strong>
                    <span className="sr-only">{c.ok ? ": passed" : ": failed"}</span>
                    <span className="muted" style={{ display: "block", fontSize: 14 }}>
                      {c.detail}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            {ev.notes.map((n) => (
              <p key={n} className="muted" style={{ fontSize: 14, marginTop: 12 }}>
                {n}
              </p>
            ))}
          </section>

          <div className="grid-2">
            <section className="panel" aria-labelledby="hops-h">
              <h2 id="hops-h">The trail</h2>
              <p className="sub">Each transaction that moved this order, in order.</p>
              <ol className="stages">
                <StepRow title="Order opened" what="sfUSD locked in OriginSettler" step={ev.open} t0={t0} />
                <StepRow
                  title="Reactive detected the order"
                  what="SnapfillReactive received Base's Open event and recorded it (OrderSeen)"
                  step={ev.seen}
                  t0={t0}
                />
                <StepRow
                  title="Fill detected"
                  what={ev.fill ? `Solver ${short(ev.fill.filler ?? "")} paid the recipient` : "No fill"}
                  step={ev.fill}
                  t0={t0}
                />
                <StepRow
                  title={ev.rejected ? "Reactive rejected the fill" : "Reactive validated the fill"}
                  what={ev.rejected ? "FillRejected" : "Matched the fill to the order and requested the callback (SettlementRequested)"}
                  step={ev.rejected ?? ev.request}
                  t0={t0}
                />
                {ev.refund || ev.status === "Refunded" ? (
                  <StepRow
                    title={ev.refund?.auto ? "Refunded automatically by Reactive" : "Refunded"}
                    what={
                      ev.refund?.auto
                        ? "SnapfillRefunder's callback, through RefundRelay, returned the locked sfUSD to its owner"
                        : ev.refund
                          ? "Locked sfUSD returned to the order's owner"
                          : "Refunded on-chain (OriginSettler status); the transaction was not found in the searched blocks"
                    }
                    step={ev.refund}
                    confirmed={ev.status === "Refunded"}
                    t0={t0}
                  />
                ) : (
                  <StepRow
                    title="Solver repaid by Reactive's callback"
                    what={ev.settle ? `${sfusd(ev.settle.amount ?? 0n)} sfUSD released to ${short(ev.settle.solver ?? "")}` : "Not repaid"}
                    step={ev.settle}
                    t0={t0}
                    extra={ev.settle?.to && <span>{ev.settle.to.toLowerCase() === addr.callbackProxy.toLowerCase() ? "delivered by Reactive's callback proxy" : `sent to ${short(ev.settle.to)}`}</span>}
                  />
                )}
              </ol>
            </section>

            <section className="panel" aria-labelledby="terms-h">
              <h2 id="terms-h">The order</h2>
              <p className="sub hash" style={{ overflowWrap: "anywhere" }}>
                {ev.orderId}
              </p>
              {ev.order ? (
                <div className="contracts">
                  {(
                    [
                      ["Owner", short(ev.order.user), addressUrl.base(ev.order.user)],
                      ["Locks on Base", `${sfusd(ev.order.inputAmount)} sfUSD`],
                      ["Pays on Unichain", `${sfusd(ev.order.outputAmount)} sfUSD`],
                      ["Recipient", short(ev.order.recipient), addressUrl.unichain(ev.order.recipient)],
                      ["Fill deadline", `${new Date(ev.order.fillDeadline * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC`],
                      ["Nonce", String(ev.order.nonce)],
                      ["Origin settler", short(ev.order.originSettler), addressUrl.base(ev.order.originSettler)],
                      ["Destination settler", short(ev.order.destSettler), addressUrl.unichain(ev.order.destSettler)],
                    ] as [string, string, string?][]
                  ).map(([k, v, url]) => (
                    <div key={k}>
                      <span className="muted">{k}</span>
                      {url ? (
                        <a className="hash" href={url} target="_blank" rel="noreferrer">
                          {v}
                        </a>
                      ) : (
                        <span className="num">{v}</span>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted">The Open event was not found near this order&rsquo;s opening time.</p>
              )}
              <p className="muted" style={{ fontSize: 14, marginTop: 16 }}>
                Reactive contract:{" "}
                <a href={addressUrl.lasna(addr.reactive)} target="_blank" rel="noreferrer" className="hash">
                  {short(addr.reactive)}
                </a>{" "}
                on Lasna. Its source is verified on Sourcify.
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}

export default function OrderEvidence() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <View />
    </Suspense>
  );
}
