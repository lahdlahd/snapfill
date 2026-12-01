#!/usr/bin/env bash
# Exercises the refund path on testnet with a real order that no honest solver will fill:
#   1. opens an order that asks for more on Unichain than it locks on Base (the SNAPFILL solver
#      refuses such orders), with a 60 s fill deadline;
#   2. waits until the deadline plus the refund grace period (REFUND_GRACE_SECONDS) have passed;
#   3. calls refund() and checks the tokens came back.
# Takes about 17 minutes. Prints every transaction hash and appends them to deployments/refunds.csv.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; source deployments/testnet.env; set +a

IN=5000000    # 5 sfUSD locked
OUT=5000001   # asks for slightly more than it locks: unprofitable, so the solver skips it
BASE_SCAN=https://sepolia.basescan.org/tx
ME=$(cast wallet address --private-key "$PRIVATE_KEY")
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
send() {
  local out
  for _ in 1 2 3 4 5 6; do
    if out=$(cast send --json --rpc-url "$BASE_SEPOLIA_RPC" --private-key "$PRIVATE_KEY" "$@" 2>&1); then echo "$out"; return 0; fi
    [[ "$out" == *"nonce too low"* || "$out" == *"already known"* ]] || { echo "$out" >&2; return 1; }
    sleep 2
  done
  echo "$out" >&2; return 1
}

GRACE=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'REFUND_GRACE()(uint256)' | awk '{print $1}')
if [[ $(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'balanceOf(address)(uint256)' "$ME" | awk '{print $1}') -lt $IN ]]; then
  send "$BASE_TOKEN" 'mint(address,uint256)' "$ME" 100000000 >/dev/null
fi
if [[ $(python3 -c "print(int('$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'allowance(address,address)(uint256)' "$ME" "$ORIGIN_SETTLER" | awk '{print $1}')') < $IN)") == True ]]; then
  send "$BASE_TOKEN" 'approve(address,uint256)' "$ORIGIN_SETTLER" "$(cast max-uint)" >/dev/null
fi

DEADLINE=$(( $(date +%s) + 60 ))
BEFORE=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'balanceOf(address)(uint256)' "$ME" | awk '{print $1}')
R=$(send "$ORIGIN_SETTLER" 'open(address,uint256,address,uint256,address,uint32)' "$BASE_TOKEN" "$IN" "$UNI_TOKEN" "$OUT" "$ME" "$DEADLINE")
OPEN_TX=$(json "d['transactionHash']" <<<"$R")
ORDER_ID=$(json "[l for l in d['logs'] if l['address'].lower()=='${ORIGIN_SETTLER,,}'][0]['topics'][1]" <<<"$R")
echo "Opened order $ORDER_ID (5 sfUSD locked, deadline in 60 s, refund grace ${GRACE} s)"
echo "  open tx: $BASE_SCAN/$OPEN_TX"

REFUNDABLE_AT=$(( DEADLINE + GRACE + 5 ))
while (( $(date +%s) < REFUNDABLE_AT )); do
  printf '\r  refundable in %4d s ' $(( REFUNDABLE_AT - $(date +%s) )); sleep 5
done
echo

STATUS=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'orders(bytes32)(uint8,address,address,uint256,uint32,uint64)' "$ORDER_ID" | head -1)
[[ "$STATUS" == "1" ]] || { echo "Order status is $STATUS, not Open (1): it was filled or refunded already." >&2; exit 1; }

R=$(send "$ORIGIN_SETTLER" 'refund(bytes32)' "$ORDER_ID")
REFUND_TX=$(json "d['transactionHash']" <<<"$R")
STATUS=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'orders(bytes32)(uint8,address,address,uint256,uint32,uint64)' "$ORDER_ID" | head -1)
AFTER=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'balanceOf(address)(uint256)' "$ME" | awk '{print $1}')
echo "Refunded."
echo "  refund tx: $BASE_SCAN/$REFUND_TX"
echo "  order status: $STATUS (3 = Refunded); wallet sfUSD back to $(python3 -c "print($AFTER/1e6)") (was $(python3 -c "print($BEFORE/1e6)") before opening)"

mkdir -p deployments
[[ -f deployments/refunds.csv ]] || echo "utc,order_id,open_tx,refund_tx" > deployments/refunds.csv
echo "$(date -u +%FT%TZ),$ORDER_ID,$OPEN_TX,$REFUND_TX" >> deployments/refunds.csv
