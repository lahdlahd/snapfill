"use client";
import { useConnection } from "wagmi";
import { Feed } from "@/components/Feed";
import { HowItWorks, Limits, Results } from "@/components/Sections";
import { TrackView } from "@/components/TrackView";
import { TryIt } from "@/components/TryIt";
import { REPO_URL } from "@/lib/config";
import { useOrderTrack } from "@/lib/useOrderTrack";
import { useRecentOrders } from "@/lib/useRecentOrders";

export default function Home() {
  const { address } = useConnection();
  const { track, start } = useOrderTrack();
  const inFlight = !!track && !track.repaid && !track.timedOut;
  // Pause the feed while an order is in flight, so the tracker's polling gets the RPCs to itself.
  const feed = useRecentOrders(inFlight);

  return (
    <main>
      <header className="top">
        <span className="wordmark">SNAPFILL</span>
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          Source on GitHub
        </a>
      </header>

      <section className="hero">
        <h1>Cross-chain orders, settled in a median of 3.3&nbsp;seconds.</h1>
        <p className="intro">
          You lock test dollars on Base Sepolia. A solver pays you on Unichain Sepolia. A Reactive Network contract checks
          that fill against your order and repays the solver on Base, with no relayer or oracle in between.
        </p>
      </section>

      <TrackView track={track} />
      <TryIt busy={inFlight} onOpened={start} />
      <Feed feed={feed} me={address} />
      <Results />
      <HowItWorks />
      <Limits />

      <footer className="foot">
        Built for the Reactive Omni Buildathon, track Every Second Counts.{" "}
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          Code, tests and benchmark reports
        </a>
        .
      </footer>
    </main>
  );
}
