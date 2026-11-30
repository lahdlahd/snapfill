"use client";
import { sfusd, short, txUrl } from "@/lib/config";
import type { Feed as FeedData, RecentOrder } from "@/lib/useRecentOrders";

function status(o: RecentOrder) {
  if (o.settleTx) return "Solver repaid";
  if (o.matchTx) return "Matched, repaying";
  if (o.fillTx) return "Filled, waiting for Reactive";
  return "Waiting for a solver";
}

function Link({ hash, url, label }: { hash?: string; url: (h: string) => string; label: string }) {
  return hash ? (
    <a href={url(hash)} target="_blank" rel="noreferrer" title={`${label} ${hash}`}>
      {label}
    </a>
  ) : (
    <span className="muted">{label}</span>
  );
}

export function Feed({ feed, me }: { feed: FeedData; me?: string }) {
  const solver =
    feed.lastFillAgeS === undefined
      ? "No fills in the last 10 minutes. The demo solver may be offline, so new orders would wait."
      : feed.lastFillAgeS < 90
        ? `A solver filled an order ${feed.lastFillAgeS} s ago.`
        : `The last fill was ${Math.round(feed.lastFillAgeS / 60)} min ago. The demo solver may be offline.`;

  return (
    <section className="feed" aria-labelledby="feed-h">
      <h2 id="feed-h">Live orders</h2>
      <p className="lede">
        Every order opened in the last ten minutes, read directly from the three chains. {feed.ok && solver}
      </p>
      {feed.ok === false && <p className="note">Could not read the chains just now: {feed.error}. Retrying every few seconds.</p>}
      {feed.ok && !feed.lasnaReachable && (
        <p className="note">Lasna&rsquo;s RPC is not answering this browser, so the Reactive column may be empty.</p>
      )}
      {!feed.loaded && <p className="muted">Reading the chains…</p>}
      {feed.ok && feed.orders.length === 0 && <p className="muted">No orders in the last ten minutes. Open one above.</p>}
      {feed.orders.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col" className="num">
                  Amount
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Opened → repaid
                </th>
                <th scope="col">Transactions</th>
              </tr>
            </thead>
            <tbody>
              {feed.orders.map((o) => (
                <tr key={o.orderId} className={me && o.user.toLowerCase() === me.toLowerCase() ? "is-mine" : ""}>
                  <td className="hash">{short(o.orderId)}</td>
                  <td className="num">{sfusd(o.inputAmount)}</td>
                  <td>{status(o)}</td>
                  <td className="num">
                    {o.settleTs !== undefined && o.openTs !== undefined ? `${o.settleTs - o.openTs} s` : "–"}
                  </td>
                  <td className="txs">
                    <Link hash={o.openTx} url={txUrl.base} label="Open" />
                    <Link hash={o.fillTx} url={txUrl.unichain} label="Fill" />
                    <Link hash={o.matchTx} url={txUrl.lasna} label="Reactive" />
                    <Link hash={o.settleTx} url={txUrl.base} label="Repay" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="footnote">
        &ldquo;Opened → repaid&rdquo; uses block timestamps on Base, which are whole seconds. Your own orders are highlighted.
      </p>
    </section>
  );
}
