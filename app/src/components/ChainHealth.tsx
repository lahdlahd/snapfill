"use client";
import { useEffect, useState } from "react";
import { formatEther } from "viem";
import { payableAbi } from "@/lib/abi";
import { useChainData } from "@/lib/chainStore";
import { addr, CHAIN_NAME, clients, RPC, type ChainKey } from "@/lib/config";
import { useNow } from "./Lifecycle";

const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

/** What this browser can read from each chain right now, and what went wrong if it can't. */
export function ChainHealth() {
  const d = useChainData();
  const now = useNow();
  return (
    <div className="health">
      {(Object.keys(d.health) as ChainKey[]).map((k) => {
        const h = d.health[k];
        const retryIn = h.nextTryAt ? Math.max(0, Math.ceil((h.nextTryAt - now) / 1000)) : undefined;
        return (
          <div className="health-row" key={k}>
            <span className={`dot ${h.state}`} aria-hidden />
            <span style={{ minWidth: 0 }}>
              <span className="name">{CHAIN_NAME[k]}</span>
              <span className="meta" style={{ display: "block" }}>
                {h.state === "retrying"
                  ? `${h.error}. ${retryIn ? `Retrying in ${retryIn} s` : "Retrying now"}${RPC[k].length > 1 ? `, with ${host(RPC[k][1])} as backup` : ""}.`
                  : h.head !== undefined
                    ? `Block ${h.head.toLocaleString("en-US")} via ${host(RPC[k][0])}`
                    : `Connecting to ${host(RPC[k][0])}…`}
              </span>
            </span>
            <span className="state">
              {h.state === "ok" ? (
                <span className="num" style={{ color: "var(--text-2)" }}>
                  {h.latencyMs} ms
                </span>
              ) : h.state === "retrying" ? (
                <span style={{ color: "#fca5a5" }}>Not answering</span>
              ) : (
                <span style={{ color: "#fcd34d" }}>Connecting</span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Whether a solver is filling, judged only from orders that could have been filled: an order open for
 * more than 2 minutes with no fill is evidence of an idle solver; no orders at all is not.
 */
export function solverVerdict(d: ReturnType<typeof useChainData>, nowS: number) {
  const waiting = d.orders.filter((o) => !o.filled && !o.refunded && o.opened.ts !== undefined && nowS - o.opened.ts > 120 && nowS < o.fillDeadline);
  const lastFillAge = d.lastFillTs !== undefined ? Math.max(0, nowS - d.lastFillTs) : undefined;
  return { waiting: waiting.length, lastFillAge, idle: waiting.length > 0 };
}

export function SolverStatus() {
  const d = useChainData();
  const now = useNow(5000);
  if (!d.loaded.unichain || !d.loaded.base) return <span className="muted">Checking for recent fills…</span>;
  if (d.health.unichain.state !== "ok" && d.lastFillTs === undefined)
    return <span className="muted">Can&rsquo;t tell whether a solver is active until Unichain Sepolia answers.</span>;
  const v = solverVerdict(d, Math.floor(now / 1000));
  const age = v.lastFillAge;
  const text = age === undefined ? undefined : age < 90 ? `${age} s ago` : age < 3600 ? `${Math.round(age / 60)} min ago` : "over an hour ago";
  if (v.idle)
    return (
      <span>
        <strong>
          {v.waiting} open order{v.waiting > 1 ? "s have" : " has"} waited over 2 minutes for a fill.
        </strong>{" "}
        The demo solver may be offline; unfilled orders are refunded after their deadline.
      </span>
    );
  if (text === undefined) return <span>No orders in the last hour, so no fills yet. Open one to see a solver pick it up.</span>;
  return (
    <span>
      Last fill by a solver: <strong>{text}</strong>.
    </span>
  );
}

const PER_ORDER_LREACT = 0.032; // measured on Lasna, 30 Nov 2026
const SYSTEM = "0x8888888888888888888888888888888888888888" as const;
const reservesAbi = [
  { type: "function", name: "reserves", stateMutability: "view", inputs: [{ name: "contract_", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

type Funds = { rc?: bigint; rcDebt?: bigint; os?: bigint; osDebt?: bigint };

/**
 * Reactive and the callback proxy only act for contracts with no unpaid fees, so the funding of both
 * contracts decides whether settlement can happen at all. Read every 30 s.
 */
export function SettlementFunds() {
  const [f, setF] = useState<Funds>({});
  useEffect(() => {
    let live = true;
    const read = async () => {
      // Funds are the contract's own balance plus what was prepaid for it with depositTo (reserves),
      // which Reactive charges first.
      const reserves = (c: "lasna" | "base", payer: `0x${string}`, who: `0x${string}`) =>
        clients[c].readContract({ address: payer, abi: reservesAbi, functionName: "reserves", args: [who] }).catch(() => 0n);
      const [rcOwn, rcRes, rcDebt, osOwn, osRes, osDebt] = await Promise.all([
        clients.lasna.getBalance({ address: addr.reactive }).catch(() => undefined),
        reserves("lasna", SYSTEM, addr.reactive),
        clients.lasna
          .readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [addr.reactive] })
          .catch(() => undefined),
        clients.base.getBalance({ address: addr.originSettler }).catch(() => undefined),
        reserves("base", addr.callbackProxy, addr.originSettler),
        clients.base.readContract({ address: addr.callbackProxy, abi: payableAbi, functionName: "debt", args: [addr.originSettler] }).catch(() => undefined),
      ]);
      const rc = rcOwn === undefined ? undefined : rcOwn + rcRes;
      const os = osOwn === undefined ? undefined : osOwn + osRes;
      if (live) setF({ rc, rcDebt, os, osDebt });
    };
    read();
    const t = setInterval(read, 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  const lreact = f.rc !== undefined ? Number(formatEther(f.rc)) : undefined;
  const orders = lreact !== undefined ? Math.floor(lreact / PER_ORDER_LREACT) : undefined;
  const blocked = (f.rcDebt ?? 0n) > 0n || (f.osDebt ?? 0n) > 0n;
  return (
    <div className="health" style={{ marginTop: 12 }}>
      <div className="health-row">
        <span className={`dot ${blocked ? "retrying" : lreact === undefined ? "connecting" : orders! < 10 ? "connecting" : "ok"}`} aria-hidden />
        <span style={{ minWidth: 0 }}>
          <span className="name">Settlement funding</span>
          <span className="meta" style={{ display: "block" }}>
            {lreact === undefined
              ? "Reading balances…"
              : blocked
                ? "A contract has unpaid fees, so Reactive will not settle until it is topped up."
                : `SnapfillReactive ${lreact.toFixed(2)} lREACT on Lasna (about ${orders} orders). OriginSettler ${f.os !== undefined ? Number(formatEther(f.os)).toFixed(4) : "…"} ETH for callbacks on Base`}
          </span>
        </span>
        <span className="state">
          {blocked ? <span style={{ color: "#fca5a5" }}>Blocked</span> : orders !== undefined && orders < 10 ? <span style={{ color: "#fcd34d" }}>Low</span> : null}
        </span>
      </div>
    </div>
  );
}
