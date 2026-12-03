// Optional demo traffic for the hosted solver: opens one small, clearly labelled order on Base Sepolia every
// DEMO_ORDER_MINUTES, so anyone visiting the app sees a recent settlement. Off unless that variable is set.
// The orders are real (real transactions, real Reactive settlement); they come from the SNAPFILL team's
// own key, and the app labels orders from that address as demo orders.
import { maxUint256 } from "viem";
import { erc20Abi, originSettlerAbi } from "./abi.js";
import { addr, base, pub, userAccount, wallet } from "./config.js";
import { log, sendWithRetry, short, sleep, waitReceipt } from "./util.js";

const IN = 1_000_000n; // 1 sfUSD locked
const OUT = 999_000n; // 0.999 sfUSD delivered (0.1% solver fee)
const OPEN_GAS = 350_000n;

async function ready() {
  const me = userAccount.address;
  const eth = await pub.base.getBalance({ address: me });
  if (eth === 0n) throw new Error(`no Base Sepolia ETH for gas at ${me}`);
  const bal = await pub.base.readContract({ address: addr.baseToken, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  if (bal < IN * 10n) {
    const h = await sendWithRetry(() =>
      wallet.userBase.writeContract({ address: addr.baseToken, abi: erc20Abi, functionName: "mint", args: [me, 1_000_000_000n] }),
    );
    await waitReceipt(pub.base, h);
    log("demo", "minted 1,000 test sfUSD on Base Sepolia for demo orders");
  }
  const allowance = await pub.base.readContract({
    address: addr.baseToken,
    abi: erc20Abi,
    functionName: "allowance",
    args: [me, addr.originSettler],
  });
  if (allowance < IN * 10n) {
    const h = await sendWithRetry(() =>
      wallet.userBase.writeContract({ address: addr.baseToken, abi: erc20Abi, functionName: "approve", args: [addr.originSettler, maxUint256] }),
    );
    await waitReceipt(pub.base, h);
    log("demo", "approved OriginSettler for demo orders");
  }
}

export async function runDemoOrders(minutes: number, signal: AbortSignal) {
  if (!(minutes > 0)) return;
  const every = Math.max(10, minutes) * 60_000; // never more often than every 10 minutes
  log("demo", `opening one 1 sfUSD demo order every ${every / 60_000} min from ${userAccount.address}`);
  await sleep(30_000); // let the solver start watching first
  while (!signal.aborted) {
    try {
      await ready();
      const deadline = Math.floor(Date.now() / 1000) + 600;
      const h = await sendWithRetry(() =>
        wallet.userBase.writeContract({
          address: addr.originSettler,
          abi: originSettlerAbi,
          functionName: "open",
          args: [addr.baseToken, IN, addr.uniToken, OUT, userAccount.address, deadline],
          gas: OPEN_GAS,
          chain: base,
        }),
      );
      await waitReceipt(pub.base, h);
      log("demo", `opened demo order ${short(h)} on Base Sepolia`);
    } catch (e) {
      log("demo", `demo order skipped: ${String((e as Error).message).split("\n")[0]}`);
    }
    for (let waited = 0; waited < every && !signal.aborted; waited += 5_000) await sleep(5_000);
  }
}
