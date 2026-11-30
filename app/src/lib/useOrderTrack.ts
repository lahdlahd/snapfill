"use client";
// Follows one order across the three chains by polling each chain's RPC for the order's events.
// Times are measured in the browser: when each event was first seen.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Hash, Hex } from "viem";
import { destinationSettlerAbi, originSettlerAbi, snapfillReactiveAbi } from "./abi";
import { addr, clients } from "./config";

export type Stage = { tx: Hash; at: number };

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

const POLL_MS = 300;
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

    (async () => {
      while (run.current === id && !t.repaid) {
        if (Date.now() - openedAt > TIMEOUT_MS) {
          t.timedOut = true;
          setTrack({ ...t });
          return;
        }
        const [f, m, r] = await Promise.all([
          t.filled
            ? undefined
            : clients.unichain
                .getLogs({ address: addr.destSettler, event: destinationSettlerAbi[0], args: { orderId }, fromBlock: from.unichain })
                .catch(() => undefined),
          t.matched || from.lasna === undefined
            ? undefined
            : clients.lasna
                .getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], args: { orderId }, fromBlock: from.lasna })
                .catch(() => {
                  t.lasnaUnreachable = true;
                  return undefined;
                }),
          clients.base
            .getLogs({ address: addr.originSettler, event: originSettlerAbi[1], args: { orderId }, fromBlock: from.base })
            .catch(() => undefined),
        ]);
        const now = Date.now();
        if (f?.[0] && !t.filled) t.filled = { tx: f[0].transactionHash, at: now };
        if (m?.[0] && !t.matched) {
          t.matched = { tx: m[0].transactionHash, at: now };
          t.lasnaUnreachable = false;
        }
        if (r?.[0] && !t.repaid) t.repaid = { tx: r[0].transactionHash, at: now };
        setTrack({ ...t });
        if (!t.repaid) await new Promise((res) => setTimeout(res, POLL_MS));
      }

      // Repaid before the Lasna RPC returned the Reactive log: fetch its hash for the record.
      // Its "seen" time is not known, so the station shows the hash without a time.
      for (let k = 0; k < 10 && run.current === id && !t.matched && from.lasna !== undefined; k++) {
        const m = await clients.lasna
          .getLogs({ address: addr.reactive, event: snapfillReactiveAbi[0], args: { orderId }, fromBlock: from.lasna })
          .catch(() => undefined);
        if (m?.[0]) {
          t.matched = { tx: m[0].transactionHash, at: Number.NaN };
          t.lasnaUnreachable = false;
          setTrack({ ...t });
          break;
        }
        await new Promise((res) => setTimeout(res, 1000));
      }
    })();
  }, []);

  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );

  return { track, start, clear: () => setTrack(undefined) };
}
