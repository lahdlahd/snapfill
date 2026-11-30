#!/usr/bin/env bash
# Runs one real SNAPFILL order across three chains and times the Reactive leg:
#   1. open an order on Base Sepolia (locks sfUSD)
#   2. fill it on Unichain Sepolia (pays the recipient)
#   3. wait for SnapfillReactive on Lasna to request settlement
#   4. wait for the settlement callback to pay the solver on Base Sepolia
# Prints every transaction hash with explorer links and appends the timings to deployments/runs.csv.
# For this smoke test the deployer wallet plays user, recipient and solver.
set -euo pipefail
cd "$(dirname "$0")/.."

set -a; source .env; source deployments/testnet.env; set +a
: "${PRIVATE_KEY:?PRIVATE_KEY is empty in .env}"

IN_AMOUNT=${IN_AMOUNT:-25000000}    # 25 sfUSD locked on Base
OUT_AMOUNT=${OUT_AMOUNT:-24950000}  # 24.95 sfUSD delivered on Unichain (0.05 solver fee)
TIMEOUT_S=${TIMEOUT_S:-180}
POLL_S=${POLL_S:-0.25}

BASE_SCAN=https://sepolia.basescan.org/tx
UNI_SCAN=https://sepolia.uniscan.xyz/tx
LASNA_SCAN=https://lasna.reactscan.net/tx

now_ms() { date +%s%3N; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
# Public RPCs sit behind load balancers, so a transaction sent right after another can be given a stale
# nonce ("nonce too low"). Wait and retry a few times; any other error stops the script.
send() {
  local out
  for attempt in 1 2 3 4 5 6; do
    if out=$(cast send --json --rpc-url "$1" --private-key "$PRIVATE_KEY" "${@:2}" 2>&1); then
      echo "$out"; return 0
    fi
    if [[ "$out" == *"nonce too low"* || "$out" == *"replacement transaction underpriced"* || "$out" == *"already known"* ]]; then
      sleep 2; continue
    fi
    echo "$out" >&2; return 1
  done
  echo "$out" >&2; return 1
}
uint_call() { cast call --rpc-url "$1" "${@:2}" | awk '{print $1}'; }
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

ME=$(cast wallet address --private-key "$PRIVATE_KEY")
ORDER_TUPLE_T="(uint256,address,address,uint256,address,uint256,uint256,address,address,uint256,address,uint32)"

say "Setup: test tokens and approvals"
MAX=$(cast max-uint)
# Balance and allowance are checked separately, so a half-finished earlier setup is completed.
setup_token() { # rpc token spender min_amount label
  if [[ $(uint_call "$1" "$2" 'balanceOf(address)(uint256)' "$ME") -lt $4 ]]; then
    send "$1" "$2" 'mint(address,uint256)' "$ME" 1000000000 >/dev/null && echo "  minted 1,000 sfUSD on $5"
  fi
  if [[ $(python3 -c "print(int('$(uint_call "$1" "$2" 'allowance(address,address)(uint256)' "$ME" "$3")') < $4)") == True ]]; then
    send "$1" "$2" 'approve(address,uint256)' "$3" "$MAX" >/dev/null && echo "  approved settler on $5"
  fi
}
setup_token "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" "$ORIGIN_SETTLER" "$IN_AMOUNT" "Base Sepolia"
setup_token "$UNICHAIN_SEPOLIA_RPC" "$UNI_TOKEN" "$DEST_SETTLER" "$OUT_AMOUNT" "Unichain Sepolia"

LASNA_FROM=$(cast block-number --rpc-url "$LASNA_RPC")
BASE_FROM=$(cast block-number --rpc-url "$BASE_SEPOLIA_RPC")

say "1/4 Open order on Base Sepolia"
NONCE=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'nonces(address)(uint256)' "$ME" | awk '{print $1}')
DEADLINE=$(( $(date +%s) + 600 ))
OPEN_RCPT=$(send "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" \
  'open(address,uint256,address,uint256,address,uint32)' \
  "$BASE_TOKEN" "$IN_AMOUNT" "$UNI_TOKEN" "$OUT_AMOUNT" "$ME" "$DEADLINE")
OPEN_TX=$(json "d['transactionHash']" <<<"$OPEN_RCPT")
ORDER_ID=$(json "[l for l in d['logs'] if l['address'].lower()=='${ORIGIN_SETTLER,,}'][0]['topics'][1]" <<<"$OPEN_RCPT")
echo "  orderId: $ORDER_ID"
echo "  open tx: $BASE_SCAN/$OPEN_TX"

say "2/4 Fill on Unichain Sepolia (solver pays the recipient)"
ORDER="($BASE_SEPOLIA_CHAIN_ID,$ORIGIN_SETTLER,$ME,$NONCE,$BASE_TOKEN,$IN_AMOUNT,$UNICHAIN_SEPOLIA_CHAIN_ID,$DEST_SETTLER,$UNI_TOKEN,$OUT_AMOUNT,$ME,$DEADLINE)"
FILL_RCPT=$(send "$UNICHAIN_SEPOLIA_RPC" "$DEST_SETTLER" "fill($ORDER_TUPLE_T,address)" "$ORDER" "$ME")
T_FILL=$(now_ms)
FILL_TX=$(json "d['transactionHash']" <<<"$FILL_RCPT")
FILL_BLOCK=$(json "int(d['blockNumber'],16)" <<<"$FILL_RCPT")
FILL_ID=$(json "[l for l in d['logs'] if l['address'].lower()=='${DEST_SETTLER,,}'][0]['topics'][1]" <<<"$FILL_RCPT")
[[ "$FILL_ID" == "$ORDER_ID" ]] || { echo "Fill produced order ID $FILL_ID, expected $ORDER_ID" >&2; exit 1; }
echo "  fill tx: $UNI_SCAN/$FILL_TX"

say "3/4 + 4/4 Waiting for Reactive (Lasna) and the settlement callback (Base Sepolia)"
REACT_TX=""; SETTLE_TX=""; T_REACT=""; T_SETTLE=""
DEADLINE_MS=$(( T_FILL + TIMEOUT_S * 1000 ))
while [[ -z "$SETTLE_TX" ]]; do
  if [[ -z "$REACT_TX" ]]; then
    R=$(cast logs --json --rpc-url "$LASNA_RPC" --from-block "$LASNA_FROM" --address "$REACTIVE" \
      'SettlementRequested(bytes32,address,uint256)' "$ORDER_ID" 2>/dev/null || echo '[]')
    if [[ "$R" != "[]" ]]; then T_REACT=$(now_ms); REACT_TX=$(json "d[0]['transactionHash']" <<<"$R");
      echo "  reactive tx (Lasna): $LASNA_SCAN/$REACT_TX   (+$(( T_REACT - T_FILL )) ms after fill)"; fi
  fi
  S=$(cast logs --json --rpc-url "$BASE_SEPOLIA_RPC" --from-block "$BASE_FROM" --address "$ORIGIN_SETTLER" \
    'Settled(bytes32,address,uint256,uint256,bytes32,uint256,uint64)' "$ORDER_ID" 2>/dev/null || echo '[]')
  if [[ "$S" != "[]" ]]; then T_SETTLE=$(now_ms); SETTLE_TX=$(json "d[0]['transactionHash']" <<<"$S");
    SETTLE_BLOCK=$(json "int(d[0]['blockNumber'],16)" <<<"$S"); break; fi
  if (( $(now_ms) > DEADLINE_MS )); then
    echo "Timed out after ${TIMEOUT_S}s. Diagnose with the commands in README (Live run > If it stalls)." >&2
    echo "  orderId: $ORDER_ID  fill tx: $FILL_TX" >&2
    exit 1
  fi
  sleep "$POLL_S"
done
echo "  settle tx (Base):    $BASE_SCAN/$SETTLE_TX   (+$(( T_SETTLE - T_FILL )) ms after fill)"

FILL_TS=$(cast block --rpc-url "$UNICHAIN_SEPOLIA_RPC" "$FILL_BLOCK" --field timestamp)
SETTLE_TS=$(cast block --rpc-url "$BASE_SEPOLIA_RPC" "$SETTLE_BLOCK" --field timestamp)
PAID=$(json "int(d[0]['data'][2:66],16)" <<<"$S")
SOLVER="0x$(json "d[0]['topics'][2][26:]" <<<"$S")"

say "Result"
echo "  Solver $SOLVER repaid on Base: $PAID units (order locked $IN_AMOUNT)"
echo "  Fill -> settled (wall clock):     $(( T_SETTLE - T_FILL )) ms (polling every ${POLL_S}s, so up to that much later than reality)"
echo "  Fill -> settled (block times):    $(( SETTLE_TS - FILL_TS )) s (whole-second block timestamps)"

mkdir -p deployments
[[ -f deployments/runs.csv ]] || echo "utc,order_id,open_tx,fill_tx,reactive_tx,settle_tx,fill_to_reactive_ms,fill_to_settle_ms,fill_to_settle_block_s" > deployments/runs.csv
echo "$(date -u +%FT%TZ),$ORDER_ID,$OPEN_TX,$FILL_TX,$REACT_TX,$SETTLE_TX,$(( ${T_REACT:-$T_SETTLE} - T_FILL )),$(( T_SETTLE - T_FILL )),$(( SETTLE_TS - FILL_TS ))" >> deployments/runs.csv
echo "  Saved to deployments/runs.csv"
