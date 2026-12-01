"use client";
// Follows one order closely across the three chains, to time each stage from this browser.
// Timing uses cheap contract reads, one per chain, instead of log searches:
//  - Base:     OriginSettler.orders(id).status          (Open -> Settled / Refunded)
//  - Unichain: DestinationSettler.filledBy(id) at "pending", which includes Unichain's Flashblocks
//              preconfirmations, about 200 ms after the fill is included
//  - Lasna:    SnapfillReactive.orders(id).stage        (Opened -> Settling = settlement requested)
// Log searches run only to link each stage's transaction once the stage is known.
// If no solver fills the order within 3 minutes the reads slow down to one every 5 s until the order
// can be refunded; the shared chain reader keeps showing its state after that.
import { useCallback, useEffect, useRef, useState } from "react";
import { toHex, type Hash, type Hex } from "viem";
import { destinationSettlerAbi, originSettlerAbi, reactiveReadAbi, snapfillReactiveAbi } from "./abi";
import { setSlow } from "./chainStore";
import { addr, clients, errText, type ChainKey } from "./config";
import type { OrderFacts } from "./lifecycle";

export type Track = {
  facts: OrderFacts;
  openedAt: number; // ms, when the order's receipt came back on Base
  errors: Partial<Record<ChainKey, string>>;
  quiet: boolean; // no fill within QUIET_AFTER_MS
  finished: boolean;
};

export type StartBlocks = { base: bigint; unichain: bigint; lasna?: bigint };

const FAST_MS = 300;
const QUIET_MS = 5_000;
const QUIET_AFTER_MS = 180_000;
const ZERO = "0x0000000000000000000000000000000000000000";

/** Block numbers to start searching from, a little behind the head in case an RPC node lags. */
export async function startBlocks(): Promise<StartBlocks> {
  const back = (n: bigint, by: bigint) => (n > by ? n - by : 0n);
  const [b, u, l] = await Promise.all([
    clients.base.getBlockNumber(),
    clients.unichain.getBlockNumber(),
    clients.lasna.getBlockNumber().catch(() => undefined),
  ]);
  return { base: back(b, 20n), unichain: back(u, 5n), lasna: l === undefined ? undefined : back(l, 5n) };
}

const ev = (abi: readonly { type: string; name?: string }[], name: string) => abi.find((x) => x.type === "event" && x.name === name)!;
const asHash = (v: bigint | Hex) => (typeof v === "bigint" ? toHex(v, { size: 32 }) : v) as Hash;

export function useOrderTrack() {
  const [track, setTrack] = useState<Track | undefined>();
  const run = useRef(0);

  const start = useCallback((orderId: Hex, openTx: Hash, openedAt: number, fillDeadline: number, from: StartBlocks, refundGraceS: number) => {
    const id = ++run.current;
    const t: Track = { facts: { orderId, fillDeadline, opened: { tx: openTx, at: openedAt } }, openedAt, errors: {}, quiet: false, finished: false };
    const f = t.facts;
    const publish = () => {
      if (run.current === id) setTrack({ ...t, facts: { ...f }, errors: { ...t.errors } });
    };
    publish();
    setSlow(true);

    const stopAt = (fillDeadline + refundGraceS + 120) * 1000;
    const live = () => run.current === id && !t.finished;
    const settledOrRefunded = () => !!f.repaid || !!f.refunded;
    let resolvedAt: number | undefined;
    const finish = () => {
      if (t.finished) return;
      t.finished = true;
      setSlow(false);
      publish();
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const loop = async (chain: ChainKey, done: () => boolean, step: () => Promise<boolean | void>, fastMs = FAST_MS) => {
      let failures = 0;
      while (live() && !done()) {
        const now = Date.now();
        if (!t.quiet && !f.filled && !settledOrRefunded() && now - openedAt > QUIET_AFTER_MS) {
          t.quiet = true;
          publish();
        }
        if (now > stopAt) return finish();
        try {
          const changed = await step();
          failures = 0;
          if (t.errors[chain]) {
            delete t.errors[chain];
            publish();
          }
          if (changed) publish();
          else await sleep(t.quiet ? QUIET_MS : fastMs);
        } catch (e) {
          failures++;
          t.errors[chain] = errText(e);
          publish();
          await sleep(Math.min(QUIET_MS, fastMs * 2 ** failures));
        }
      }
    };

    // Base: order status, then the Settled or Refunded event for its transaction.
    loop(
      "base",
      () => settledOrRefunded() && !!(f.repaid?.tx || f.refunded?.tx),
      async () => {
        if (!settledOrRefunded()) {
          const [status] = await clients.base.readContract({ address: addr.originSettler, abi: originSettlerAbi, functionName: "orders", args: [orderId] });
          if (status === 2) f.repaid = { at: Date.now() };
          else if (status === 3) f.refunded = { at: Date.now() };
          else return false;
          return true;
        }
        const name = f.repaid ? "Settled" : "Refunded";
        const logs = await clients.base.getLogs({ address: addr.originSettler, event: ev(originSettlerAbi, name) as never, args: { orderId } as never, fromBlock: from.base });
        const l = logs[0] as unknown as { transactionHash: Hash; args: { fillTxHash?: Hash; fillBlockNumber?: bigint } } | undefined;
        if (!l) return false;
        if (f.repaid) {
          f.repaid = { ...f.repaid, tx: l.transactionHash };
          if (l.args.fillTxHash) f.filled = f.filled ? { ...f.filled, tx: f.filled.tx ?? l.args.fillTxHash } : { tx: l.args.fillTxHash, note: "confirmed by the repayment" };
        } else f.refunded = { ...f.refunded, tx: l.transactionHash };
        return true;
      },
    );

    // Unichain: when the fill happened (preconfirmation), then its transaction.
    loop(
      "unichain",
      () => (!!f.filled && f.filled.at !== undefined) || settledOrRefunded(),
      async () => {
        const filler = await clients.unichain.readContract({ address: addr.destSettler, abi: destinationSettlerAbi, functionName: "filledBy", args: [orderId], blockTag: "pending" });
        if (filler === ZERO) return false;
        f.filled = { ...f.filled, at: Date.now() };
        return true;
      },
    );
    loop(
      "unichain",
      () => !!f.filled?.tx || !!f.refunded || (!!f.repaid && Date.now() - (resolvedAt ??= Date.now()) > 15_000),
      async () => {
        if (!f.filled) return false; // wait until the fill is known
        const logs = await clients.unichain.getLogs({ address: addr.destSettler, event: ev(destinationSettlerAbi, "Filled") as never, args: { orderId } as never, fromBlock: from.unichain });
        const l = logs[0] as { transactionHash: Hash } | undefined;
        if (!l) return false;
        f.filled = { ...f.filled, tx: l.transactionHash };
        return true;
      },
      1_500,
    );

    // Lasna: Reactive's own record of the order, then the transactions that changed it.
    if (from.lasna !== undefined) {
      const lasnaFrom = from.lasna;
      let lasnaGiveUp: number | undefined;
      loop(
        "lasna",
        () => (!!f.requested?.tx && !!f.seen?.tx) || !!f.refunded || (!!f.repaid && Date.now() > (lasnaGiveUp ??= Date.now() + 20_000)),
        async () => {
          let changed = false;
          if (!f.requested) {
            const [stage] = await clients.lasna.readContract({ address: addr.reactive, abi: reactiveReadAbi, functionName: "orders", args: [orderId] });
            if (stage >= 1 && !f.seen) {
              f.seen = { at: Date.now() };
              changed = true;
            }
            if (stage === 2 && !f.held) {
              f.held = { at: Date.now() };
              changed = true;
            }
            if (stage === 3) {
              f.requested = { at: f.repaid ? undefined : Date.now(), note: f.repaid ? "seen after the repayment" : undefined };
              changed = true;
            }
          }
          if ((f.seen && !f.seen.tx) || (f.requested && !f.requested.tx)) {
            const logs = await clients.lasna.getLogs({
              address: addr.reactive,
              events: [ev(snapfillReactiveAbi, "OrderSeen"), ev(snapfillReactiveAbi, "SettlementRequested")] as never,
              args: { orderId } as never,
              fromBlock: lasnaFrom,
            });
            for (const l of logs as unknown as { eventName: string; transactionHash: Hash; args: { fillTxHash?: bigint } }[]) {
              if (l.eventName === "OrderSeen" && f.seen && !f.seen.tx) {
                f.seen = { ...f.seen, tx: l.transactionHash };
                changed = true;
              }
              if (l.eventName === "SettlementRequested" && f.requested && !f.requested.tx) {
                f.requested = { ...f.requested, tx: l.transactionHash };
                if (l.args.fillTxHash !== undefined && !f.filled?.tx) f.filled = { ...f.filled, tx: asHash(l.args.fillTxHash) };
                changed = true;
              }
            }
          }
          return changed;
        },
        500,
      );
    }

    // Finish once every stage that can be resolved is, so the shared reader takes over.
    (async () => {
      while (live()) {
        const lasnaDone = from.lasna === undefined || (!!f.requested?.tx && !!f.seen?.tx) || (!!f.repaid && Date.now() - (f.repaid.at ?? 0) > 20_000);
        if ((f.repaid?.tx && f.filled?.tx && lasnaDone) || f.refunded?.tx) return finish();
        await sleep(500);
      }
    })();
  }, []);

  useEffect(
    () => () => {
      run.current++;
      setSlow(false);
    },
    [],
  );

  return { track, start, clear: () => setTrack(undefined) };
}
