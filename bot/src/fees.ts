// Keeps EIP-1559 fee estimates fresh in the background, so sending a transaction needs no fee
// lookups on the critical path. Combined with a fixed gas limit and the local nonce manager, a
// send is a single eth_sendRawTransaction.
import type { PublicClient } from "viem";
import { log } from "./util.js";

export type Fees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };

export class FeeCache {
  private fees: Fees | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly client: PublicClient,
    private readonly label: string,
    private readonly refreshMs = 3_000,
  ) {}

  private async refresh() {
    const f = await this.client.estimateFeesPerGas();
    // Double the fee cap so a fee estimate up to a few seconds old still gets the next block.
    this.fees = { maxFeePerGas: f.maxFeePerGas * 2n, maxPriorityFeePerGas: f.maxPriorityFeePerGas };
  }

  async start() {
    await this.refresh();
    this.timer = setInterval(() => {
      this.refresh().catch((e) => log("fees", `${this.label} refresh failed: ${String(e?.message ?? e).split("\n")[0]}`));
    }, this.refreshMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  get(): Fees {
    if (!this.fees) throw new Error(`${this.label} fees not loaded; call start() first`);
    return this.fees;
  }
}

/** Hands out nonces locally after one initial fetch, so a send needs no nonce lookup. */
export class LocalNonce {
  private next: number | undefined;

  constructor(
    private readonly client: PublicClient,
    private readonly address: `0x${string}`,
  ) {}

  async sync() {
    this.next = await this.client.getTransactionCount({ address: this.address, blockTag: "pending" });
  }

  take(): number {
    if (this.next === undefined) throw new Error("nonce not synced");
    return this.next++;
  }
}
