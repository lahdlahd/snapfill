// SNAPFILL solver: watches for new orders on Base Sepolia and fills them on Unichain Sepolia.
// Repayment is not this bot's job: the SnapfillReactive contract on Reactive Lasna sees the fill and
// pays the solver back on Base Sepolia through a Reactive callback.
//
//   npm run solver
import { maxUint256, nonceManager, parseEventLogs, type Address, type Hash, type Hex, type Log } from "viem";
import { destinationSettlerAbi, erc20Abi, originSettlerAbi } from "./abi.js";
import { addr, base, explorers, num, pub, solverAccount, solverRepayTo, unichain, wallet } from "./config.js";
import { FeeCache, LocalNonce } from "./fees.js";
import { log, sendWithRetry, short, sleep, waitReceipt } from "./util.js";
import { runDemoOrders } from "./demo.js";

/** Gas limit for fill(): it uses about 110k; a fixed limit skips eth_estimateGas on every fill. */
const FILL_GAS = BigInt(num("SOLVER_FILL_GAS", 250_000));
/** Blocks re-scanned on every poll, so an order is not missed when a lagging RPC node answers. */
const OVERLAP_BLOCKS = BigInt(num("SOLVER_OVERLAP_BLOCKS", 10));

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

export type FillRecord = {
  orderId: Hex;
  openTx: Hash;
  openSeenAt: number; // ms, when the bot first saw the Open log
  fillSentAt: number; // ms, just before the fill was submitted
  fillConfirmedAt: number; // ms, when the fill receipt came back
  fillTx: Hash;
  fillBlock: bigint;
};

export type SolverOptions = {
  pollMs?: number;
  minFeeBps?: number; // minimum (input - output) / input, in basis points
  minSecondsLeft?: number; // skip orders this close to their deadline
  fromBlock?: bigint;
  onFill?: (r: FillRecord) => void;
  onSkip?: (orderId: Hex, reason: string) => void;
  onReady?: () => void; // called once inventory is set up and the bot is watching
  signal?: AbortSignal;
};

/** Why an order should not be filled, or null if it should. */
export function rejectReason(o: Order, minFeeBps: number, minSecondsLeft: number, nowS: number): string | null {
  if (o.originChainId !== BigInt(base.id) || o.originSettler.toLowerCase() !== addr.originSettler.toLowerCase())
    return "unknown origin";
  if (o.destChainId !== BigInt(unichain.id) || o.destSettler.toLowerCase() !== addr.destSettler.toLowerCase())
    return "not for our destination settler";
  if (o.outputToken.toLowerCase() !== addr.uniToken.toLowerCase()) return "unsupported output token";
  if (o.inputToken.toLowerCase() !== addr.baseToken.toLowerCase()) return "unsupported input token";
  if (o.outputAmount > o.inputAmount) return "pays out more than it locks";
  if ((o.inputAmount - o.outputAmount) * 10_000n < o.inputAmount * BigInt(minFeeBps)) return "fee below minimum";
  if (o.fillDeadline - nowS < minSecondsLeft) return "too close to deadline";
  return null;
}

async function ensureInventory(minAmount: bigint) {
  const me = solverAccount.address;
  const bal = await pub.unichain.readContract({ address: addr.uniToken, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  if (bal < minAmount) {
    const hash = await sendWithRetry(() =>
      wallet.solverUnichain.writeContract({ address: addr.uniToken, abi: erc20Abi, functionName: "mint", args: [me, 10_000_000_000n] }),
    );
    await waitReceipt(pub.unichain, hash);
    log("setup", "minted 10,000 test sfUSD for solver inventory on Unichain Sepolia");
  }
  const allowance = await pub.unichain.readContract({
    address: addr.uniToken,
    abi: erc20Abi,
    functionName: "allowance",
    args: [me, addr.destSettler],
  });
  if (allowance < minAmount) {
    const hash = await sendWithRetry(() =>
      wallet.solverUnichain.writeContract({
        address: addr.uniToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [addr.destSettler, maxUint256],
      }),
    );
    await waitReceipt(pub.unichain, hash);
    log("setup", "approved DestinationSettler to spend solver sfUSD");
  }
}

const MAX_WINDOW = 1_500n;
const HEARTBEAT_MS = num("SOLVER_HEARTBEAT_MS", 600_000); // a status line every 10 minutes; 0 turns it off

/** One status line: is the bot alive, and can it keep filling? */
async function heartbeat(head: bigint, seen: number) {
  const me = solverAccount.address;
  const [eth, inv] = await Promise.all([
    pub.unichain.getBalance({ address: me }),
    pub.unichain.readContract({ address: addr.uniToken, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
  ]);
  log(
    "alive",
    `Base block ${head}, ${seen} orders seen since start, Unichain gas ${(Number(eth) / 1e18).toFixed(4)} ETH, inventory ${(Number(inv) / 1e6).toFixed(2)} sfUSD`,
  );
}

export async function runSolver(opts: SolverOptions = {}) {
  const pollMs = opts.pollMs ?? num("SOLVER_POLL_MS", 150);
  const minFeeBps = opts.minFeeBps ?? num("SOLVER_MIN_FEE_BPS", 0);
  const minSecondsLeft = opts.minSecondsLeft ?? num("SOLVER_MIN_SECONDS_LEFT", 15);

  await ensureInventory(1_000_000_000n);
  const fees = new FeeCache(pub.unichain, "Unichain");
  await fees.start();
  const nonce = new LocalNonce(pub.unichain, solverAccount.address);
  await nonce.sync();

  // Every poll asks for logs from `from` to the latest block, and the block number, in parallel: one
  // round trip. `from` trails the head by OVERLAP_BLOCKS, so a node that is a few blocks behind on the
  // log query cannot make the solver skip an order. Orders are de-duplicated by ID.
  let from = opts.fromBlock ?? (await pub.base.getBlockNumber());
  let lastHead: bigint | undefined;
  const handled = new Set<Hex>();
  log("solver", `watching OriginSettler ${addr.originSettler} on Base Sepolia from block ${from}`);
  log("solver", `filling on Unichain Sepolia as ${solverAccount.address}, repaid to ${solverRepayTo}`);
  opts.onReady?.();

  // Fills are sent one at a time so the Unichain nonce sequence stays simple.
  let queue: Promise<void> = Promise.resolve();

  let failures = 0;
  let lastBeat = 0;
  while (!opts.signal?.aborted) {
    try {
      // After an outage, never ask for more than MAX_WINDOW blocks at once (public RPCs cap the range,
      // and orders that old are near their deadline anyway).
      if (lastHead !== undefined && lastHead - from > MAX_WINDOW) {
        log("solver", `behind by ${lastHead - from} blocks after an outage; skipping to the last ${MAX_WINDOW}`);
        from = lastHead - MAX_WINDOW;
      }
      const [logs, head] = await Promise.all([
        pub.base.getLogs({ address: addr.originSettler, event: originSettlerAbi[0], fromBlock: from, toBlock: "latest" }),
        pub.base.getBlockNumber(),
      ]);
      lastHead = head;
      failures = 0;
      const seenAt = Date.now();
      for (const l of logs) {
        const orderId = l.args.orderId as Hex;
        if (handled.has(orderId)) continue;
        handled.add(orderId);
        queue = queue.then(() => fillOne(l as unknown as Log & { args: { orderId: Hex; order: Order } }, seenAt));
      }
      if (head - OVERLAP_BLOCKS > from) from = head - OVERLAP_BLOCKS;
      if (HEARTBEAT_MS > 0 && Date.now() - lastBeat > HEARTBEAT_MS) {
        lastBeat = Date.now();
        heartbeat(head, handled.size).catch(() => {});
      }
    } catch (e) {
      failures++;
      log("solver", `poll error (will retry): ${String((e as Error).message).split("\n")[0]}`);
    }
    // Back off while the RPC is failing (rate limits), up to 5 s; full speed again after one success.
    await sleep(failures ? Math.min(5_000, pollMs * 2 ** failures) : pollMs);
  }
  fees.stop();

  async function fillOne(l: Log & { args: { orderId: Hex; order: Order } }, seenAt: number) {
    const { orderId, order } = l.args;
    const reason = rejectReason(order, minFeeBps, minSecondsLeft, Math.floor(Date.now() / 1000));
    if (reason) {
      log("skip", `${short(orderId)} ${reason}`);
      opts.onSkip?.(orderId, reason);
      return;
    }
    log("order", `${short(orderId)} seen: ${Number(order.inputAmount) / 1e6} sfUSD locked, pay ${Number(order.outputAmount) / 1e6}`);
    try {
      // No "already filled?" pre-check: the settler rejects a second fill, and skipping the read
      // saves a round trip. Fees come from the background cache and the gas limit is fixed, so this
      // is a single eth_sendRawTransaction.
      const fillSentAt = Date.now();
      const hash = await sendWithRetry(
        () =>
          wallet.solverUnichain.writeContract({
            address: addr.destSettler,
            abi: destinationSettlerAbi,
            functionName: "fill",
            args: [order, solverRepayTo],
            gas: FILL_GAS,
            nonce: nonce.take(),
            ...fees.get(),
          }),
        () => {
          nonceManager.reset({ address: solverAccount.address, chainId: unichain.id });
          return nonce.sync();
        },
      );
      const receipt = await waitReceipt(pub.unichain, hash);
      const fillConfirmedAt = Date.now();
      const filled = parseEventLogs({ abi: destinationSettlerAbi, logs: receipt.logs, eventName: "Filled" });
      if (filled[0]?.args.orderId !== orderId) throw new Error("fill receipt has no matching Filled event");
      log("fill", `${short(orderId)} filled in ${fillConfirmedAt - seenAt} ms  ${explorers.unichain}${hash}`);
      opts.onFill?.({
        orderId,
        openTx: l.transactionHash as Hash,
        openSeenAt: seenAt,
        fillSentAt,
        fillConfirmedAt,
        fillTx: hash,
        fillBlock: receipt.blockNumber,
      });
    } catch (e) {
      // A send that never reached the chain would leave a gap in the local nonce sequence.
      await nonce.sync().catch(() => {});
      // Fills are first-come: if another solver got there first, say so instead of reporting an error.
      const winner = await pub.unichain
        .readContract({ address: addr.destSettler, abi: destinationSettlerAbi, functionName: "filledBy", args: [orderId] })
        .catch(() => undefined);
      if (winner && winner !== "0x0000000000000000000000000000000000000000" && winner.toLowerCase() !== solverAccount.address.toLowerCase()) {
        log("skip", `${short(orderId)} already filled by another solver (${short(winner)}); first valid fill wins`);
        opts.onSkip?.(orderId, "filled by another solver");
        return;
      }
      log("error", `${short(orderId)} fill failed: ${String((e as Error).message).split("\n")[0]}`);
      opts.onSkip?.(orderId, "fill failed");
    }
  }
}

/** A new solver has no gas yet: say what to do and wait, instead of failing on the first transaction. */
async function waitForGas(signal: AbortSignal) {
  const me = solverAccount.address;
  let told = false;
  while (!signal.aborted) {
    const eth = await pub.unichain.getBalance({ address: me }).catch(() => undefined);
    if (eth !== undefined && eth > 0n) return;
    if (!told && eth !== undefined) {
      log("setup", `solver ${me} has no Unichain Sepolia ETH yet. Send a little from a faucet; the solver starts as soon as it arrives.`);
      told = true;
    }
    await sleep(10_000);
  }
}

// Run as a standalone bot.
if (process.argv[1]?.endsWith("solver.ts")) {
  const ac = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      log("solver", "stopping");
      ac.abort();
    });
  }
  (async () => {
    await waitForGas(ac.signal);
    if (ac.signal.aborted) return;
    runDemoOrders(num("DEMO_ORDER_MINUTES", 0), ac.signal).catch((e) => log("demo", `stopped: ${String(e)}`));
    await runSolver({ signal: ac.signal });
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
