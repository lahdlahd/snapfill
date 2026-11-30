"use client";
import { useCallback, useEffect, useState } from "react";
import { maxUint256, parseEventLogs, parseUnits, type Hash, type Hex } from "viem";
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain, useWriteContract } from "wagmi";
import { erc20Abi, originSettlerAbi } from "@/lib/abi";
import { addr, baseSepolia, clients, sfusd, short } from "@/lib/config";
import { startBlocks, type StartBlocks } from "@/lib/useOrderTrack";

type Props = {
  busy: boolean;
  onOpened: (orderId: Hex, openTx: Hash, openedAt: number, from: StartBlocks) => void;
};

const FEE_BPS = 10n; // the demo solver keeps 0.1%
const MINT = 100_000_000n; // 100 sfUSD

export function TryIt({ busy, onOpened }: Props) {
  const { address, isConnected, chainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();
  const write = useWriteContract();

  const [amount, setAmount] = useState("10");
  const [bal, setBal] = useState<{ token: bigint; allowance: bigint; eth: bigint } | undefined>();
  const [pending, setPending] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  const units = (() => {
    try {
      const u = parseUnits(amount || "0", 6);
      return u > 0n && u <= 1_000_000_000n ? u : undefined;
    } catch {
      return undefined;
    }
  })();

  const refresh = useCallback(async () => {
    if (!address) return setBal(undefined);
    const [token, allowance, eth] = await Promise.all([
      clients.base.readContract({ address: addr.baseToken, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
      clients.base.readContract({ address: addr.baseToken, abi: erc20Abi, functionName: "allowance", args: [address, addr.originSettler] }),
      clients.base.getBalance({ address }),
    ]);
    setBal({ token, allowance, eth });
  }, [address]);

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  const wrongChain = isConnected && chainId !== baseSepolia.id;
  // Wallets announce themselves (EIP-6963), so each installed wallet gets its own button. The generic
  // "injected" connector is only offered when no wallet announced itself, because with several wallet
  // extensions installed it may point at the wrong one.
  const announced = connectors.filter((c) => c.id !== "injected");
  const wallets = [...(announced.length ? announced : connectors)].sort(
    (a, b) => Number(b.id === "io.metamask") - Number(a.id === "io.metamask"),
  );
  const hasWallet = wallets.length > 0;
  const needsTokens = !!bal && !!units && bal.token < units;
  const needsAllowance = !!bal && !!units && bal.allowance < units;
  const noGas = !!bal && bal.eth === 0n;

  async function send(label: string, fn: () => Promise<Hash>, after?: (hash: Hash) => Promise<void>) {
    setError(undefined);
    setPending(label);
    try {
      const hash = await fn();
      await after?.(hash);
      await refresh();
    } catch (e) {
      const msg = String((e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? e);
      setError(/rejected|denied/i.test(msg) ? "The request was rejected in your wallet." : msg.split("\n")[0]);
    } finally {
      setPending(undefined);
    }
  }

  const waitOk = async (hash: Hash) => {
    const r = await clients.base.waitForTransactionReceipt({ hash, pollingInterval: 200 });
    if (r.status !== "success") throw new Error("The transaction failed on Base Sepolia.");
    return r;
  };

  const mint = () =>
    send(
      "Getting test sfUSD…",
      () => write.mutateAsync({ chainId: baseSepolia.id, address: addr.baseToken, abi: erc20Abi, functionName: "mint", args: [address!, MINT] }),
      async (h) => void (await waitOk(h)),
    );

  const approve = () =>
    send(
      "Allowing SNAPFILL to use your sfUSD…",
      () =>
        write.mutateAsync({ chainId: baseSepolia.id, address: addr.baseToken, abi: erc20Abi, functionName: "approve", args: [addr.originSettler, maxUint256] }),
      async (h) => void (await waitOk(h)),
    );

  const open = () =>
    send(
      "Opening your order…",
      async () => {
        const from = await startBlocks();
        const out = units! - (units! * FEE_BPS) / 10_000n;
        const deadline = Math.floor(Date.now() / 1000) + 600;
        const hash = await write.mutateAsync({
          chainId: baseSepolia.id,
          address: addr.originSettler,
          abi: originSettlerAbi,
          functionName: "open",
          args: [addr.baseToken, units!, addr.uniToken, out, address!, deadline],
        });
        const r = await waitOk(hash);
        const openedAt = Date.now();
        const id = parseEventLogs({ abi: originSettlerAbi, logs: r.logs, eventName: "Open" })[0]?.args.orderId;
        if (!id) throw new Error("The order opened but its ID was not found in the receipt.");
        onOpened(id, hash, openedAt, from);
        return hash;
      },
    );

  return (
    <section className="tryit" aria-labelledby="tryit-h">
      <h2 id="tryit-h">Try it</h2>
      <p className="lede">
        Lock test dollars on Base Sepolia and receive them on Unichain Sepolia at the same address, less a 0.1% solver fee.
        The tokens are free testnet tokens with no value.
      </p>

      {!hasWallet && <p className="note">Install a browser wallet such as MetaMask to open an order. You can still watch live orders below.</p>}

      {hasWallet && !isConnected && (
        <div className="wallets">
          {wallets.map((c) => (
            <button key={c.uid} className="btn primary" onClick={() => connect.mutate({ connector: c })} disabled={connect.isPending}>
              {connect.isPending && connect.variables?.connector === c ? "Check your wallet…" : `Connect ${c.name === "Injected" ? "browser wallet" : c.name}`}
            </button>
          ))}
          {connect.error && (
            <p className="error">
              {/rejected|denied/i.test(connect.error.message)
                ? "The connection was rejected in your wallet."
                : `Could not connect: ${(connect.error as { shortMessage?: string }).shortMessage ?? connect.error.message.split("\n")[0]}`}
            </p>
          )}
        </div>
      )}

      {isConnected && (
        <>
          <p className="wallet">
            Connected as <span className="hash">{short(address!)}</span>
            <button className="link" onClick={() => disconnect.mutate()}>
              Disconnect
            </button>
          </p>

          {wrongChain ? (
            <button className="btn primary" onClick={() => switchChain.mutate({ chainId: baseSepolia.id })} disabled={switchChain.isPending}>
              {switchChain.isPending ? "Switching…" : "Switch to Base Sepolia"}
            </button>
          ) : (
            <>
              <label className="amount">
                <span>Amount to send</span>
                <span className="amount-field">
                  <input
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                    aria-describedby="amount-help"
                  />
                  <span>sfUSD</span>
                </span>
                <span id="amount-help" className="help">
                  {units
                    ? `You receive ${sfusd(units - (units * FEE_BPS) / 10_000n)} sfUSD on Unichain Sepolia.`
                    : "Enter an amount between 0.01 and 1,000."}
                  {bal && ` Your balance: ${sfusd(bal.token)} sfUSD.`}
                </span>
              </label>

              {noGas && <p className="note">This wallet has no Base Sepolia ETH for gas. Get some from a Base Sepolia faucet first.</p>}

              <ol className="steps">
                <li className={needsTokens ? "" : "is-done"}>
                  <span>Get 100 test sfUSD</span>
                  {needsTokens && (
                    <button className="btn" onClick={mint} disabled={!!pending || busy}>
                      Get test sfUSD
                    </button>
                  )}
                </li>
                <li className={needsAllowance ? "" : "is-done"}>
                  <span>Allow SNAPFILL to use your sfUSD</span>
                  {!needsTokens && needsAllowance && (
                    <button className="btn" onClick={approve} disabled={!!pending || busy}>
                      Allow
                    </button>
                  )}
                </li>
                <li>
                  <span>Open the order and watch the clock</span>
                  <button
                    className="btn primary"
                    onClick={open}
                    disabled={!units || needsTokens || needsAllowance || !!pending || busy || noGas}
                  >
                    {busy ? "Order in progress" : "Open order"}
                  </button>
                </li>
              </ol>
            </>
          )}
        </>
      )}

      <p className="status" aria-live="polite">
        {pending}
        {error && <span className="error">{error}</span>}
      </p>
    </section>
  );
}
