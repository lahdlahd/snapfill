import type { Hash, PublicClient, TransactionReceipt } from "viem";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const stamp = () => new Date().toISOString().slice(11, 23);

export function log(tag: string, msg: string) {
  console.log(`${stamp()}  ${tag.padEnd(7)} ${msg}`);
}

export const short = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;

const RETRYABLE = [/nonce too low/i, /replacement transaction underpriced/i, /already known/i, /nonce has already been used/i];

/** Retries a transaction send when a load-balanced RPC reports a stale nonce. */
export async function sendWithRetry(send: () => Promise<Hash>, onRetry?: () => void | Promise<void>): Promise<Hash> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (e) {
      const text = String((e as Error)?.message ?? e);
      if (attempt >= 6 || !RETRYABLE.some((r) => r.test(text))) throw e;
      await onRetry?.();
      await sleep(400 * attempt);
    }
  }
}

export async function waitReceipt(client: PublicClient, hash: Hash): Promise<TransactionReceipt> {
  const r = await client.waitForTransactionReceipt({ hash, pollingInterval: 100, timeout: 120_000 });
  if (r.status !== "success") throw new Error(`Transaction ${hash} reverted`);
  return r;
}

export function stats(values: number[]) {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return null;
  const rank = (p: number) => v[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))]!;
  return {
    n,
    min: v[0]!,
    median: n % 2 ? v[(n - 1) / 2]! : Math.round((v[n / 2 - 1]! + v[n / 2]!) / 2),
    p90: rank(0.9),
    max: v[n - 1]!,
    mean: Math.round(v.reduce((a, b) => a + b, 0) / n),
  };
}

/** Block timestamp in seconds, retrying while a load-balanced RPC catches up. Undefined if unavailable. */
export async function blockTimestamp(client: PublicClient, blockNumber?: bigint): Promise<number | undefined> {
  if (blockNumber === undefined) return undefined;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      return Number((await client.getBlock({ blockNumber })).timestamp);
    } catch {
      await sleep(300 * attempt);
    }
  }
  return undefined;
}
