# Automatic refunds: design and security review

**Goal:** an order that no solver fills is refunded to its owner without anyone having to send the
refund, and without changing the contracts that are already deployed and verified.

## What was added, and what was not touched

| Contract | Chain | New? | Role |
|---|---|---|---|
| `OriginSettler` | Base Sepolia | unchanged | Holds the funds. `refund(orderId)` was already open to anyone and already enforces every rule. |
| `DestinationSettler` | Unichain Sepolia | unchanged | Rejects fills after the deadline and second fills. |
| `SnapfillReactive` | Lasna | unchanged | Settlement, exactly as before. |
| `SnapfillRefunder` | Lasna | **new** | Decides *when* to call `refund()`. |
| `RefundRelay` | Base Sepolia | **new** | Receives Reactive's callback and calls `refund()`. |

Two new contracts are needed because a Reactive callback overwrites the first argument of the call
with the requesting contract's address, and `refund(bytes32)` has no address argument to overwrite.
`RefundRelay.refundExpired(address, bytes32)` provides it and forwards to the unchanged `refund()`.

## Flow

1. `OriginSettler` emits `Open`. `SnapfillRefunder` records the order with
   `refundableAt = fillDeadline + REFUND_GRACE` (the grace is read from the live `OriginSettler` at
   deployment, so they always agree).
2. If `DestinationSettler` emits `Filled` for the order (from our origin), or `OriginSettler` emits
   `Refunded`, the order is closed and never refunded automatically.
3. Reactive's `Cron1000` tick (every 1000 Lasna blocks, about 17 minutes) wakes `SnapfillRefunder`.
   Every open order past `refundableAt + 60 s` gets one callback to `RefundRelay`.
4. `RefundRelay` calls `OriginSettler.refund()`, which checks status and time itself and pays the
   order's own user.

## Security checks

| Requirement | How it is met | Test |
|---|---|---|
| **Callback authorisation** | `refundExpired` has `onlyServiceProvider` (only Reactive's callback proxy) and `onlyCallbackSender` (the address Reactive stamps in must be `SnapfillRefunder`). Even `SnapfillReactive` is refused. | `test_relay_rejectsDirectCaller`, `test_relay_rejectsOtherReactiveContract` |
| **No new power over funds** | `RefundRelay` holds no tokens and calls only `refund()`, which anyone could already call. Funds can only go to the order's `user`. | `test_relay_cannotRefundEarly_orTwice` (relay balance stays 0) |
| **Expiry enforced on-chain** | `refund()` reverts before `fillDeadline + REFUND_GRACE`. The refunder waits 60 s more so the two chains' clocks cannot disagree. An early callback is caught and moves nothing. | `test_noRefundBeforeDeadlinePlusGracePlusMargin`, `test_relay_cannotRefundEarly_orTwice` |
| **Duplicate execution** | Per-order state `Pending → Requested → Closed`; a requested order is not asked again for 30 minutes; at most 3 attempts, then it is left for a manual refund. `refund()` itself refunds at most once. Duplicate `Open` logs are ignored. | `test_refundRequestedOnce_whileWaitingForConfirmation`, `test_retriesThenGivesUp_boundedCost`, `test_duplicateOpenLog_tracksOnce` |
| **Solver protection** | A filled order is never refunded automatically, even if its settlement callback is stuck (it stays settleable through `SnapfillReactive.retrySettlement`). Settled orders cannot be refunded at all. | `test_filledOrder_withStuckSettlement_isNotAutoRefunded`, `test_settledOrder_isNeverRefunded` |
| **Bounded cost per tick** | At most 100 queued orders examined and 10 refunds requested per tick; a cursor continues next tick. | `test_tickIsBounded_restNextTick`, `test_longQueue_scanIsBounded_cursorCoversAll` |
| **Callbacks never revert** | `RefundRelay` wraps `refund()` in `try/catch` and emits `RefundSkipped` (a reverting callback is still billed). `react()` returns early on unknown logs. | `test_relay_cannotRefundEarly_orTwice`, `test_refunder_ignoresOtherContractsAndChains` |
| **Cron funding** | Every tick is billed whether or not it does anything (about 84 a day). Both contracts pay their own fees and end with no debt under real metering. The owner can `pause()` the timer and `resume()` it; orders stay tracked. `status.sh` reports balance, debt, queue and whether the timer runs. | `test_meteredFees_refunderAndRelayPayTheirWay`, `test_pause_stopsTicks_resumeContinues` |
| **Owner powers** | `configure` once, `pause`/`resume`, `retryRefund`. None can move funds or refund early. | `test_owner_controls` |
| **Existing system unchanged** | No existing contract is modified or redeployed. The settlement tests run alongside with the new contracts deployed. | `test_settledOrder_isNeverRefunded`, `test_mixedQueue_onlyExpiredUnsettledRefunded`, plus the 22 original tests |

## Limits

- Only orders opened after `SnapfillRefunder` is deployed are tracked. Older orders can still be
  refunded by hand from the Activity page.
- A refund lands on the first `Cron1000` tick after it becomes due: up to about 17 minutes late.
- If the refunder runs out of lREACT or the relay out of ETH, automatic refunds stop until they are
  topped up; manual refunds keep working.
