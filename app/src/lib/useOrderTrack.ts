"use client";
// Follows one order across the three chains by polling each chain's RPC for the order's events.
// Times are measured in the browser: when each event was first seen.
import { useCallback, useEffect, useRef, useState } from "react";
import { toHex, type Hash, type Hex } from "viem";
import { destinationSettlerAbi, originSettlerAbi, snapfillReactiveAbi } from "./abi";
import { addr, clients } from "./config";

/** `at` is NaN when the event's own moment was not seen; `note` then says how it was learned. */
export type Stage = { tx: Hash; at: number; note?: string };

export type Track = {
  orderId: Hex;
  openTx: Hash;
  openedAt: number; // ms, when the order's receipt came back on Base
  filled?: Stage;
  matched?: Stage;
  repaid?: Stage;
  lasnaUnreachable?: boolean;
  timedOut?: boolean;
};

export type StartBlocks = { base: bigint; unichain: bigint; lasna?: bigint };

const POLL_MS = 250;
const TIMEOUT_MS = 180_000;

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

export function useOrderTrack() {
  const [track, setTrack] = useState<Track | undefined>();
  const run = useRef(0);

  const start = useCallback((orderId: Hex, openTx: Hash, openedAt: number, from: StartBlocks) => {
    const id = ++run.current;
    const t: Track = { orderId, openTx, openedAt, lasnaUnreachable: from.lasna === undefined };
    setTrack({ ...t });

    // Each chain is polled on its own loop, so a slow RPC on one chain (often Lasna) cannot delay
    // noticing an event on another. Loops stop once their event is found, the order is repaid, or the
    // tracker times out.
    const live = () => run.current === id && !t.timedOut;
    const publish = () => {
      if (run.current === id) setTrack({ ...t });
    };
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

    const loop = async (done: () => boolean, check: () => Promise<boolean>) => {
      while (live() && !done()) {
        if (Date.now() - openedAt > TIMEOUT_MS) {
          t.timedOut = true;
          publish();
          return;
        }
        if (await check().catch(() => false)) publish();
        else await sleep(POLL_MS);
      }
    };

    let fillGiveUp: number | undefined;
    let fillSeenOnUnichain = false;
    loop(
      () => fillSeenOnUnichain || (!!t.repaid && Date.now() > (fillGiveUp ??= Date.now() + 10_000)),
      async () => {
        const f = await clients.unichain.getLogs({ address: addr.destSettler, event: destinationSettlerAbi[0], args: { orderId }, fromBlock: from.unichain });
        if (!f[0]) return false;
        fillSeenOnUnichain = true;
        // Seen on Unichain itself. If the fill was already known from Reactive's record, keep that
        // (its moment on Unichain was not observed in time) and only fill in the hash if missing.
        if (!t.filled) t.filled = { tx: f[0].transactionHash, at: t.matched || t.repaid ? Number.NaN : Date.now(), note: "seen late on Unichain" };
        return true;
      },
    );
    // The fill's transaction hash travels with Reactive's request (Lasna) and the repayment (Base). If
    // Unichain's RPC answers slowly, take the hash from there instead of showing the fill as waiting.
    const fillFromRecord = (fillTx: bigint | Hex, where: string) => {
      if (!t.filled) t.filled = { tx: (typeof fillTx === "bigint" ? toHex(fillTx, { size: 32 }) : fillTx) as Hash, at: Number.NaN, note: `confirmed by ${where}` };
    };

    loop(
      () => !!t.repaid,
      async () => {
        const r = await clients.base.getLogs({ address: addr.originSettler, event: originSettlerAbi[1], args: { orderId }, fromBlock: from.base });
        if (!r[0]) return false;
        t.repaid = { tx: r[0].transactionHash, at: Date.now() };
        if (r[0].args.fillTxHash) fillFromRecord(r[0].args.fillTxHash, "the repayment on Base");
        return true;
      },
    );

    if (from.lasna !== undefined) {
      const lasnaFrom = from.lasna;
      let repaidAt: number | undefined;
      loop(
        // Keep looking for the Reactive transaction for up to 10 s after repayment, for the record.
        () => !!t.matched || (!!t.repaid && Date.now() - (repaidAt ??= Date.now()) > 10_000),
        async () => {
          const m = await clients.lasna
            .getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], args: { orderId }, fromBlock: lasnaFrom })
            .catch((e) => {
              t.lasnaUnreachable = true;
              throw e;
            });
          if (!m[0]) return false;
          // Seen only after the repayment on Base: its own timing is unknown, so no time is shown.
          t.matched = { tx: m[0].transactionHash, at: t.repaid ? Number.NaN : Date.now(), note: "seen after repayment" };
          if (m[0].args.fillTxHash !== undefined) fillFromRecord(m[0].args.fillTxHash, "Reactive");
          t.lasnaUnreachable = false;
          return true;
        },
      );
    }
  }, []);

  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );

  return { track, start, clear: () => setTrack(undefined) };
}
