// SNAPFILL solver: watches for new orders on Base Sepolia and fills them on Unichain Sepolia.
// Repayment is not this bot's job: the SnapfillReactive contract on Reactive Lasna sees the fill and
// pays the solver back on Base Sepolia through a Reactive callback.
//
//   npm run solver
import { maxUint256, nonceManager, parseEventLogs, type Address, type Hash, type Hex, type Log } from "viem";
import { destinationSettlerAbi, erc20Abi, originSettlerAbi } from "./abi.js";
import { addr, base, explorers, num, pub, solverAccount, solverRepayTo, unichain, wallet } from "./config.js";
import { log, sendWithRetry, short, sleep, waitReceipt } from "./util.js";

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
  fillSentAt: number; // ms, when the fill was submitted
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

export async function runSolver(opts: SolverOptions = {}) {
  const pollMs = opts.pollMs ?? num("SOLVER_POLL_MS", 250);
  const minFeeBps = opts.minFeeBps ?? num("SOLVER_MIN_FEE_BPS", 0);
  const minSecondsLeft = opts.minSecondsLeft ?? num("SOLVER_MIN_SECONDS_LEFT", 15);

  await ensureInventory(1_000_000_000n);
  let next = opts.fromBlock ?? (await pub.base.getBlockNumber()) + 1n;
  const handled = new Set<Hex>();
  log("solver", `watching OriginSettler ${addr.originSettler} on Base Sepolia from block ${next}`);
  log("solver", `filling on Unichain Sepolia as ${solverAccount.address}, repaid to ${solverRepayTo}`);
  opts.onReady?.();

  // Fills are sent one at a time so the Unichain nonce sequence stays simple.
  let queue: Promise<void> = Promise.resolve();

  while (!opts.signal?.aborted) {
    try {
      const head = await pub.base.getBlockNumber();
      if (head >= next) {
        const logs = await pub.base.getLogs({
          address: addr.originSettler,
          event: originSettlerAbi[0],
          fromBlock: next,
          toBlock: head,
        });
        const seenAt = Date.now();
        next = head + 1n;
        for (const l of logs) {
          const orderId = l.args.orderId as Hex;
          if (handled.has(orderId)) continue;
          handled.add(orderId);
          queue = queue.then(() => fillOne(l as unknown as Log & { args: { orderId: Hex; order: Order } }, seenAt));
        }
      }
    } catch (e) {
      log("solver", `poll error (will retry): ${String((e as Error).message).split("\n")[0]}`);
    }
    await sleep(pollMs);
  }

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
      const filledBy = await pub.unichain.readContract({
        address: addr.destSettler,
        abi: destinationSettlerAbi,
        functionName: "filledBy",
        args: [orderId],
      });
      if (filledBy !== "0x0000000000000000000000000000000000000000") {
        log("skip", `${short(orderId)} already filled by ${filledBy}`);
        opts.onSkip?.(orderId, "already filled");
        return;
      }
      const fillSentAt = Date.now();
      const hash = await sendWithRetry(
        () =>
          wallet.solverUnichain.writeContract({
            address: addr.destSettler,
            abi: destinationSettlerAbi,
            functionName: "fill",
            args: [order, solverRepayTo],
          }),
        () => nonceManager.reset({ address: solverAccount.address, chainId: unichain.id }),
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
      log("error", `${short(orderId)} fill failed: ${String((e as Error).message).split("\n")[0]}`);
      opts.onSkip?.(orderId, "fill failed");
    }
  }
}

// Run as a standalone bot.
if (process.argv[1]?.endsWith("solver.ts")) {
  const ac = new AbortController();
  process.on("SIGINT", () => {
    log("solver", "stopping");
    ac.abort();
  });
  runSolver({ signal: ac.signal }).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
