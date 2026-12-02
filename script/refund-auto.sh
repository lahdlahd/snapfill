#!/usr/bin/env bash
# Live test of automatic refunds. Opens an order no solver will fill (it asks for more than it locks),
# with a 60 s deadline, then only WATCHES: it sends no refund. Reactive's Cron1000 tick (~17 min) after
# the deadline + grace + 60 s makes SnapfillRefunder request the refund; RefundRelay executes it.
# Expect roughly 17 to 35 minutes. Prints the refund transaction and checks it came through
# Reactive's callback proxy. If the watch is interrupted, resume it with: ./script/refund-auto.sh <ORDER_ID>
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; source deployments/testnet.env; source deployments/auto-refund.env; set +a

IN=5000000; OUT=5000001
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
# Order status, retrying through short network drops (prints 1 = Open while the RPC is unreachable).
status() {
  local s
  for _ in 1 2 3 4 5 6; do
    if s=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'orders(bytes32)(uint8,address,address,uint256,uint32,uint64)' "$1" 2>/dev/null | head -1) && [[ -n "$s" ]]; then
      echo "$s"; return 0
    fi
    sleep 5
  done
  echo 1
}

GRACE=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'REFUND_GRACE()(uint256)' | awk '{print $1}')
if [[ $(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'balanceOf(address)(uint256)' "$ME" | awk '{print $1}') -lt $IN ]]; then
  send "$BASE_TOKEN" 'mint(address,uint256)' "$ME" 100000000 >/dev/null
fi
if [[ $(python3 -c "print(int('$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'allowance(address,address)(uint256)' "$ME" "$ORIGIN_SETTLER" | awk '{print $1}')') < $IN)") == True ]]; then
  send "$BASE_TOKEN" 'approve(address,uint256)' "$ORIGIN_SETTLER" "$(cast max-uint)" >/dev/null
fi

if [[ -n "${1:-}" ]]; then
  # Resume watching an order opened by an earlier run.
  ORDER_ID=$1
  DEADLINE=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'orders(bytes32)(uint8,address,address,uint256,uint32,uint64)' "$ORDER_ID" | sed -n 5p | awk '{print $1}')
  OPEN_TX=unknown
  echo "Watching order $ORDER_ID (deadline $(date -d @"$DEADLINE" +%T))."
else
DEADLINE=$(( $(date +%s) + 60 ))
R=$(send "$ORIGIN_SETTLER" 'open(address,uint256,address,uint256,address,uint32)' "$BASE_TOKEN" "$IN" "$UNI_TOKEN" "$OUT" "$ME" "$DEADLINE")
OPEN_TX=$(json "d['transactionHash']" <<<"$R")
ORDER_ID=$(json "[l for l in d['logs'] if l['address'].lower()=='${ORIGIN_SETTLER,,}'][0]['topics'][1]" <<<"$R")
echo "Opened order $ORDER_ID (deadline in 60 s, grace $GRACE s). Not refunding by hand."
echo "  open tx: $BASE_SCAN/$OPEN_TX"
sleep 15
TRACK=$(cast call --rpc-url "$LASNA_RPC" "$REFUNDER" 'tracks(bytes32)(uint8,uint32,uint32,uint8)' "$ORDER_ID" | head -1)
[[ "$TRACK" == "1" ]] && echo "  SnapfillRefunder is tracking it (state 1 = Pending)" || echo "  SnapfillRefunder state: $TRACK (expected 1; it may need a few more seconds)"
fi

DUE=$(( DEADLINE + GRACE + 60 ))
START=$(date +%s)
while [[ "$(status "$ORDER_ID")" == "1" ]]; do
  NOW=$(date +%s)
  if (( NOW < DUE )); then printf '\r  refundable in %4d s, then the next Cron1000 tick        ' $(( DUE - NOW ))
  else printf '\r  refundable; waiting for the next Cron1000 tick (%4d s so far)   ' $(( NOW - DUE )); fi
  (( NOW - START > 3600 )) && { echo; echo "No automatic refund after an hour. Check ./script/status.sh." >&2; exit 1; }
  sleep 10
done
echo
[[ "$(status "$ORDER_ID")" == "3" ]] || { echo "Order ended in status $(status "$ORDER_ID"), not Refunded." >&2; exit 1; }

# Find the Refunded event and check who delivered it.
FROM=$(( $(cast block-number --rpc-url "$BASE_SEPOLIA_RPC") - 20000 ))
REFUND_TX=$(cast logs --json --rpc-url "$BASE_SEPOLIA_RPC" --from-block "$FROM" --address "$ORIGIN_SETTLER" \
  'Refunded(bytes32,address,uint256)' "$ORDER_ID" | json "d[0]['transactionHash']")
TO=$(cast tx --rpc-url "$BASE_SEPOLIA_RPC" "$REFUND_TX" to)
echo "Refunded automatically."
echo "  refund tx: $BASE_SCAN/$REFUND_TX"
[[ "${TO,,}" == "${BASE_SEPOLIA_CALLBACK_PROXY,,}" ]] && echo "  delivered by Reactive's callback proxy ($TO): no one sent this refund by hand" \
  || echo "  WARNING: sent to $TO, not the callback proxy"
mkdir -p deployments
[[ -f deployments/auto-refunds.csv ]] || echo "utc,order_id,open_tx,refund_tx" > deployments/auto-refunds.csv
echo "$(date -u +%FT%TZ),$ORDER_ID,$OPEN_TX,$REFUND_TX" >> deployments/auto-refunds.csv
