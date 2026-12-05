# SNAPFILL

**Cross-chain intent settlement in seconds, verified by Reactive Network.**

Entry for the Reactive Omni Buildathon, track **Every Second Counts**.

**Demo video (2:48):** https://youtu.be/mtLn8hJaTsk · **Live app:** https://snapfill-five.vercel.app

In a cross-chain intent, the user locks funds on one chain and a solver pays them on another chain
first, then waits to be repaid. How long that wait lasts decides how much capital a solver has to keep
idle. ERC-7683 leaves the repayment check to each protocol: Across uses an optimistic oracle, UniswapX
uses off-chain attestations.

SNAPFILL makes the check a Reactive contract. It watches both chains, matches each fill against the
order it claims to fill, and pays the solver back on the origin chain through a Reactive callback. No
off-chain relayer, keeper or oracle is involved.

**Live demo: https://snapfill-five.vercel.app** (connect a wallet on Base Sepolia, open an order and watch each stage settle on-chain).

## What runs where

| Step | Who does it | Off-chain software? |
|---|---|---|
| Lock the user's funds | `OriginSettler` on Base Sepolia | No |
| Pay the user on Unichain | **A solver**: any market participant who wants the fee | Yes, the solver's own, as in every intent system |
| Check the fill matches an open order | `SnapfillReactive` on Reactive Lasna | **No** |
| Repay the solver on Base | Reactive's callback into `OriginSettler` | **No** |
| Refund an unfilled order | `SnapfillRefunder` on Lasna, on Reactive's timer, through `RefundRelay` (or anyone, by hand) | **No** |

The solver is a participant, not part of the protocol: anyone can fill any order, and `bot/` is just
the demo solver. Settlement, the part SNAPFILL replaces, has no relayer, keeper or oracle.

## Measured on testnet

**On-chain, the solver is repaid within 2 seconds of its fill: in all 90 benchmark orders, the repayment block on
Base Sepolia is at most 2 s after the fill block on Unichain Sepolia (77 within 1 s, median 1 s), by block
timestamp.** That gap is everything SNAPFILL adds: Reactive seeing the fill on Unichain, checking it on Lasna and
delivering the callback on Base. It is read from the chains, with no polling or wall clock involved; block
timestamps are whole seconds. Check any order with its transaction links in the reports below.

Wall clock, one order at a time: 20 real orders, one at a time, on 30 Nov 2026 ([full report with every transaction](docs/benchmarks/2026-11-30-20-orders-fast-solver.md)).
**20 of 20 settled.**

| Leg | Median | p90 | Min | Max |
|---|---|---|---|---|
| **Solver's fill confirmed on Unichain → solver repaid on Base** | **1.8 s** | **2.3 s** | 0.9 s | 2.6 s |
| Same, timed from just before the fill was sent | 2.3 s | 2.8 s | 1.4 s | 3.1 s |
| Solver's fill confirmed → Reactive settlement request on Lasna | 1.4 s | 1.9 s | 0.8 s | 2.4 s |
| Order confirmed on Base → filled on Unichain (our solver bot) | 0.55 s | 0.72 s | 0.49 s | 1.2 s |
| **Order sent → solver repaid (whole loop)** | **3.3 s** | **3.8 s** | 2.2 s | 4.5 s |

Times are wall clock on one machine, with events found by polling every 200 ms, so they are upper bounds.

An [earlier run of 20 orders](docs/benchmarks/2026-11-30-20-orders.md) with a slower first version of the
solver also settled 20 of 20 (fill → repaid median 2.1 s; whole loop median 11.1 s, almost all of it the
solver).

**Under load (2 Dec):** [50 orders sent in bursts of 5](docs/benchmarks/2026-12-02-50-orders-burst.md), five in
flight at once. **50 of 50 settled.** Fill confirmed → solver repaid: median 2.5 s, p90 3.0 s, slowest 3.5 s. Whole
loop: median 4.9 s, p90 6.9 s. By block timestamp, every repayment on Base landed within 2 s of its fill on Unichain.

## Time saved for solvers

The wait to be repaid decides how much capital a solver needs just to keep filling: capital tied up =
fill volume per hour × time waiting.

| | Wait for repayment | Capital tied up at $1M of fills per hour |
|---|---|---|
| Across today (largest intent bridge) | about 1.5 hours: relayer capital is locked "until bundle settlement (~1.5 hours)", per [Across's docs](https://docs.across.to/reference/actors-in-the-system); fills are bundled and the bundle passes an optimistic challenge window | about $1,500,000 |
| SNAPFILL on testnet | at most 2 s: in 90 of 90 benchmark orders, the repayment block on Base Sepolia was at most 2 s after the fill block on Unichain Sepolia | about $560 |

That is about 2,700 times sooner, and roughly $1.5M freed per $1M of hourly volume. The
[landing page](https://snapfill-five.vercel.app/#time-saved) has a calculator for your own volume and wait.
The comparison is not like for like: Across's wait buys protection from a dispute window on mainnet, while
SNAPFILL relies on Reactive Network verifying the events and settles before Unichain finality, on testnet.

## Check it yourself

Every claim above can be checked on-chain without trusting this repository:

1. **The solver is paid by Reactive, not by us.** Open any settlement transaction from the
   [benchmark report](docs/benchmarks/2026-11-30-20-orders-fast-solver.md). It was sent to Reactive's
   Base Sepolia callback proxy (`0x476F…3585`), and `settle()` only accepts calls from that proxy carrying
   our Reactive contract's address.
2. **Each repayment names the fill it paid for.** The `Settled` event on Base carries the transaction hash
   and block of the fill on Unichain, so every payout links back to a real fill.
3. **The Reactive step ran on Lasna.** Each run lists the Lasna transaction in which `SnapfillReactive`
   requested the settlement.
4. **The numbers come from raw data.** [`docs/benchmarks/raw/`](docs/benchmarks/raw/) has every timestamp and
   hash from every benchmark run; recompute the medians from `runs.json`
   (`python3 script/bench-data.py` rebuilds the Performance page's data from them).
5. **Unfilled orders come back.** An order no solver filled was refunded on Base Sepolia after its
   deadline and grace period: [`0x53e0…9a83`](https://sepolia.basescan.org/tx/0x53e01de4682f680ff683737293de9320d4148e82f27421e09e59e05524ac9a83).
6. **Reactive refunds them by itself.** Order `0x4e4f…0a06` (2 Dec) was opened so no solver would fill
   it, and nobody refunded it by hand. `SnapfillRefunder` tracked it
   ([`0xafff…be41`](https://lasna.reactscan.net/tx/0xafff53023fad020f390a18a0f6c471b7307f9bf41d697d70edef5d96602abe41)),
   its timer tick requested the refund about 8 minutes after the order became refundable
   ([`0x2209…5422`](https://lasna.reactscan.net/tx/0x2209d33f183cab7e9e8dc2dbb40e69075348f40c4fa1b4fba64f51fed6765422)),
   Reactive's callback proxy delivered it to `RefundRelay` on Base Sepolia, which returned the 5 sfUSD to
   the owner ([`0xc732…58bb`](https://sepolia.basescan.org/tx/0xc732778798a3b89651d3debc581a2c001b83a1fdd47cff3dad11e3040f3b58bb)),
   and it saw the `Refunded` event from Base one Lasna block later
   ([`0xd290…1340`](https://lasna.reactscan.net/tx/0xd290a00ce441aed1d7f93d82455c01ce27b96423c61e52d971c082eda1521340)).
   An order filled the same day was dropped from refund tracking the moment its fill arrived.
7. **The rules hold.** `forge test` runs 42 tests on Reactive's own Omni test harness: 22 for settlement
   (fills that must not pay, duplicates, out-of-order events, refunds) and 20 for automatic refunds.

## Run your own solver

Anyone can fill SNAPFILL orders and be repaid by Reactive; nothing needs our permission. With Node 20 or later:

```bash
git clone https://github.com/lahdlahd/snapfill.git && cd snapfill/bot && npm install
npm run keygen   # makes a fresh solver key in snapfill/.env (git-ignored, never printed) and shows its address
npm run solver   # waits for gas, mints its own test sfUSD on Unichain Sepolia, then fills new orders
```

Send a little Unichain Sepolia ETH to the address `keygen` shows; the solver starts as soon as it arrives.
Then open an order in the [live app](https://snapfill-five.vercel.app/app/create). Fills are first come,
first served: the hosted demo solver fills too, so yours wins the orders it reaches first. A lost race is
logged as "already filled by another solver" and costs only the gas of the reverted fill. Every order your
solver wins is repaid to it on Base Sepolia by Reactive's callback, and it appears on the
[Solvers page](https://snapfill-five.vercel.app/app/solvers) with its own record.

## Live deployment

| Contract | Chain | Address | Source |
|---|---|---|---|
| `SnapfillReactive` | Reactive Lasna (5318007) | [`0x6266733C48fD7F114F68eEeb2f063063a755bf21`](https://lasna.reactscan.net/address/0x6266733C48fD7F114F68eEeb2f063063a755bf21) | [Sourcify, exact match](https://repo.sourcify.dev/5318007/0x6266733C48fD7F114F68eEeb2f063063a755bf21) |
| `OriginSettler` | Base Sepolia (84532) | [`0x6ABdFd862F1d4Aa1eda1A71D8542c7a149194D0d`](https://sepolia.basescan.org/address/0x6ABdFd862F1d4Aa1eda1A71D8542c7a149194D0d) | [Sourcify, exact match](https://repo.sourcify.dev/84532/0x6ABdFd862F1d4Aa1eda1A71D8542c7a149194D0d) |
| `TestToken` (sfUSD) | Base Sepolia | [`0xfb5014a596f07392e44Cb210096eF52014dE17FF`](https://sepolia.basescan.org/address/0xfb5014a596f07392e44Cb210096eF52014dE17FF) | [Sourcify, exact match](https://repo.sourcify.dev/84532/0xfb5014a596f07392e44Cb210096eF52014dE17FF) |
| `DestinationSettler` | Unichain Sepolia (1301) | [`0xfb5014a596f07392e44Cb210096eF52014dE17FF`](https://sepolia.uniscan.xyz/address/0xfb5014a596f07392e44Cb210096eF52014dE17FF) | [Sourcify, exact match](https://repo.sourcify.dev/1301/0xfb5014a596f07392e44Cb210096eF52014dE17FF) |
| `TestToken` (sfUSD) | Unichain Sepolia | [`0x6266733C48fD7F114F68eEeb2f063063a755bf21`](https://sepolia.uniscan.xyz/address/0x6266733C48fD7F114F68eEeb2f063063a755bf21) | [Sourcify, exact match](https://repo.sourcify.dev/1301/0x6266733C48fD7F114F68eEeb2f063063a755bf21) |
| `SnapfillRefunder` (add-on, 2 Dec) | Reactive Lasna | [`0x18C22E9E10328116a02B0398dB0aAf3332CC75b3`](https://lasna.reactscan.net/address/0x18C22E9E10328116a02B0398dB0aAf3332CC75b3) | [Sourcify, exact match](https://repo.sourcify.dev/5318007/0x18C22E9E10328116a02B0398dB0aAf3332CC75b3) |
| `RefundRelay` (add-on, 2 Dec) | Base Sepolia | [`0x50D15D302e640A9aBe57D7c23f5a67d0a03B4692`](https://sepolia.basescan.org/address/0x50D15D302e640A9aBe57D7c23f5a67d0a03B4692) | [Sourcify, exact match](https://repo.sourcify.dev/84532/0x50D15D302e640A9aBe57D7c23f5a67d0a03B4692) |

All seven contracts are verified on Sourcify with an exact match of both creation and runtime bytecode
(1–2 Dec 2026).

Some addresses repeat across chains because the deployer wallet's nonce started at 0 on each chain.
The callback that pays the solver is delivered by Reactive's Base Sepolia callback proxy
`0x476F44b11F5C942c58f4c8E3d0300E5710743585`.

## How it works

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant O as OriginSettler<br/>(Base Sepolia)
    participant R as SnapfillReactive<br/>(Reactive Lasna)
    participant D as DestinationSettler<br/>(Unichain Sepolia)
    actor Solver
    User->>O: open(order): locks sfUSD
    O-->>R: Open(orderId) event
    Solver->>D: fill(order): pays the recipient
    D-->>R: Filled(orderId, repayTo) event
    Note over R: react(): same orderId, known chain and settler,<br/>not settled yet, then requestCallback(settle)
    R->>O: settle() via Reactive's callback proxy
    O->>Solver: releases the locked sfUSD
    Note over O: Settled(orderId, fill tx hash)
```

Steps 2 and 4 can arrive in either order: a fill seen before its order is held until the order appears.


| Contract | Chain | Role |
|---|---|---|
| `OriginSettler` | Base Sepolia (84532) | Locks the user's tokens, pays the solver on a verified callback, refunds unfilled orders |
| `DestinationSettler` | Unichain Sepolia (1301) | Solver pays the recipient here; records the fill |
| `SnapfillReactive` | Reactive Lasna (5318007) | Subscribes to `Open` and `Filled`, matches them, requests the settlement callback |
| `TestToken` (sfUSD) | both | Free testnet dollar token (6 decimals) for the demo |

### Why a fill cannot be faked or short-changed

- **The order ID is a hash of every order term**: chains, settlers, user, nonce, tokens, amounts,
  recipient and deadline. `DestinationSettler` recomputes it from the terms the solver actually
  honoured. A fill that pays less, pays someone else or uses the wrong chain gets a different ID,
  matches no order and is never repaid (`test_fillWithChangedTerms_neverPays`).
- **Only known contracts are heard.** The reactive contract subscribes to exactly one contract on each
  chain and checks chain ID, emitter and topic again in `react()`
  (`test_openFromUnknownContract_isIgnored`).
- **Only our reactive contract can pay out.** `settle()` requires the Base callback proxy as caller
  (`onlyServiceProvider`) and our reactive contract's address, which Reactive Network writes into the
  first argument (`onlyCallbackSender`) (`test_settle_rejects*`).
- **Paid at most once.** The reactive contract settles each order once and ignores repeated logs.
  `settle()` is idempotent, so a retried or late callback pays nothing
  (`test_duplicateFillLog_requestsOnce`, `test_originSettleIsIdempotent`, `test_retrySettlement_isSafe`).
- **Either chain can be seen first.** Reactive reads each chain independently. A fill that arrives
  before its order is held and settled as soon as the order appears
  (`test_fillSeenBeforeOpen_isHeldThenSettled`).
- **No stuck funds.** Fills are rejected after the deadline. After the deadline plus a grace period the
  user can take a refund, and a settlement that arrives later pays nothing
  (`test_refund_*`, `test_lateSettlementAfterRefund_paysNothing`).
- **`react()` never reverts on unexpected logs.** Reverts are still billed, so it returns early.

## Built on the official Reactive Omni stack

Everything below was checked against Reactive's own documentation and repositories on 30 Nov 2026.

| Piece | Version / value | Source |
|---|---|---|
| Contract library | `reactive-lib-omni` **v0.1.0** (`AbstractReactive`, `AbstractCallback`, `requestCallbackV_1_0`) | github.com/Reactive-Network/reactive-lib-omni |
| Test harness | `reactive-test-lib` (omni branch) with the real Omni `system-smart-contracts` | github.com/Reactive-Network/reactive-test-lib |
| Toolchain | Foundry, solc 0.8.29, `via_ir`, EVM `cancun` (as the test harness requires) | reactive-test-lib README |
| Reactive network | Lasna testnet, chain 5318007, system contract `0x8888…8888` | dev.reactive.network/reactive-mainnet |
| Base Sepolia callback proxy | `0x476F44b11F5C942c58f4c8E3d0300E5710743585` | dev.reactive.network/origins-and-destinations |
| Callback gas limit | 500,000 (the minimum is 100,000; the proxy keeps about 150,000 for its own accounting) | dev.reactive.network/debugging, `system-smart-contracts` defaults |

## Tests

```bash
forge test -vv
```

42 tests run on the real Omni system contract and callback proxies: 22 for the settlement loop and 20 for
automatic refunds (`test/Refunder.t.sol`, including Reactive's cron ticks). Both suites include one with
**real fee accounting** (`test_fullLoop_meteredFees`): the reactive contract pays for `react()` and the
origin settler pays for the callback from their own balances, ending with no debt.

## Live run (Base Sepolia → Lasna → Unichain Sepolia)

These steps run on Ubuntu, macOS or **WSL on Windows**.

### 1. Install

```bash
curl -L https://foundry.paradigm.xyz | bash && source ~/.bashrc && foundryup
git clone --recurse-submodules https://github.com/lahdlahd/snapfill && cd snapfill
forge test
```

### 2. Wallet and funds

Use a **new wallet used only for testnets**. Put its key in `.env` (copy `.env.example`). Never commit
or share `.env`.

| You need | Amount | How |
|---|---|---|
| Base Sepolia ETH | about 0.1 | any Base Sepolia faucet |
| Unichain Sepolia ETH | about 0.02 | any Unichain Sepolia faucet, or bridge Sepolia ETH |
| Lasna lREACT | about 5 | send 0.05 Base Sepolia ETH to the Lasna faucet (1 ETH → 100 lREACT), see below |

```bash
set -a; source .env; set +a
cast send --rpc-url $BASE_SEPOLIA_RPC --private-key $PRIVATE_KEY $LASNA_FAUCET_ON_BASE_SEPOLIA --value 0.05ether
cast balance --ether --rpc-url $LASNA_RPC $(cast wallet address --private-key $PRIVATE_KEY)
```

### 3. Deploy and run

```bash
./script/deploy.sh   # checks all three chain IDs first, then deploys and wires everything
./script/smoke.sh    # one real order: open -> fill -> Reactive -> settle, with every tx hash and timing
```

`smoke.sh` can be run again for more orders. Each run is appended to `deployments/runs.csv`.

### 4. Solver bot and latency benchmark

Needs Node 20 or newer.

```bash
cd bot && npm install
npm run solver              # a standalone solver: fills every new order it can, until Ctrl+C
npm run bench -- --runs 20  # opens 20 real orders one at a time and times every leg
npm run bench -- --runs 50 --burst 5   # 10 bursts of 5 orders sent back to back, in flight together
```

To keep a solver online for anyone using the live demo, host `bot/` on any always-on Node service.
It needs only one setting, `SOLVER_PRIVATE_KEY` (a key funded with Unichain Sepolia ETH); every other
setting defaults to the live deployment. On Railway: root directory `bot`, start command `npm start`.
It logs a status line every 10 minutes and backs off when an RPC rate-limits it.

Optional demo traffic: with `DEMO_ORDER_MINUTES=45` (never less than 10), the hosted solver also opens one
1 sfUSD order every 45 minutes from the same key, so anyone visiting the app finds a recent settlement to
inspect. These are real orders, settled by Reactive like any other; the app tags orders from the SNAPFILL
team's address as "demo". The key then also needs a little Base Sepolia ETH, and it mints its own test sfUSD.

With `--burst`, orders are sent in consecutive transactions without waiting, the solver fills them all,
and Reactive settles them independently. One watcher follows every order in flight, so the RPC load is
the same as for a single order.

The solver watches `Open` on Base Sepolia and fills on Unichain Sepolia. It checks each order first:
right settlers and tokens, enough time before the deadline, and it never pays out more than the order
locks. It does not repay itself. That is done by the Reactive contract.

It is built to react quickly:

- **One round trip to spot an order.** Every 150 ms it asks Base Sepolia for new `Open` logs and the
  block height in parallel. The log window overlaps the last 10 blocks, so a lagging RPC node cannot
  make it miss an order (orders are de-duplicated by ID).
- **One round trip to fill.** Fees are refreshed in the background, the gas limit is fixed and nonces
  are tracked locally, so a fill is a single `eth_sendRawTransaction`. There is no "already filled?"
  read first: the settler rejects a second fill.

The benchmark runs the solver in the same process and writes `runs.json`, `runs.csv` and `summary.md`
to `deployments/benchmarks/<time>/`. The summary reports, for each leg, the median, 90th percentile,
minimum and maximum, plus a link to every transaction:

| Leg | From | To |
|---|---|---|
| Reactive pickup | solver's fill confirmed (Unichain) | settlement requested (Lasna) |
| **Solver repaid** | solver's fill confirmed (Unichain) | `Settled` on Base Sepolia |
| Solver repaid, strict | just before the fill is sent | `Settled` on Base Sepolia |
| Solver speed | order confirmed (Base) | fill confirmed (Unichain) |
| Whole loop | order sent (Base) | `Settled` on Base Sepolia |

Times are measured on one clock. Events are found by polling every 200 ms, so each figure is an upper
bound. Optional settings in `.env`: `SOLVER_PRIVATE_KEY` and `SOLVER_REPAY_ADDRESS` (separate solver
wallet), `SOLVER_MIN_FEE_BPS`, `SOLVER_POLL_MS` (150), `SOLVER_FILL_GAS` (250000),
`SOLVER_OVERLAP_BLOCKS` (10), `BENCH_POLL_MS` (200). Public RPCs can rate-limit; a
private RPC URL in `.env` reduces that.

### 5. Dashboard

Live at **https://snapfill-five.vercel.app**, deployed by Vercel from `main` (root directory `app`).

`app/` is a Next.js static site: a landing page and an app with six pages (Overview, Create order, Live
orders, Activity, How it works, Performance). Anyone can open an order from their own browser wallet on
Base Sepolia and follow its five stages: order open, fill detected, Reactive validating, settlement
requested, solver repaid. Each stage links its transaction and is shown as done only once its event is
on-chain. Live orders lists every order from the last hour, read straight from the three chains.
Activity refunds unfilled orders and looks up any order by its ID or opening transaction. Performance
charts the benchmark from the raw run data.

**Settlement evidence** (`/app/order?id=…`) reads one order from all three chains and checks each hop
against the one before it: the order ID is recomputed from the order's terms; Reactive's `OrderSeen` on
Lasna names the Base transaction that opened the order; the fill on Unichain matches the terms;
`SettlementRequested` names that fill and its repayment address; the repayment on Base went through
Reactive's callback proxy carrying `SnapfillReactive`'s address, the only sender `OriginSettler` accepts;
and `Settled` names the same fill, solver and amount.

**Solvers** profiles every address that has filled an order: fills, settlement success rate, fill →
repaid and order → fill times, capital fronted, recovered and still locked, and capital turnover
(volume ÷ the most capital out at once). History since deployment comes from Blockscout's public index of
Base Sepolia and Unichain Sepolia, decoded in the browser with SNAPFILL's own ABI; the last hour is read
directly from the chains. With one solver so far, the page is a profile, not a ranking.

```bash
cd app && npm install
npm run dev      # http://localhost:3000
npm run build    # static site in app/out, no server and no secrets
```

The solver must be running (`npm run solver` in `bot/`) for orders opened in the dashboard to be filled.
Contract addresses default to the live deployment above and can be changed with `NEXT_PUBLIC_*`
variables (see `app/src/lib/config.ts`).

### 6. Health check, refund test and source verification

```bash
./script/status.sh    # funding, unpaid fees and wiring of the live deployment (read-only)
./script/refund.sh    # opens an order no solver will fill and refunds it after the deadline (about 17 min)
./script/verify.sh    # publishes all five contracts' source with Sourcify (no API key needed)
```

`verify.sh` uses Sourcify, the verifier Reactive's docs give for Lasna. If `ETHERSCAN_API_KEY` is set in
`.env`, it also verifies the Base Sepolia and Unichain Sepolia contracts on Basescan and Uniscan.

### 7. Automatic refunds (add-on)

Two extra contracts let Reactive refund unfilled orders by itself, with the deployed contracts left
untouched: `SnapfillRefunder` on Lasna tracks open orders and wakes on Reactive's `Cron1000` timer
(about every 17 minutes); `RefundRelay` on Base Sepolia receives its callback and calls the existing,
permissionless `OriginSettler.refund()`. Filled orders are never refunded automatically. The design,
security checks and the test for each are in [docs/auto-refunds.md](docs/auto-refunds.md).

```bash
./script/deploy-refunds.sh   # deploys and wires the two contracts (REFUNDER_FUNDING, RELAY_FUNDING)
./script/verify-refunds.sh   # Sourcify
./script/refund-auto.sh      # opens an order no solver fills and waits for Reactive to refund it
```

### If it stalls

```bash
set -a; source .env; source deployments/testnet.env; set +a
# What the reactive contract knows about the order (stage: 0 none, 1 opened, 2 fill held, 3 settling)
cast call --rpc-url $LASNA_RPC $REACTIVE "orders(bytes32)(uint8,address,uint256,uint256)" <ORDER_ID>
# Any unpaid fees block execution: both must be 0
cast call --rpc-url $LASNA_RPC 0x8888888888888888888888888888888888888888 "debt(address)(uint256)" $REACTIVE
cast call --rpc-url $BASE_SEPOLIA_RPC $BASE_SEPOLIA_CALLBACK_PROXY "debt(address)(uint256)" $ORIGIN_SETTLER
# Top up: the reactive contract (lREACT on Lasna) or the origin settler (ETH on Base Sepolia)
cast send --rpc-url $LASNA_RPC --private-key $PRIVATE_KEY 0x8888888888888888888888888888888888888888 "depositTo(address)" $REACTIVE --value 1ether
cast send --rpc-url $BASE_SEPOLIA_RPC --private-key $PRIVATE_KEY $BASE_SEPOLIA_CALLBACK_PROXY "depositTo(address)" $ORIGIN_SETTLER --value 0.01ether
# Re-send a settlement whose callback failed (safe: settle pays at most once)
cast send --rpc-url $LASNA_RPC --private-key $PRIVATE_KEY $REACTIVE "retrySettlement(bytes32)" <ORDER_ID>
```

The reactive contract's page on https://lasna.reactscan.net shows whether it is active and lists its
reactive transactions.

## Future work

- **Solver selection.** Let a user name a preferred solver for a short exclusive window, using the
  reputation data the Solvers page already computes. This needs new order fields in `OriginSettler`, so it
  waits for a redeploy.
- **Solver competition.** Today competition is first-valid-fill-wins: anyone can fill, and the
  destination settler rejects a second fill. Quotes or auctions before the fill (RFQ) are a different
  protocol and were left out on purpose rather than added in the last days of the event.

## Honest limits

- **Testnet only, test tokens only.** sfUSD has no value.
- **One direction** (Base Sepolia → Unichain Sepolia) and one origin/destination settler pair.
- **Acts before finality.** The reactive contract settles as soon as it sees the fill, as an intent
  solver would. A reorg on Unichain Sepolia after settlement is not handled. This is the trade-off for
  speed and is stated rather than hidden.
- **The demo solver is our own wallet.** Any account can fill. Competitive solver markets are out of
  scope.
- **Not ERC-7683 compliant.** SNAPFILL follows the same open → fill → settle flow but uses its own
  compact order format. ERC-7683 is still a draft.

## Licence

MIT
