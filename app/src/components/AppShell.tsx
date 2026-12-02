"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useChainData } from "@/lib/chainStore";
import { REPO_URL } from "@/lib/config";
import { AppState, useTrack } from "./AppState";
import { IconChart, IconHistory, IconLive, IconMenu, IconOverview, IconPlus, IconRoute, IconSolvers, Mark } from "./Icons";
import { WalletButton } from "./WalletButton";

export const NAV = [
  { href: "/app", label: "Overview", icon: IconOverview },
  { href: "/app/create", label: "Create order", icon: IconPlus },
  { href: "/app/orders", label: "Live orders", icon: IconLive },
  { href: "/app/activity", label: "Activity", icon: IconHistory },
  { href: "/app/solvers", label: "Solvers", icon: IconSolvers },
  { href: "/app/how-it-works", label: "How it works", icon: IconRoute },
  { href: "/app/performance", label: "Performance", icon: IconChart },
] as const;

const norm = (p: string) => (p.length > 1 ? p.replace(/\/$/, "") : p);

function HealthMini() {
  const d = useChainData();
  const bad = (Object.keys(d.health) as (keyof typeof d.health)[]).filter((k) => d.health[k].state === "retrying");
  const connecting = Object.values(d.health).some((h) => h.state === "connecting");
  const cls = bad.length ? "retrying" : connecting ? "connecting" : "ok";
  const text = bad.length ? `${bad.length} chain${bad.length > 1 ? "s" : ""} retrying` : connecting ? "Connecting to chains" : "3 chains live";
  return (
    <Link href="/app#network" className="health-mini" title="Network status">
      <span className={`dot ${cls}`} aria-hidden />
      {text}
    </Link>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const path = norm(usePathname() ?? "/app");
  const [navOpen, setNavOpen] = useState(false);
  const { track } = useTrack();
  const inFlight = !!track && !track.finished;
  const current = NAV.find((n) => n.href === path) ?? (path === "/app/order" ? { label: "Settlement evidence" } : NAV[0]);

  useEffect(() => setNavOpen(false), [path]);
  useEffect(() => {
    document.title = `${current.label} · SNAPFILL`;
  }, [current.label]);

  return (
    <div className={`shell ${navOpen ? "nav-open" : ""}`}>
      <aside className="sidebar" aria-label="App navigation">
        <Link href="/" className="wordmark">
          <Mark />
          SNAPFILL
        </Link>
        <nav>
          <ul className="side-nav">
            {NAV.map((n) => (
              <li key={n.href}>
                <Link href={n.href} aria-current={n.href === path ? "page" : undefined}>
                  <n.icon />
                  {n.label}
                  {n.href === "/app/create" && inFlight && <span className="side-badge" title="An order is in progress" />}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="side-foot">
          <span>Testnets only. sfUSD has no value.</span>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            Source on GitHub
          </a>
        </div>
      </aside>
      <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden />
      <div style={{ minWidth: 0 }}>
        <header className="topbar">
          <button className="btn ghost small menu-btn" onClick={() => setNavOpen(true)} aria-label="Open menu">
            <IconMenu />
          </button>
          <h1>{current.label}</h1>
          <span className="spacer" />
          <HealthMini />
          <WalletButton />
        </header>
        <main className="main" id="main">
          {children}
        </main>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <AppState>
      <Shell>{children}</Shell>
    </AppState>
  );
}
