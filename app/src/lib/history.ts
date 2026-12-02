"use client";
// Full order history since deployment, for the Solvers page. A browser cannot read days of Base blocks
// over a public RPC, so the history comes from Blockscout's public API, which indexes the same chains.
// Every event is decoded here from its raw topics and data with SNAPFILL's own ABI (Blockscout's
// decoding is not used), and every record keeps its transaction hash so it can be checked on-chain.
// The live hour from the chain reader is merged on top, so recent activity never depends on Blockscout.
import { decodeEventLog, type Address, type Hash, type Hex } from "viem";
import { destinationSettlerAbi, originSettlerAbi } from "./abi";
import type { OrderRow } from "./chainStore";
import { addr, clients } from "./config";

const API = {
  base: "https://base-sepolia.blockscout.com/api/v2",
  unichain: "https://unichain-sepolia.blockscout.com/api/v2",
};
const MAX_PAGES = 40; // 50 logs a page

export type Rec = {
  orderId: Hex;
  user?: Address;
  inputAmount?: bigint;
  outputAmount?: bigint;
  openTx?: Hash;
  openTs?: number;
  fill?: { tx: Hash; ts?: number; filler: Address; repayTo: Address; outputAmount: bigint };
  settle?: { tx?: Hash; ts?: number; solver: Address; amount: bigint; fromState?: boolean };
  refundTx?: Hash;
  refundedFromState?: boolean;
  ignoredTx?: Hash;
  rejectedTx?: Hash;
};

export type History = {
  records: Map<Hex, Rec>;
  source: "blockscout+rpc" | "rpc";
  since?: number; // oldest event covered, unix seconds
  pages: { base: number; unichain: number };
  complete: boolean; // false if a page limit was hit
  error?: string;
};

type Item = { topics: (string | null)[]; data: string; transaction_hash: Hash; block_timestamp: string };

async function allLogs(url: string): Promise<{ items: Item[]; pages: number; complete: boolean }> {
  const items: Item[] = [];
  let next: Record<string, string | number> | null = null;
  let pages = 0;
  do {
    const qs = next ? "?" + new URLSearchParams(Object.entries(next).map(([k, v]) => [k, String(v)])).toString() : "";
    const r = await fetch(url + qs, { headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`Blockscout answered HTTP ${r.status}`);
    const j = (await r.json()) as { items: Item[]; next_page_params: Record<string, string | number> | null };
    items.push(...j.items);
    next = j.next_page_params;
    pages++;
  } while (next && pages < MAX_PAGES);
  return { items, pages, complete: !next };
}

const ts = (s: string) => Math.floor(Date.parse(s) / 1000);
const get = (m: Map<Hex, Rec>, id: Hex) => {
  let r = m.get(id);
  if (!r) m.set(id, (r = { orderId: id }));
  return r;
};

export async function loadHistory(): Promise<{ records: Map<Hex, Rec>; since?: number; pages: History["pages"]; complete: boolean }> {
  const [b, u] = await Promise.all([allLogs(`${API.base}/addresses/${addr.originSettler}/logs`), allLogs(`${API.unichain}/addresses/${addr.destSettler}/logs`)]);
  const m = new Map<Hex, Rec>();
  let since: number | undefined;
  const note = (t: number) => (since = since === undefined ? t : Math.min(since, t));

  for (const it of b.items) {
    try {
      const d = decodeEventLog({ abi: originSettlerAbi, topics: it.topics.filter(Boolean) as [Hex, ...Hex[]], data: it.data as Hex });
      const a = d.args as Record<string, unknown>;
      const r = get(m, a.orderId as Hex);
      const t = ts(it.block_timestamp);
      note(t);
      if (d.eventName === "Open") {
        const o = a.order as { inputAmount: bigint; outputAmount: bigint };
        Object.assign(r, { user: a.user as Address, inputAmount: o.inputAmount, outputAmount: o.outputAmount, openTx: it.transaction_hash, openTs: t });
      } else if (d.eventName === "Settled") r.settle = { tx: it.transaction_hash, ts: t, solver: a.solver as Address, amount: a.amount as bigint };
      else if (d.eventName === "Refunded") r.refundTx = it.transaction_hash;
      else if (d.eventName === "SettleIgnored") r.ignoredTx = it.transaction_hash;
    } catch {
      /* not one of OriginSettler's events */
    }
  }
  for (const it of u.items) {
    try {
      const d = decodeEventLog({ abi: destinationSettlerAbi, topics: it.topics.filter(Boolean) as [Hex, ...Hex[]], data: it.data as Hex });
      if (d.eventName !== "Filled") continue;
      const a = d.args as Record<string, unknown>;
      const r = get(m, a.orderId as Hex);
      r.fill = {
        tx: it.transaction_hash,
        ts: ts(it.block_timestamp),
        filler: a.filler as Address,
        repayTo: a.repaymentAddress as Address,
        outputAmount: a.outputAmount as bigint,
      };
    } catch {
      /* not a Filled event */
    }
  }
  return { records: m, since, pages: { base: b.pages, unichain: u.pages }, complete: b.complete && u.complete };
}

/** Adds what the live chain reader saw in the last hour. Live data fills gaps; it never overrides. */
export function mergeLive(m: Map<Hex, Rec>, rows: OrderRow[]) {
  for (const o of rows) {
    const r = get(m, o.orderId);
    r.user ??= o.user;
    r.inputAmount ??= o.inputAmount;
    r.outputAmount ??= o.outputAmount;
    r.openTx ??= o.opened.tx;
    r.openTs ??= o.opened.ts;
    const filler = o.filler ?? o.solver;
    if (o.filled?.tx && filler) r.fill ??= { tx: o.filled.tx, ts: o.filled.ts, filler, repayTo: o.solver ?? filler, outputAmount: o.outputAmount };
    if (o.repaid?.tx) r.settle ??= { tx: o.repaid.tx, ts: o.repaid.ts, solver: o.solver ?? ("0x" as Address), amount: o.inputAmount };
    if (o.refunded?.tx) r.refundTx ??= o.refunded.tx;
    if (o.ignored?.tx) r.ignoredTx ??= o.ignored.tx;
    if (o.rejected?.tx) r.rejectedTx ??= o.rejected.tx;
  }
  return m;
}

/**
 * The explorer's index can lag behind the chain. Any fill with no repayment or refund on record is
 * checked against OriginSettler.orders() directly, so a lagging index can never make a repaid order
 * look failed. Orders confirmed this way have no repayment transaction or time on record and are
 * left out of the timing figures.
 */
export async function reconcile(m: Map<Hex, Rec>): Promise<number> {
  const open = [...m.values()].filter((r) => r.fill && !r.settle && !r.refundTx && !r.ignoredTx);
  let fixed = 0;
  // Plain reads, four at a time (no multicall contract is assumed on the chain).
  for (let i = 0; i < open.length; i += 4) {
    const batch = open.slice(i, i + 4);
    await Promise.all(
      batch.map(async (r) => {
        const x = await clients.base
          .readContract({ address: addr.originSettler, abi: originSettlerAbi, functionName: "orders", args: [r.orderId] })
          .catch(() => undefined);
        if (!x) return;
        const [st, , , inputAmount] = x;
        if (st === 2) {
          r.settle = { solver: r.fill!.repayTo, amount: r.inputAmount ?? inputAmount, fromState: true };
          fixed++;
        } else if (st === 3) {
          r.refundedFromState = true;
          fixed++;
        }
      }),
    );
  }
  return fixed;
}
