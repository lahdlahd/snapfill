"use client";
import { useEffect, useRef, useState } from "react";
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { addressUrl, baseSepolia, short } from "@/lib/config";
import { IconExternal } from "./Icons";

/** The wallet button in the top-right corner: connect, then show the connected account. */
export function WalletButton() {
  const { address, isConnected, chainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mounted, setMounted] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  useEffect(() => {
    if (isConnected) setOpen(false);
  }, [isConnected]);

  // Each installed wallet announces itself (EIP-6963) and gets its own button. The generic injected
  // connector is only offered when no wallet announced itself.
  const announced = connectors.filter((c) => c.id !== "injected");
  const wallets = [...(announced.length ? announced : connectors)].sort((a, b) => Number(b.id === "io.metamask") - Number(a.id === "io.metamask"));
  const wrong = isConnected && chainId !== baseSepolia.id;

  if (!mounted) return <button className="btn primary small">Connect wallet</button>;

  return (
    <div className="wallet" ref={ref}>
      {isConnected ? (
        <button className={`btn small wallet-pill ${wrong ? "is-wrong" : ""}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog">
          <span className="live" aria-hidden />
          <span className="hash">{short(address!)}</span>
          <span className="sr-only">{wrong ? ", wrong network" : ", connected to Base Sepolia"}</span>
        </button>
      ) : (
        <button className="btn primary small" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog">
          {connect.isPending ? "Check your wallet…" : "Connect wallet"}
        </button>
      )}

      {open && (
        <div className="popover" role="dialog" aria-label={isConnected ? "Your wallet" : "Connect a wallet"}>
          {!isConnected && (
            <>
              <h2>Connect a wallet</h2>
              {wallets.length === 0 && <p className="muted">No browser wallet found. Install MetaMask or another wallet extension, then reload this page.</p>}
              {wallets.map((c) => (
                <button key={c.uid} className="btn" onClick={() => connect.mutate({ connector: c })} disabled={connect.isPending}>
                  {c.icon && <img src={c.icon} alt="" width={20} height={20} />}
                  {connect.isPending && connect.variables?.connector === c ? "Check your wallet…" : c.name === "Injected" ? "Browser wallet" : c.name}
                </button>
              ))}
              {connect.error && (
                <p className="error-text" role="alert">
                  {/rejected|denied/i.test(connect.error.message)
                    ? "You rejected the connection in your wallet."
                    : `Could not connect: ${(connect.error as { shortMessage?: string }).shortMessage ?? connect.error.message.split("\n")[0]}`}
                </p>
              )}
              <p className="muted" style={{ fontSize: 13 }}>
                SNAPFILL runs on testnets. You only need Base Sepolia ETH for gas.
              </p>
            </>
          )}
          {isConnected && (
            <>
              <div className="row">
                <span>Account</span>
                <span className="hash">{short(address!)}</span>
              </div>
              <div className="row">
                <span>Network</span>
                <span>{wrong ? <span style={{ color: "var(--pend)" }}>Not Base Sepolia</span> : "Base Sepolia"}</span>
              </div>
              <hr />
              {wrong && (
                <button className="btn primary" onClick={() => switchChain.mutate({ chainId: baseSepolia.id })} disabled={switchChain.isPending}>
                  {switchChain.isPending ? "Switching…" : "Switch to Base Sepolia"}
                </button>
              )}
              <button
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(address!).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  });
                }}
              >
                {copied ? "Copied" : "Copy address"}
              </button>
              <a className="btn" href={addressUrl.base(address!)} target="_blank" rel="noreferrer">
                View on Basescan <IconExternal />
              </a>
              <button className="btn danger" onClick={() => disconnect.mutate()}>
                Disconnect
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
