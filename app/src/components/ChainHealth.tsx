"use client";
import { useChainData } from "@/lib/chainStore";
import { CHAIN_NAME, RPC, type ChainKey } from "@/lib/config";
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

export function SolverStatus() {
  const d = useChainData();
  const now = useNow(5000);
  if (!d.loaded.unichain) return <span className="muted">Checking for recent fills…</span>;
  if (d.health.unichain.state !== "ok" && d.lastFillTs === undefined)
    return <span className="muted">Can&rsquo;t tell whether a solver is active until Unichain Sepolia answers.</span>;
  if (d.lastFillTs === undefined) return <span>No fills in the last hour. The demo solver looks offline, so new orders may wait until their deadline.</span>;
  const age = Math.max(0, Math.round(now / 1000 - d.lastFillTs));
  const text = age < 90 ? `${age} s ago` : age < 3600 ? `${Math.round(age / 60)} min ago` : "over an hour ago";
  return (
    <span>
      Last fill by a solver: <strong>{text}</strong>.{age > 900 && " The demo solver may be offline."}
    </span>
  );
}
