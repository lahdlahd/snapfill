"use client";
// One shared reader for the three chains. Each chain is polled on its own loop:
//  - the first read covers the last hour, in block ranges small enough for public RPCs;
//  - after that only the blocks since the previous read are fetched;
//  - on errors the loop backs off (up to 30 s) instead of hammering a rate-limited RPC,
//    and the chain's health records what went wrong, so the app can say which chain is failing.
import { useSyncExternalStore } from "react";
import type { Address, Hash, Hex, Log } from "viem";
import { destinationSettlerAbi, originSettlerAbi, refundRelayAbi, snapfillReactiveAbi } from "./abi";
import { addr, clients, errText, type ChainKey } from "./config";
import type { OrderFacts } from "./lifecycle";

export const WINDOW_S = 3600; // how far back the first read goes
const BASE_MS = 4_000; // normal refresh
const SLOW_MS = 10_000; // refresh while an order is being tracked closely
const MAX_BACKOFF_MS = 30_000;
const OVERLAP = 3n; // re-read a few blocks in case the RPC node lagged

export type Health = {
  state: "connecting" | "ok" | "retrying";
  head?: bigint;
  lastOkAt?: number;
  error?: string;
  failures: number;
  nextTryAt?: number;
  latencyMs?: number;
};

export type OrderRow = OrderFacts & {
  user: Address;
  recipient: Address;
  inputAmount: bigint;
  outputAmount: bigint;
  openBlock: bigint;
  solver?: Address;
  filler?: Address;
  fillBlockNumber?: bigint;
};

type Raw = {
  open: Map<Hex, { user: Address; recipient: Address; inputAmount: bigint; outputAmount: bigint; fillDeadline: number; tx: Hash; block: bigint }>;
  settled: Map<Hex, { tx: Hash; block: bigint; solver: Address; fillTx: Hash; fillBlock: bigint }>;
  refunded: Map<Hex, { tx: Hash; block: bigint }>;
  autoRefunded: Set<Hex>; // refunded by RefundRelay on Reactive's callback
  ignored: Map<Hex, { tx: Hash }>;
  filled: Map<Hex, { tx: Hash; block: bigint; filler: Address }>;
  seen: Map<Hex, { tx: Hash }>;
  held: Map<Hex, { tx: Hash }>;
  rejected: Map<Hex, { tx: Hash }>;
  requested: Map<Hex, { tx: Hash }>;
};

export type Snapshot = {
  orders: OrderRow[]; // newest first
  health: Record<ChainKey, Health>;
  loaded: Record<ChainKey, boolean>;
  lastFillTs?: number; // unix seconds of the most recent fill by any solver
  refundGrace: number;
  version: number;
};

const raw: Raw = {
  open: new Map(),
  settled: new Map(),
  refunded: new Map(),
  autoRefunded: new Set(),
  ignored: new Map(),
  filled: new Map(),
  seen: new Map(),
  held: new Map(),
  rejected: new Map(),
  requested: new Map(),
};
const ts = new Map<string, number>(); // `${chain}:${block}` -> unix seconds
const health: Record<ChainKey, Health> = {
  base: { state: "connecting", failures: 0 },
  unichain: { state: "connecting", failures: 0 },
  lasna: { state: "connecting", failures: 0 },
};
const loaded: Record<ChainKey, boolean> = { base: false, unichain: false, lasna: false };
let refundGrace = 900;
let lastFillTs: number | undefined;
let slow = false;
let started = false;
let snap: Snapshot | undefined;
let version = 0;
const subs = new Set<() => void>();

function emit() {
  version++;
  snap = undefined;
  subs.forEach((f) => f());
}

function build(): Snapshot {
  const at = (c: ChainKey, b?: bigint) => (b === undefined ? undefined : ts.get(`${c}:${b}`));
  const orders: OrderRow[] = [...raw.open.entries()]
    .sort((a, b) => Number(b[1].block - a[1].block))
    .map(([id, o]) => {
      const s = raw.settled.get(id);
      const f = raw.filled.get(id);
      const r = raw.refunded.get(id);
      const fillTx = f?.tx ?? s?.fillTx;
      return {
        orderId: id,
        user: o.user,
        recipient: o.recipient,
        inputAmount: o.inputAmount,
        outputAmount: o.outputAmount,
        fillDeadline: o.fillDeadline,
        openBlock: o.block,
        opened: { tx: o.tx, ts: at("base", o.block) },
        seen: raw.seen.get(id),
        filled: fillTx ? { tx: fillTx, ts: at("unichain", f?.block ?? s?.fillBlock) } : undefined,
        held: raw.held.get(id),
        rejected: raw.rejected.get(id),
        requested: raw.requested.get(id),
        repaid: s ? { tx: s.tx, ts: at("base", s.block) } : undefined,
        ignored: raw.ignored.get(id),
        refunded: r
          ? {
              tx: r.tx || undefined,
              ts: r.block >= 0n ? at("base", r.block) : undefined,
              note: raw.autoRefunded.has(id) ? "refunded automatically by Reactive" : r.tx ? undefined : "refund transaction not located",
            }
          : undefined,
        solver: s?.solver ?? f?.filler,
        filler: f?.filler,
        fillBlockNumber: f?.block ?? s?.fillBlock,
      };
    });
  return {
    orders,
    health: { base: { ...health.base }, unichain: { ...health.unichain }, lasna: { ...health.lasna } },
    loaded: { ...loaded },
    lastFillTs,
    refundGrace,
    version,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isRangeError = (e: unknown) =>
  /block range|range (is )?too|too large|exceed|more than \d+ (results|logs)|max(imum)? (block|range)/i.test(String((e as Error)?.message ?? e));

type Chain = {
  key: ChainKey;
  fetch: (from: bigint, to: bigint) => Promise<void>;
  chunk: bigint;
};

const ev = <N extends string>(abi: readonly { type: string; name?: string }[], name: N) => abi.find((x) => x.type === "event" && x.name === name)!;

const chains: Chain[] = [
  {
    key: "base",
    chunk: 2_000n,
    fetch: async (fromBlock, toBlock) => {
      const logs = await clients.base.getLogs({
        address: [addr.originSettler, addr.refundRelay],
        events: [
          ev(originSettlerAbi, "Open"),
          ev(originSettlerAbi, "Settled"),
          ev(originSettlerAbi, "Refunded"),
          ev(originSettlerAbi, "SettleIgnored"),
          ev(refundRelayAbi, "AutoRefunded"),
        ] as never,
        fromBlock,
        toBlock,
      });
      for (const l of logs as (Log & { eventName: string; args: Record<string, unknown> })[]) {
        const id = l.args.orderId as Hex;
        if (l.eventName === "Open") {
          const o = l.args.order as { recipient: Address; inputAmount: bigint; outputAmount: bigint; fillDeadline: number };
          raw.open.set(id, {
            user: l.args.user as Address,
            recipient: o.recipient,
            inputAmount: o.inputAmount,
            outputAmount: o.outputAmount,
            fillDeadline: Number(o.fillDeadline),
            tx: l.transactionHash!,
            block: l.blockNumber!,
          });
        } else if (l.eventName === "Settled")
          raw.settled.set(id, {
            tx: l.transactionHash!,
            block: l.blockNumber!,
            solver: l.args.solver as Address,
            fillTx: l.args.fillTxHash as Hash,
            fillBlock: l.args.fillBlockNumber as bigint,
          });
        else if (l.eventName === "Refunded") raw.refunded.set(id, { tx: l.transactionHash!, block: l.blockNumber! });
        else if (l.eventName === "AutoRefunded" && l.address.toLowerCase() === addr.refundRelay.toLowerCase()) raw.autoRefunded.add(id);
        else if (l.eventName === "SettleIgnored") raw.ignored.set(id, { tx: l.transactionHash! });
      }
    },
  },
  {
    key: "unichain",
    chunk: 500n,
    fetch: async (fromBlock, toBlock) => {
      const logs = await clients.unichain.getLogs({ address: addr.destSettler, event: ev(destinationSettlerAbi, "Filled") as never, fromBlock, toBlock });
      for (const l of logs as (Log & { args: Record<string, unknown> })[]) {
        raw.filled.set(l.args.orderId as Hex, { tx: l.transactionHash!, block: l.blockNumber!, filler: l.args.filler as Address });
      }
    },
  },
  {
    key: "lasna",
    chunk: 1_000n,
    fetch: async (fromBlock, toBlock) => {
      const logs = await clients.lasna.getLogs({
        address: addr.reactive,
        events: [
          ev(snapfillReactiveAbi, "OrderSeen"),
          ev(snapfillReactiveAbi, "FillHeld"),
          ev(snapfillReactiveAbi, "FillRejected"),
          ev(snapfillReactiveAbi, "SettlementRequested"),
        ] as never,
        fromBlock,
        toBlock,
      });
      for (const l of logs as (Log & { eventName: string; args: Record<string, unknown> })[]) {
        const id = l.args.orderId as Hex;
        const v = { tx: l.transactionHash! };
        if (l.eventName === "OrderSeen") raw.seen.set(id, v);
        else if (l.eventName === "FillHeld") raw.held.set(id, v);
        else if (l.eventName === "FillRejected") raw.rejected.set(id, v);
        else if (l.eventName === "SettlementRequested") raw.requested.set(id, v);
      }
    },
  },
];

async function blockTs(c: ChainKey, n: bigint): Promise<number> {
  const k = `${c}:${n}`;
  const hit = ts.get(k);
  if (hit !== undefined) return hit;
  const t = Number((await clients[c].getBlock({ blockNumber: n })).timestamp);
  ts.set(k, t);
  return t;
}

/** Timestamps for the newest orders only, a few per refresh, so the RPC is not flooded. */
async function fillTimestamps() {
  const want: [ChainKey, bigint][] = [];
  const rows = [...raw.open.entries()].sort((a, b) => Number(b[1].block - a[1].block)).slice(0, 25);
  for (const [id, o] of rows) {
    want.push(["base", o.block]);
    const s = raw.settled.get(id);
    if (s) want.push(["base", s.block]);
    const r = raw.refunded.get(id);
    if (r && r.block >= 0n) want.push(["base", r.block]);
    const f = raw.filled.get(id);
    if (f) want.push(["unichain", f.block]);
  }
  const missing = want.filter(([c, b]) => !ts.has(`${c}:${b}`)).slice(0, 10);
  for (const [c, b] of missing) await blockTs(c, b).catch(() => undefined);

  const latest = [...raw.filled.values()].reduce<bigint | undefined>((a, f) => (a === undefined || f.block > a ? f.block : a), undefined);
  if (latest !== undefined) {
    const t = await blockTs("unichain", latest).catch(() => undefined);
    if (t !== undefined) lastFillTs = Math.max(lastFillTs ?? 0, t);
  }
}

async function runChain(c: Chain) {
  const h = health[c.key];
  const client = clients[c.key];
  let cursor: bigint | undefined;
  let chunk = c.chunk;

  const readRange = async (from: bigint, to: bigint) => {
    let start = from;
    while (start <= to) {
      const end = start + chunk - 1n < to ? start + chunk - 1n : to;
      try {
        await c.fetch(start, end);
      } catch (e) {
        // Public RPCs word range limits differently, and some only say "RPC Request failed", so any
        // failure on a wide range first retries with a narrower one.
        if ((isRangeError(e) || end > start) && chunk > 100n) {
          chunk = chunk / 2n;
          continue;
        }
        throw e;
      }
      start = end + 1n;
    }
  };

  for (;;) {
    const t0 = performance.now();
    try {
      if (cursor === undefined) {
        // First read: work out how many blocks make an hour on this chain from two block timestamps.
        const head = await client.getBlock({ blockTag: "latest" });
        const probeBack = head.number > 1000n ? 1000n : head.number;
        const probe = probeBack > 0n ? await client.getBlock({ blockNumber: head.number - probeBack }) : head;
        const perBlock = probeBack > 0n ? Math.max(0.05, Number(head.timestamp - probe.timestamp) / Number(probeBack)) : 1;
        const back = BigInt(Math.ceil(WINDOW_S / perBlock));
        await readRange(head.number > back ? head.number - back : 0n, head.number);
        cursor = head.number;
        h.head = head.number;
        if (c.key === "base") {
          refundGrace = Number(
            await clients.base.readContract({ address: addr.originSettler, abi: originSettlerAbi, functionName: "REFUND_GRACE" }).catch(() => BigInt(refundGrace)),
          );
        }
      } else {
        const head = await client.getBlockNumber();
        if (head > cursor) {
          await readRange(cursor > OVERLAP ? cursor - OVERLAP + 1n : 0n, head);
          cursor = head;
        }
        h.head = head;
      }
      if (c.key !== "lasna") await fillTimestamps().catch(() => undefined);
      h.state = "ok";
      h.failures = 0;
      h.error = undefined;
      h.nextTryAt = undefined;
      h.lastOkAt = Date.now();
      h.latencyMs = Math.round(performance.now() - t0);
      loaded[c.key] = true;
      emit();
      await sleep(slow ? SLOW_MS : BASE_MS);
    } catch (e) {
      h.failures++;
      h.state = "retrying";
      h.error = errText(e);
      const wait = Math.min(MAX_BACKOFF_MS, BASE_MS * 2 ** (h.failures - 1));
      h.nextTryAt = Date.now() + wait;
      if (h.failures >= 2) loaded[c.key] = true; // stop showing "loading" and show the problem instead
      emit();
      await sleep(wait);
    }
  }
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  chains.forEach((c) => void runChain(c));
}

/** Slow the shared refresh while an order is tracked closely, so the tracker has the RPCs to itself. */
export function setSlow(v: boolean) {
  slow = v;
}

type V<M> = M extends Map<Hex, infer T> ? T : never;
/** Merges what a lookup found about an order outside the polled window. Polled data wins. */
export function mergeOrder(
  id: Hex,
  p: { open?: V<Raw["open"]>; settled?: V<Raw["settled"]>; refunded?: V<Raw["refunded"]>; refundedNoTx?: boolean },
  times?: { open?: number; settled?: number },
) {
  if (p.open && !raw.open.has(id)) raw.open.set(id, p.open);
  if (p.settled && !raw.settled.has(id)) raw.settled.set(id, p.settled);
  if (p.refunded && !raw.refunded.has(id)) raw.refunded.set(id, p.refunded);
  if (p.refundedNoTx && !raw.refunded.has(id)) raw.refunded.set(id, { tx: undefined as unknown as Hash, block: -1n });
  if (times?.open !== undefined && p.open) ts.set(`base:${p.open.block}`, times.open);
  if (times?.settled !== undefined && p.settled) ts.set(`base:${p.settled.block}`, times.settled);
  emit();
}

export const hasOrder = (id: Hex) => raw.open.has(id);

const subscribe = (f: () => void) => {
  subs.add(f);
  start();
  return () => subs.delete(f);
};
const get = () => (snap ??= build());
const EMPTY: Snapshot = {
  orders: [],
  health: { base: { state: "connecting", failures: 0 }, unichain: { state: "connecting", failures: 0 }, lasna: { state: "connecting", failures: 0 } },
  loaded: { base: false, unichain: false, lasna: false },
  refundGrace: 900,
  version: 0,
};

export function useChainData(): Snapshot {
  return useSyncExternalStore(subscribe, get, () => EMPTY);
}
