import { BENCH, stats } from "@/lib/benchmark";

// The settlement route: Unichain fill detection -> Reactive verification -> Base repayment, with the
// measured median time of each hop from the committed benchmark.
export function Route({ compact = false }: { compact?: boolean }) {
  const toRequest = stats(BENCH.runs, "fillToRequest");
  const toRepaid = stats(BENCH.runs, "requestToRepaid");
  return (
    <div className={`route ${compact ? "compact" : ""}`} role="group" aria-label="How a fill becomes a repayment">
      <div className="route-station">
        <div className="route-node">
          <span className="pin" aria-hidden />
        </div>
        <p className="route-chain">Unichain Sepolia</p>
        <p className="route-title">Fill detected</p>
        <p className="route-body">A solver pays the user. DestinationSettler records the fill against the order&rsquo;s exact terms.</p>
        <span className="route-event">Filled</span>
      </div>
      <div className="route-link">
        <span className="track" aria-hidden />
        <p className="route-time">
          <span className="figure">{toRequest.median.toFixed(1)}&nbsp;s</span>
          <span>median</span>
        </p>
      </div>
      <div className="route-station is-reactive">
        <div className="route-node">
          <span className="pin" aria-hidden />
        </div>
        <p className="route-chain">Reactive Lasna</p>
        <p className="route-title">Reactive verifies</p>
        <p className="route-body">SnapfillReactive sees both events, checks the fill matches an open order, and requests the callback.</p>
        <span className="route-event">SettlementRequested</span>
      </div>
      <div className="route-link">
        <span className="track" aria-hidden />
        <p className="route-time">
          <span className="figure">{toRepaid.median.toFixed(1)}&nbsp;s</span>
          <span>median</span>
        </p>
      </div>
      <div className="route-station">
        <div className="route-node">
          <span className="pin" aria-hidden />
        </div>
        <p className="route-chain">Base Sepolia</p>
        <p className="route-title">Solver repaid</p>
        <p className="route-body">Only Reactive&rsquo;s callback can release the locked funds. OriginSettler pays the solver.</p>
        <span className="route-event">Settled</span>
      </div>
    </div>
  );
}
