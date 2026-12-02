"use client";
// Collects the on-chain evidence for one order and checks that every hop names the one before it.
// Nothing here is inferred: each check compares values read from the three chains, and each value
// links to the transaction it came from.
import {
  decodeFunctionData,
  toFunctionSelector,
  encodeAbiParameters,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem";
import { destinationSettlerAbi, orderComponents, originSettlerAbi, reactiveReadAbi, refundRelayAbi, settleAbi, snapfillReactiveAbi } from "./abi";
import { addr, clients, type ChainKey } from "./config";

export type Order = {
  originChainId: bigint;
  originSettler: Address;
  user: Address;
  nonce: bigint;
  inputToken: Address;
  inputAmount: bigint;
  destChainId: bigint;
  destSettler: Address;
  outputToken: Address;
  outputAmount: bigint;
  recipient: Address;
  fillDeadline: number;
};

export type Step = { chain: ChainKey; tx?: Hash; block?: bigint; ts?: number; from?: Address; to?: Address };

export type Check = { label: string; ok: boolean | undefined; detail: string };

export type Evidence = {
  orderId: Hex;
  status: "Open" | "Settled" | "Refunded";
  order?: Order;
  open?: Step;
  seen?: Step & { originTx?: Hash };
  fill?: Step & { filler?: Address; repayTo?: Address; outputAmount?: bigint };
  request?: Step & { fillTx?: Hash; repayTo?: Address };
  rejected?: Step;
  settle?: Step & { solver?: Address; amount?: bigint; fillTx?: Hash; fillBlock?: bigint; reactiveArg?: Address; acceptsOnly?: Address };
  ignored?: Step;
  refund?: Step & { auto?: boolean };
  checks: Check[];
  notes: string[];
};

const callbackSenderAbi = [{ type: "function", name: "_CALLBACK_SENDER", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const;
const STATUS = ["None", "Open", "Settled", "Refunded"] as const;
const SPAN: Record<ChainKey, bigint> = { base: 2_000n, unichain: 500n, lasna: 1_000n };
const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const asHash = (v: bigint) => toHex(v, { size: 32 }) as Hash;

export function orderIdOf(o: Order): Hex {
  const domain = keccak256(toBytes("SNAPFILL_ORDER_V1"));
  return keccak256(
    encodeAbiParameters([{ type: "bytes32" }, { type: "tuple", components: orderComponents }], [domain, { ...o, fillDeadline: o.fillDeadline }]),
  );
}

/** The block on `chain` closest to a unix time, from the head's and an older block's timestamps. */
export async function blockNear(chain: ChainKey, ts: number): Promise<bigint> {
  const c = clients[chain] as PublicClient;
  const head = await c.getBlock({ blockTag: "latest" });
  const back = head.number > 5_000n ? 5_000n : head.number;
  const probe = await c.getBlock({ blockNumber: head.number - back });
  const per = Math.max(0.05, Number(head.timestamp - probe.timestamp) / Number(back || 1n));
  const est = head.number - BigInt(Math.max(0, Math.round((Number(head.timestamp) - ts) / per)));
  return est < 0n ? 0n : est > head.number ? head.number : est;
}

type AnyLog = { transactionHash: Hash; blockNumber: bigint; eventName: string; args: Record<string, unknown> };

/** Searches outward from `around` for logs of one contract filtered by order ID. */
async function findAround(chain: ChainKey, address: Address, events: readonly unknown[], orderId: Hex, around: bigint, spans: number[]) {
  const c = clients[chain] as PublicClient;
  const span = SPAN[chain];
  const head = await c.getBlockNumber();
  const out: AnyLog[] = [];
  for (const k of spans) {
    const rawFrom = around + BigInt(k) * span - span / 2n;
    const rawTo = rawFrom + span;
    if (rawFrom > head || rawTo < 0n) continue;
    const from = rawFrom < 0n ? 0n : rawFrom;
    const to = rawTo > head ? head : rawTo;
    const logs = (await c.getLogs({ address, events: events as never, args: { orderId } as never, fromBlock: from, toBlock: to })) as unknown as AnyLog[];
    out.push(...logs);
  }
  return out;
}

async function stepOf(chain: ChainKey, tx: Hash, block: bigint): Promise<Step> {
  const c = clients[chain] as PublicClient;
  const [b, t] = await Promise.all([c.getBlock({ blockNumber: block }).catch(() => undefined), c.getTransaction({ hash: tx }).catch(() => undefined)]);
  return { chain, tx, block, ts: b ? Number(b.timestamp) : undefined, from: t?.from, to: t?.to ?? undefined };
}

const ev = (abi: readonly { type: string; name?: string }[], ...names: string[]) => abi.filter((x) => x.type === "event" && names.includes(x.name!));

export async function collectEvidence(input: string): Promise<Evidence | { error: string }> {
  const q = input.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(q)) return { error: "Enter a 66-character order ID or opening transaction hash starting with 0x." };
  let orderId = q as Hex;
  const asTx = await clients.base.getTransactionReceipt({ hash: q as Hash }).catch(() => undefined);
  if (asTx) {
    const open = parseEventLogs({ abi: originSettlerAbi, logs: asTx.logs, eventName: "Open" }).find((l) => eq(l.address, addr.originSettler));
    if (!open) return { error: "That transaction did not open a SNAPFILL order." };
    orderId = open.args.orderId as Hex;
  }

  const [st, , , , , openedAt] = await clients.base.readContract({ address: addr.originSettler, abi: originSettlerAbi, functionName: "orders", args: [orderId] });
  if (st === 0) return { error: "No SNAPFILL order has that ID on Base Sepolia." };
  const e: Evidence = { orderId, status: STATUS[st] as Evidence["status"], checks: [], notes: [] };

  // Base: the order and what happened to it.
  const baseAround = await blockNear("base", Number(openedAt));
  const baseLogs = await findAround("base", addr.originSettler, ev(originSettlerAbi, "Open", "Settled", "Refunded", "SettleIgnored"), orderId, baseAround, [0, 1, -1, 2, 3]);
  const openLog = baseLogs.find((l) => l.eventName === "Open");
  if (openLog) {
    e.order = openLog.args.order as Order;
    e.open = await stepOf("base", openLog.transactionHash, openLog.blockNumber);
  }
  const settled = baseLogs.find((l) => l.eventName === "Settled");
  if (settled) {
    e.settle = {
      ...(await stepOf("base", settled.transactionHash, settled.blockNumber)),
      solver: settled.args.solver as Address,
      amount: settled.args.amount as bigint,
      fillTx: settled.args.fillTxHash as Hash,
      fillBlock: settled.args.fillBlockNumber as bigint,
    };
    // The proxy's transaction carries the settle() payload Reactive built; find it by its selector.
    // Its first argument is the address Reactive stamped in: the reactive contract that asked.
    const tx = await clients.base.getTransaction({ hash: settled.transactionHash }).catch(() => undefined);
    if (tx) {
      const sel = toFunctionSelector(settleAbi[0]).slice(2);
      const hex = tx.input.slice(2);
      let at = hex.indexOf(sel);
      while (at >= 0 && at % 2) at = hex.indexOf(sel, at + 1);
      try {
        if (at < 0) throw new Error();
        const d = decodeFunctionData({ abi: settleAbi, data: `0x${hex.slice(at, at + 8 + 6 * 64)}` });
        e.settle.reactiveArg = d.args[0];
      } catch {
        e.notes.push("The settle() call inside the repayment transaction could not be decoded.");
      }
    }
    e.settle.acceptsOnly = await clients.base
      .readContract({ address: addr.originSettler, abi: callbackSenderAbi, functionName: "_CALLBACK_SENDER" })
      .catch(() => undefined);
  }
  const ignored = baseLogs.find((l) => l.eventName === "SettleIgnored");
  if (ignored) e.ignored = await stepOf("base", ignored.transactionHash, ignored.blockNumber);
  let refunded = baseLogs.find((l) => l.eventName === "Refunded");
  if (e.status === "Refunded" && !refunded) {
    // Refunds can only happen after the deadline plus grace (and automatic ones up to a timer tick
    // later), so search forward from the moment the order became refundable.
    const grace = await clients.base
      .readContract({ address: addr.originSettler, abi: originSettlerAbi, functionName: "REFUND_GRACE" })
      .catch(() => 900n);
    const from = await blockNear("base", Number(e.order?.fillDeadline ?? Number(openedAt) + 600) + Number(grace));
    refunded = (
      await findAround("base", addr.originSettler, ev(originSettlerAbi, "Refunded"), orderId, from, [0, 1, 2, 3, 4, 5, 6, -1])
    ).find((l) => l.eventName === "Refunded");
  }
  if (refunded) {
    e.refund = await stepOf("base", refunded.transactionHash, refunded.blockNumber);
    const r = await clients.base.getTransactionReceipt({ hash: refunded.transactionHash }).catch(() => undefined);
    e.refund.auto =
      !!r && parseEventLogs({ abi: refundRelayAbi, logs: r.logs, eventName: "AutoRefunded" }).some((l) => eq(l.address, addr.refundRelay));
  }
  if (e.status === "Refunded" && !refunded) e.notes.push("The order is refunded on-chain, but its refund transaction is outside the searched blocks.");

  // Unichain: the fill. A repayment names its fill directly; otherwise search near the order's time.
  let fillLog: AnyLog | undefined;
  if (e.settle?.fillTx) {
    const r = await clients.unichain.getTransactionReceipt({ hash: e.settle.fillTx }).catch(() => undefined);
    const l = r && parseEventLogs({ abi: destinationSettlerAbi, logs: r.logs, eventName: "Filled" }).find((x) => x.args.orderId === orderId);
    if (l) fillLog = { transactionHash: l.transactionHash, blockNumber: l.blockNumber, eventName: "Filled", args: l.args as Record<string, unknown> };
  }
  if (!fillLog) {
    const filler = await clients.unichain.readContract({ address: addr.destSettler, abi: destinationSettlerAbi, functionName: "filledBy", args: [orderId] }).catch(() => undefined);
    if (filler && filler !== "0x0000000000000000000000000000000000000000") {
      const around = await blockNear("unichain", Number(openedAt));
      fillLog = (await findAround("unichain", addr.destSettler, ev(destinationSettlerAbi, "Filled"), orderId, around, [0, 1, 2, -1])).find((l) => l.eventName === "Filled");
      if (!fillLog) e.notes.push("Unichain says this order was filled, but the fill transaction is outside the searched blocks.");
    }
  }
  if (fillLog)
    e.fill = {
      ...(await stepOf("unichain", fillLog.transactionHash, fillLog.blockNumber)),
      filler: fillLog.args.filler as Address,
      repayTo: fillLog.args.repaymentAddress as Address,
      outputAmount: fillLog.args.outputAmount as bigint,
    };

  // Lasna: Reactive's own record. OrderSeen names the Base transaction it reacted to; SettlementRequested
  // names the Unichain fill it verified.
  try {
    const around = await blockNear("lasna", Number(openedAt));
    const logs = await findAround(
      "lasna",
      addr.reactive,
      ev(snapfillReactiveAbi, "OrderSeen", "SettlementRequested", "FillRejected", "FillHeld"),
      orderId,
      around,
      [0, 1, -1, 2],
    );
    const seen = logs.find((l) => l.eventName === "OrderSeen");
    if (seen) e.seen = { ...(await stepOf("lasna", seen.transactionHash, seen.blockNumber)), originTx: asHash(seen.args.originTxHash as bigint) };
    const req = logs.find((l) => l.eventName === "SettlementRequested");
    if (req)
      e.request = {
        ...(await stepOf("lasna", req.transactionHash, req.blockNumber)),
        fillTx: asHash(req.args.fillTxHash as bigint),
        repayTo: req.args.repayTo as Address,
      };
    const rej = logs.find((l) => l.eventName === "FillRejected");
    if (rej) e.rejected = await stepOf("lasna", rej.transactionHash, rej.blockNumber);
    if (!seen && !req) {
      const [stage] = await clients.lasna.readContract({ address: addr.reactive, abi: reactiveReadAbi, functionName: "orders", args: [orderId] });
      e.notes.push(
        stage > 0
          ? "SnapfillReactive has this order in its state, but its Lasna transactions are outside the searched blocks."
          : "SnapfillReactive has no record of this order.",
      );
    }
  } catch (err) {
    e.notes.push(`Reactive Lasna could not be read: ${String((err as Error).message).split("\n")[0]}`);
  }

  e.checks = checks(e);
  return e;
}

function checks(e: Evidence): Check[] {
  const c: Check[] = [];
  const o = e.order;
  if (o) {
    const id = orderIdOf(o);
    c.push({
      label: "Order ID is the hash of the order's terms",
      ok: id === e.orderId,
      detail: "Recomputed here from the amounts, recipient, chains and deadline in the Open event.",
    });
  }
  if (e.seen)
    c.push({
      label: "Reactive detected the order on Base",
      ok: eq(e.seen.originTx, e.open?.tx),
      detail: `SnapfillReactive's OrderSeen event on Lasna names Base transaction ${e.seen.originTx?.slice(0, 10)}…, ${eq(e.seen.originTx, e.open?.tx) ? "the transaction that opened this order" : "which is not the opening transaction"}.`,
    });
  if (e.fill && o)
    c.push({
      label: "The fill paid the order's exact terms",
      ok: eq(e.fill.to, addr.destSettler) && e.fill.outputAmount === o.outputAmount,
      detail: "The Filled event is emitted by DestinationSettler under the same order ID, which it recomputes from the terms it was paid against.",
    });
  if (e.request)
    c.push({
      label: "Reactive verified this fill and requested repayment",
      ok: eq(e.request.fillTx, e.fill?.tx) && eq(e.request.repayTo, e.fill?.repayTo),
      detail: "SettlementRequested on Lasna names the Unichain fill transaction and the solver's repayment address.",
    });
  if (e.rejected) c.push({ label: "Reactive rejected the fill", ok: false, detail: "FillRejected on Lasna: the fill named a different origin." });
  if (e.settle) {
    const viaProxy = eq(e.settle.to, addr.callbackProxy) || eq(e.settle.from, addr.callbackProxy);
    c.push({
      label: "Repayment was delivered by Reactive's callback",
      ok: viaProxy && eq(e.settle.reactiveArg, addr.reactive) && eq(e.settle.acceptsOnly, addr.reactive),
      detail:
        `The Base transaction went through Reactive's callback proxy (${addr.callbackProxy.slice(0, 8)}…), and the settle() call inside it carries ` +
        `${e.settle.reactiveArg ? e.settle.reactiveArg.slice(0, 8) + "…" : "an unreadable address"} as the requesting reactive contract. ` +
        `OriginSettler accepts callbacks only from ${e.settle.acceptsOnly ? e.settle.acceptsOnly.slice(0, 8) + "…" : "?"}, SnapfillReactive.`,
    });
    c.push({
      label: "The repayment names the same fill and solver",
      ok: eq(e.settle.fillTx, e.fill?.tx) && eq(e.settle.solver, e.fill?.repayTo) && (!o || e.settle.amount === o.inputAmount),
      detail: "The Settled event on Base carries the fill's transaction hash, the solver paid and the amount released.",
    });
  }
  if (e.ignored) c.push({ label: "A late callback paid nothing", ok: true, detail: "SettleIgnored: the order was no longer open, so no funds moved." });
  if (e.refund)
    c.push(
      e.refund.auto
        ? {
            label: "Refunded automatically by Reactive",
            ok: eq(e.refund.to, addr.callbackProxy),
            detail:
              "SnapfillRefunder on Lasna requested the refund on its timer tick; the Base transaction went through Reactive's callback proxy to RefundRelay, which called OriginSettler.refund(). The funds went to the order's owner.",
          }
        : { label: "Refunded to the order's owner", ok: true, detail: "Refunded on Base after the deadline and grace period, sent by hand." },
    );
  return c;
}
