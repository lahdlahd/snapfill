// Turns what has been observed on the three chains into the five lifecycle stages shown in the app.
// A stage is only "done" when the on-chain event that proves it has been seen, or when a later event
// can only exist if it happened (a repayment on Base is only possible through Reactive's callback,
// so it proves the settlement request even if Lasna's RPC was not readable).
import type { Hash, Hex } from "viem";

/** One observation. `at` is when this browser first saw it (ms), if it was watched live. */
export type Ev = { tx?: Hash; at?: number; ts?: number; note?: string; inferred?: boolean };

export type OrderFacts = {
  orderId: Hex;
  fillDeadline: number; // unix seconds
  opened: Ev;
  seen?: Ev; // Reactive recorded the order (OrderSeen on Lasna)
  filled?: Ev; // Filled on Unichain
  held?: Ev; // Reactive saw the fill before the order (FillHeld)
  rejected?: Ev; // Reactive rejected the fill (FillRejected)
  requested?: Ev; // SettlementRequested on Lasna
  repaid?: Ev; // Settled on Base
  ignored?: Ev; // SettleIgnored on Base
  refunded?: Ev; // Refunded on Base
};

export type StageKey = "open" | "fill" | "validate" | "request" | "repaid";
export type StageState = "done" | "pending" | "waiting" | "failed" | "expired" | "skipped";
export type Outcome = "in-progress" | "settled" | "failed" | "expired" | "refundable" | "refunded";

export type Stage = {
  key: StageKey;
  label: string;
  chain: "base" | "unichain" | "lasna";
  state: StageState;
  ev?: Ev;
  detail?: string;
};

export const STAGE_LABEL: Record<StageKey, string> = {
  open: "Order open",
  fill: "Fill detected",
  validate: "Reactive validating",
  request: "Settlement requested",
  repaid: "Solver repaid",
};

export const OUTCOME_LABEL: Record<Outcome, string> = {
  "in-progress": "In progress",
  settled: "Solver repaid",
  failed: "Failed",
  expired: "Expired",
  refundable: "Refundable",
  refunded: "Refunded",
};

export function lifecycle(f: OrderFacts, nowS: number, refundGraceS: number): { outcome: Outcome; stages: Stage[]; refundableAt: number } {
  const refundableAt = f.fillDeadline + refundGraceS;
  const pastDeadline = nowS > f.fillDeadline;
  const repaid = !!f.repaid;
  const requested = !!f.requested || repaid;
  const filled = !!f.filled || requested;

  let outcome: Outcome;
  if (f.refunded) outcome = "refunded";
  else if (repaid) outcome = "settled";
  else if (f.rejected || f.ignored) outcome = "failed";
  else if (filled) outcome = "in-progress";
  else if (pastDeadline) outcome = nowS > refundableAt ? "refundable" : "expired";
  else outcome = "in-progress";

  const closedUnfilled = outcome === "refunded" || outcome === "expired" || outcome === "refundable";

  const fill: Stage = {
    key: "fill",
    label: STAGE_LABEL.fill,
    chain: "unichain",
    ev: f.filled ?? (requested ? { inferred: true, note: "proven by the later stages" } : undefined),
    state: filled ? "done" : closedUnfilled ? "expired" : "pending",
    detail: filled ? undefined : closedUnfilled ? "No solver filled the order before its deadline" : "Waiting for a solver on Unichain",
  };

  const validate: Stage = {
    key: "validate",
    label: STAGE_LABEL.validate,
    chain: "lasna",
    ev: f.rejected ?? f.requested ?? (repaid ? { inferred: true, note: "proven by the repayment" } : f.held),
    state: f.rejected ? "failed" : requested ? "done" : filled ? "pending" : closedUnfilled ? "skipped" : "waiting",
    detail: f.rejected
      ? "Reactive rejected the fill: it names a different origin"
      : requested
        ? "Fill matched the order's terms"
        : filled
          ? f.held
            ? "Fill held until Reactive sees the order"
            : "Matching the fill against the order"
          : f.seen
            ? "Reactive has recorded the order and is watching for a fill"
            : undefined,
  };

  const request: Stage = {
    key: "request",
    label: STAGE_LABEL.request,
    chain: "lasna",
    ev: f.requested ?? (repaid ? { inferred: true, note: "proven by the repayment" } : undefined),
    state: requested ? "done" : f.rejected || closedUnfilled ? "skipped" : "waiting",
    detail: requested ? "Callback to Base requested" : undefined,
  };

  const repay: Stage = {
    key: "repaid",
    label: STAGE_LABEL.repaid,
    chain: "base",
    ev: f.repaid ?? f.ignored,
    state: repaid ? "done" : f.ignored ? "failed" : requested ? "pending" : f.rejected || closedUnfilled ? "skipped" : "waiting",
    detail: repaid
      ? "Locked funds released to the solver"
      : f.ignored
        ? "Base ignored the callback: the order was no longer open"
        : requested
          ? "Waiting for the callback to land on Base"
          : undefined,
  };

  const open: Stage = {
    key: "open",
    label: STAGE_LABEL.open,
    chain: "base",
    ev: f.opened,
    state: "done",
    detail: f.refunded ? (f.refunded.note ? "Refunded automatically by Reactive" : "Refunded to the order's owner") : "Funds locked on Base",
  };

  return { outcome, stages: [open, fill, validate, request, repay], refundableAt };
}
