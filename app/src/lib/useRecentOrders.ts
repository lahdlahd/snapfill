"use client";
// Recent orders, read straight from the three chains: every Open on Base Sepolia in the last few
// minutes, joined by order ID with its Filled (Unichain), SettlementRequested (Lasna) and Settled (Base).
import { useEffect, useRef, useState } from "react";
import type { Address, Hash, Hex, PublicClient } from "viem";
import { destinationSettlerAbi, originSettlerAbi, snapfillReactiveAbi } from "./abi";
import { addr, clients } from "./config";

export type RecentOrder = {
  orderId: Hex;
  user: Address;
  inputAmount: bigint;
  outputAmount: bigint;
  openTx: Hash;
  openTs?: number; // block timestamp, seconds
  fillTx?: Hash;
  matchTx?: Hash;
  settleTx?: Hash;
  settleTs?: number;
};

export type Feed = {
  orders: RecentOrder[];
  lastFillAgeS?: number; // seconds since the most recent fill by any solver
  lasnaReachable: boolean;
  loaded: boolean;
  ok?: boolean; // the last read of the chains succeeded
  error?: string;
};

// Lookback windows: about 10 minutes on Base (200 ms blocks) and Unichain (1 s blocks).
const BASE_LOOKBACK = 3_000n;
const UNI_LOOKBACK = 600n;
const LASNA_LOOKBACK = 3_000n;
const SHOW = 8;

const tsCache = new Map<string, number>();
async function blockTs(c: PublicClient, chain: string, n: bigint): Promise<number | undefined> {
  const k = `${chain}:${n}`;
  if (tsCache.has(k)) return tsCache.get(k);
  try {
    const t = Number((await c.getBlock({ blockNumber: n })).timestamp);
    tsCache.set(k, t);
    return t;
  } catch {
    return undefined;
  }
}

const back = (n: bigint, by: bigint) => (n > by ? n - by : 0n);

export function useRecentOrders(paused: boolean, refreshMs = 4_000): Feed {
  const [feed, setFeed] = useState<Feed>({ orders: [], lasnaReachable: true, loaded: false });
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [bHead, uHead, lHead] = await Promise.all([
        clients.base.getBlockNumber(),
        clients.unichain.getBlockNumber(),
        clients.lasna.getBlockNumber().catch(() => undefined),
      ]);
      const [opens, settles, fills, matches] = await Promise.all([
        clients.base.getLogs({ address: addr.originSettler, event: originSettlerAbi[0], fromBlock: back(bHead, BASE_LOOKBACK), toBlock: bHead }),
        clients.base.getLogs({ address: addr.originSettler, event: originSettlerAbi[1], fromBlock: back(bHead, BASE_LOOKBACK), toBlock: bHead }),
        clients.unichain.getLogs({ address: addr.destSettler, event: destinationSettlerAbi[0], fromBlock: back(uHead, UNI_LOOKBACK), toBlock: uHead }),
        lHead === undefined
          ? Promise.resolve(undefined)
          : clients.lasna
              .getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], fromBlock: back(lHead, LASNA_LOOKBACK), toBlock: lHead })
              .catch(() => undefined),
      ]);

      const fillBy = new Map(fills.map((l) => [l.args.orderId as Hex, l]));
      const matchBy = new Map((matches ?? []).map((l) => [l.args.orderId as Hex, l]));
      const settleBy = new Map(settles.map((l) => [l.args.orderId as Hex, l]));

      const latest = [...opens].sort((a, b) => Number(b.blockNumber - a.blockNumber)).slice(0, SHOW);
      const orders: RecentOrder[] = await Promise.all(
        latest.map(async (o) => {
          const id = o.args.orderId as Hex;
          const order = o.args.order!;
          const s = settleBy.get(id);
          return {
            orderId: id,
            user: o.args.user as Address,
            inputAmount: order.inputAmount,
            outputAmount: order.outputAmount,
            openTx: o.transactionHash,
            openTs: await blockTs(clients.base, "base", o.blockNumber),
            fillTx: fillBy.get(id)?.transactionHash,
            matchTx: matchBy.get(id)?.transactionHash,
            settleTx: s?.transactionHash,
            settleTs: s ? await blockTs(clients.base, "base", s.blockNumber) : undefined,
          };
        }),
      );

      let lastFillAgeS: number | undefined;
      const lastFill = fills.reduce<(typeof fills)[number] | undefined>((a, l) => (!a || l.blockNumber > a.blockNumber ? l : a), undefined);
      if (lastFill) {
        const t = await blockTs(clients.unichain, "unichain", lastFill.blockNumber);
        if (t !== undefined) lastFillAgeS = Math.max(0, Math.round(Date.now() / 1000 - t));
      }

      if (alive) setFeed({ orders, lastFillAgeS, lasnaReachable: matches !== undefined, loaded: true, ok: true });
    };

    const tick = async () => {
      while (alive) {
        if (!pausedRef.current) {
          try {
            await load();
          } catch (e) {
            if (alive)
              setFeed((f) => ({
                ...f,
                loaded: true,
                ok: false,
                error: String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? e)
                  .split("\n")[0]
                  .replace(/\.$/, ""),
              }));
          }
        }
        await new Promise((r) => setTimeout(r, refreshMs));
      }
    };
    tick();
    return () => {
      alive = false;
    };
  }, [refreshMs]);

  return feed;
}
