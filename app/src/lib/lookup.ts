"use client";
// Finds an order that is older than the polled hour, from its order ID or the transaction that opened
// it. The order's state comes from OriginSettler.orders(), which is authoritative; the events are then
// searched for near the block the order was opened in, to link the transactions.
import { parseEventLogs, type Address, type Hash, type Hex } from "viem";
import { originSettlerAbi } from "./abi";
import { mergeOrder } from "./chainStore";
import { addr, clients } from "./config";

export const STATUS = ["None", "Open", "Settled", "Refunded"] as const;

const SPAN = 2_000n;

async function blockNear(targetTs: number): Promise<bigint> {
  const head = await clients.base.getBlock({ blockTag: "latest" });
  const back = head.number > 2_000n ? 2_000n : head.number;
  const probe = await clients.base.getBlock({ blockNumber: head.number - back });
  const perBlock = Math.max(0.05, Number(head.timestamp - probe.timestamp) / Number(back || 1n));
  const est = head.number - BigInt(Math.max(0, Math.round((Number(head.timestamp) - targetTs) / perBlock)));
  return est < 0n ? 0n : est;
}

async function findLogs<N extends "Open" | "Settled" | "Refunded">(name: N, orderId: Hex, around: bigint, spans: number) {
  const event = originSettlerAbi.find((x) => x.type === "event" && x.name === name)!;
  // Search outward from the estimate: the estimate's span first, then the spans after and before it.
  const order = [0, 1, -1, 2, -2, 3].slice(0, spans);
  const head = await clients.base.getBlockNumber();
  for (const k of order) {
    const from = around + BigInt(k) * SPAN - SPAN / 2n;
    if (from + SPAN < 0n || from > head) continue;
    const logs = await clients.base.getLogs({
      address: addr.originSettler,
      event: event as never,
      args: { orderId } as never,
      fromBlock: from < 0n ? 0n : from,
      toBlock: from + SPAN > head ? head : from + SPAN,
    });
    if (logs.length) return logs[0] as unknown as { transactionHash: Hash; blockNumber: bigint; args: Record<string, unknown> };
  }
  return undefined;
}

export type LookupResult = { orderId: Hex; status: (typeof STATUS)[number] } | { error: string };

export async function lookupOrder(input: string): Promise<LookupResult> {
  const q = input.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(q)) return { error: "Paste a 66-character order ID or transaction hash starting with 0x." };

  let orderId = q as Hex;
  // A transaction hash? Then take the order ID from its Open event.
  const receipt = await clients.base.getTransactionReceipt({ hash: q as Hash }).catch(() => undefined);
  if (receipt) {
    const open = parseEventLogs({ abi: originSettlerAbi, logs: receipt.logs, eventName: "Open" }).find(
      (l) => l.address.toLowerCase() === addr.originSettler.toLowerCase(),
    );
    if (!open) return { error: "That transaction did not open a SNAPFILL order." };
    orderId = open.args.orderId as Hex;
  }

  const [status, user, , inputAmount, fillDeadline, openedAt] = await clients.base.readContract({
    address: addr.originSettler,
    abi: originSettlerAbi,
    functionName: "orders",
    args: [orderId],
  });
  if (status === 0) return { error: "No SNAPFILL order has that ID on Base Sepolia." };

  const near = await blockNear(Number(openedAt));
  const openLog = await findLogs("Open", orderId, near, 5);
  const o = openLog?.args.order as { recipient: Address; outputAmount: bigint } | undefined;
  const open = {
    user: user as Address,
    recipient: o?.recipient ?? (user as Address),
    inputAmount,
    outputAmount: o?.outputAmount ?? 0n,
    fillDeadline: Number(fillDeadline),
    tx: openLog?.transactionHash ?? ("" as Hash),
    block: openLog?.blockNumber ?? near,
  };

  let settled;
  if (status === 2) {
    const s = await findLogs("Settled", orderId, open.block + SPAN / 2n, 2);
    if (s)
      settled = {
        tx: s.transactionHash,
        block: s.blockNumber,
        solver: s.args.solver as Address,
        fillTx: s.args.fillTxHash as Hash,
        fillBlock: s.args.fillBlockNumber as bigint,
      };
  }
  let refunded;
  let refundedNoTx = false;
  if (status === 3) {
    // Refunds can only happen after the deadline plus grace, so search from there.
    const grace = Number(await clients.base.readContract({ address: addr.originSettler, abi: originSettlerAbi, functionName: "REFUND_GRACE" }));
    const r = await findLogs("Refunded", orderId, await blockNear(Number(fillDeadline) + grace), 4);
    if (r) refunded = { tx: r.transactionHash, block: r.blockNumber };
    else refundedNoTx = true;
  }

  mergeOrder(orderId, { open, settled, refunded, refundedNoTx }, { open: Number(openedAt) });
  return { orderId, status: STATUS[status] };
}

/** Orders opened from this browser, so they can be found again after they leave the polled hour. */
const KEY = "snapfill.myOrders.v1";
export function rememberOrder(orderId: Hex) {
  try {
    const list: string[] = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!list.includes(orderId)) localStorage.setItem(KEY, JSON.stringify([orderId, ...list].slice(0, 50)));
  } catch {
    /* storage unavailable: nothing to remember */
  }
}
export function rememberedOrders(): Hex[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}
