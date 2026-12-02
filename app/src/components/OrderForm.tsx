"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { isAddress, maxUint256, parseEventLogs, parseUnits, type Address, type Hash } from "viem";
import { useConnection, useDisconnect, useSwitchChain, useWriteContract } from "wagmi";
import { erc20Abi, originSettlerAbi } from "@/lib/abi";
import { useChainData } from "@/lib/chainStore";
import { addr, baseSepolia, clients, errText, sfusd, walletErr } from "@/lib/config";
import { rememberOrder } from "@/lib/lookup";
import { startBlocks } from "@/lib/useOrderTrack";
import { useTrack } from "./AppState";
import { solverVerdict } from "./ChainHealth";
import { IconAlert, IconCheck, IconInfo } from "./Icons";

const FEE_BPS = 10n; // the demo solver keeps 0.1%
const MINT = 100_000_000n; // 100 sfUSD
const DEADLINE_S = 600;

export function OrderForm() {
  const { address, isConnected, chainId } = useConnection();
  const switchChain = useSwitchChain();
  const write = useWriteContract();
  const { track, start } = useTrack();
  const data = useChainData();
  const busy = !!track && !track.finished && !track.facts.repaid && !track.facts.refunded && !track.quiet;

  const [amount, setAmount] = useState("10");
  const [recipient, setRecipient] = useState("");
  const [bal, setBal] = useState<{ token: bigint; allowance: bigint; eth: bigint; code: boolean } | undefined>();
  const [balErr, setBalErr] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const [reconnect, setReconnect] = useState(false);
  const disconnect = useDisconnect();

  const units = (() => {
    try {
      const u = parseUnits(amount || "0", 6);
      return u >= 10_000n && u <= 1_000_000_000n ? u : undefined;
    } catch {
      return undefined;
    }
  })();
  const out = units ? units - (units * FEE_BPS) / 10_000n : undefined;
  const to = (recipient.trim() || address) as Address | undefined;
  const toOk = !!to && isAddress(to);

  const refresh = useCallback(async () => {
    if (!address) return setBal(undefined);
    try {
      const [token, allowance, eth, code] = await Promise.all([
        clients.base.readContract({ address: addr.baseToken, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
        clients.base.readContract({ address: addr.baseToken, abi: erc20Abi, functionName: "allowance", args: [address, addr.originSettler] }),
        clients.base.getBalance({ address }),
        clients.base.getCode({ address }),
      ]);
      // EIP-7702 accounts keep their address and key, so only a true contract account needs a warning.
      setBal({ token, allowance, eth, code: !!code && code !== "0x" && !code.startsWith("0xef0100") });
      setBalErr(undefined);
    } catch (e) {
      setBalErr(errText(e));
    }
  }, [address]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const wrongChain = isConnected && chainId !== baseSepolia.id;
  const needsTokens = !!bal && !!units && bal.token < units;
  const needsAllowance = !!bal && !!units && bal.allowance < units;
  const noGas = !!bal && bal.eth === 0n;

  // Is anyone filling orders? Only a warning: a solver could start at any time.
  // Only warn when an order has actually gone unfilled; no orders at all says nothing about the solver.
  const solverQuiet = data.loaded.unichain && data.loaded.base && solverVerdict(data, Math.floor(Date.now() / 1000)).idle;

  async function send(label: string, fn: () => Promise<Hash>, after?: (hash: Hash) => Promise<void>) {
    setError(undefined);
    setReconnect(false);
    setPending(label);
    try {
      const hash = await fn();
      await after?.(hash);
      await refresh();
    } catch (e) {
      const w = walletErr(e);
      setError(w.text);
      setReconnect(!!w.reconnect);
    } finally {
      setPending(undefined);
    }
  }

  const waitOk = async (hash: Hash) => {
    const r = await clients.base.waitForTransactionReceipt({ hash, pollingInterval: 250, timeout: 120_000 });
    if (r.status !== "success") throw new Error("The transaction reverted on Base Sepolia.");
    return r;
  };

  const mint = () =>
    send(
      "Minting 100 test sfUSD…",
      () => write.mutateAsync({ chainId: baseSepolia.id, address: addr.baseToken, abi: erc20Abi, functionName: "mint", args: [address!, MINT] }),
      async (h) => void (await waitOk(h)),
    );
  const approve = () =>
    send(
      "Approving SNAPFILL to use your sfUSD…",
      () => write.mutateAsync({ chainId: baseSepolia.id, address: addr.baseToken, abi: erc20Abi, functionName: "approve", args: [addr.originSettler, maxUint256] }),
      async (h) => void (await waitOk(h)),
    );
  const open = () =>
    send("Opening your order… confirm in your wallet", async () => {
      const from = await startBlocks();
      const deadline = Math.floor(Date.now() / 1000) + DEADLINE_S;
      const hash = await write.mutateAsync({
        chainId: baseSepolia.id,
        address: addr.originSettler,
        abi: originSettlerAbi,
        functionName: "open",
        args: [addr.baseToken, units!, addr.uniToken, out!, to!, deadline],
      });
      setPending("Waiting for Base Sepolia to confirm your order…");
      const r = await waitOk(hash);
      const openedAt = Date.now();
      const id = parseEventLogs({ abi: originSettlerAbi, logs: r.logs, eventName: "Open" })[0]?.args.orderId;
      if (!id) throw new Error("The order opened but its ID was not found in the receipt.");
      rememberOrder(id);
      start(id, hash, openedAt, deadline, from, data.refundGrace);
      return hash;
    });

  if (!isConnected)
    return (
      <section className="panel">
        <h2>Create an order</h2>
        <p className="sub">Lock test sfUSD on Base Sepolia and receive it on Unichain Sepolia, less a 0.1% solver fee.</p>
        <div className="notice">
          <IconInfo />
          <span>Connect a wallet with the button at the top right to create an order. You only need Base Sepolia ETH for gas.</span>
        </div>
      </section>
    );

  return (
    <section className="panel">
      <h2>Create an order</h2>
      <p className="sub">Lock test sfUSD on Base Sepolia and receive it on Unichain Sepolia, less a 0.1% solver fee. Test tokens only.</p>

      {wrongChain ? (
        <>
          <div className="notice warn" style={{ marginBottom: 16 }}>
            <IconAlert />
            <span>Your wallet is on another network. Orders are opened on Base Sepolia.</span>
          </div>
          <button className="btn primary block" onClick={() => switchChain.mutate({ chainId: baseSepolia.id })} disabled={switchChain.isPending}>
            {switchChain.isPending ? "Switching…" : "Switch to Base Sepolia"}
          </button>
        </>
      ) : (
        <>
          <label className="field">
            <span>You send</span>
            <span className="input-wrap">
              <input className="big" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} aria-describedby="amt-help" />
              <span className="unit">sfUSD</span>
            </span>
            <span id="amt-help" className="help">
              {units ? `Balance on Base Sepolia: ${bal ? sfusd(bal.token) : "…"} sfUSD` : "Enter an amount between 0.01 and 1,000."}
            </span>
          </label>

          <div className="quote">
            <div>
              <span>Recipient gets on Unichain Sepolia</span>
              <span className="num">{out ? `${sfusd(out)} sfUSD` : "–"}</span>
            </div>
            <div>
              <span>Solver fee (0.1%)</span>
              <span className="num">{units && out ? `${sfusd(units - out)} sfUSD` : "–"}</span>
            </div>
            <div>
              <span>Fill deadline</span>
              <span>10 minutes, then refundable {Math.round(data.refundGrace / 60)} min later</span>
            </div>
          </div>

          <details className="more">
            <summary>Send to a different address on Unichain</summary>
            <label className="field">
              <span>Recipient on Unichain Sepolia</span>
              <span className="input-wrap">
                <input value={recipient} placeholder={address} onChange={(e) => setRecipient(e.target.value.trim())} spellCheck={false} />
              </span>
              {recipient && !isAddress(recipient) && <span className="help error-text">That is not a valid address.</span>}
            </label>
          </details>

          {bal?.code && !recipient && (
            <div className="notice warn" style={{ marginBottom: 16 }}>
              <IconAlert />
              <span>
                Your wallet is a smart contract account. Tokens arrive at the same address on Unichain Sepolia, which may not be an
                account you control there. Set a recipient you control above.
              </span>
            </div>
          )}
          {solverQuiet && !busy && (
            <div className="notice warn" style={{ marginBottom: 16 }}>
              <IconAlert />
              <span>
                <strong>An open order has waited over 2 minutes without a fill.</strong> The demo solver may be offline, so your order may
                not be filled either. If it isn&rsquo;t, Reactive refunds it automatically after the deadline, or refund it from{" "}
                <Link href="/app/activity">Activity</Link>.
              </span>
            </div>
          )}
          {noGas && (
            <div className="notice warn" style={{ marginBottom: 16 }}>
              <IconAlert />
              <span>This wallet has no Base Sepolia ETH for gas. Get some from a Base Sepolia faucet first.</span>
            </div>
          )}
          {balErr && (
            <div className="notice error" style={{ marginBottom: 16 }}>
              <IconAlert />
              <span>Could not read your balances on Base Sepolia: {balErr}.</span>
            </div>
          )}

          <ul className="checklist">
            <li className={bal && !needsTokens ? "is-done" : ""}>
              <span className="tick">{bal && !needsTokens && <IconCheck size={13} />}</span>
              <span>Have enough test sfUSD</span>
              {needsTokens && (
                <button className="btn small" onClick={mint} disabled={!!pending}>
                  Get 100 sfUSD
                </button>
              )}
            </li>
            <li className={bal && !needsAllowance ? "is-done" : ""}>
              <span className="tick">{bal && !needsAllowance && <IconCheck size={13} />}</span>
              <span>Approve SNAPFILL to lock your sfUSD</span>
              {!needsTokens && needsAllowance && (
                <button className="btn small" onClick={approve} disabled={!!pending}>
                  Approve
                </button>
              )}
            </li>
          </ul>

          <button className="btn primary block" onClick={open} disabled={!units || !toOk || !bal || needsTokens || needsAllowance || !!pending || busy || noGas}>
            {busy ? "Order in progress" : "Open order"}
          </button>
          <p className="form-status" aria-live="polite">
            {pending}
            {error && <span className="error-text">{error}</span>}
            {reconnect && (
              <>
                {" "}
                <button className="link-btn" onClick={() => disconnect.mutate()}>
                  Disconnect, then connect again from the top right
                </button>
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
}
