#!/usr/bin/env bash
# Adds automatic refunds to the live deployment. Deploys two NEW contracts and touches nothing else:
#   1. SnapfillRefunder on Reactive Lasna (funded with REFUNDER_FUNDING lREACT)
#   2. RefundRelay on Base Sepolia (funded with RELAY_FUNDING ETH for callback fees)
#   3. SnapfillRefunder.configure(relay): subscribes to Open/Refunded on Base, Filled on Unichain and
#      Reactive's Cron1000 timer.
# The existing OriginSettler, DestinationSettler and SnapfillReactive are only read, never called.
# Writes deployments/auto-refund.env. Refuses to run twice unless FORCE=1.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; source deployments/testnet.env; set +a
: "${PRIVATE_KEY:?PRIVATE_KEY is empty in .env}"
REFUNDER_FUNDING=${REFUNDER_FUNDING:-3ether}
RELAY_FUNDING=${RELAY_FUNDING:-0.005ether}
OUT=deployments/auto-refund.env

if [[ -f $OUT && "${FORCE:-0}" != "1" ]]; then
  echo "$OUT already exists: automatic refunds are deployed. Set FORCE=1 to deploy a second copy." >&2; exit 1
fi

deploy() { # rpc contract [extra forge args...]
  local rpc=$1 contract=$2; shift 2
  local out addr
  out=$(forge create --broadcast --rpc-url "$rpc" --private-key "$PRIVATE_KEY" "$contract" "$@")
  addr=$(awk '/Deployed to:/ {print $3}' <<<"$out")
  if [[ -z "$addr" ]]; then echo "$out" >&2; echo "Deployment of $contract failed." >&2; exit 1; fi
  echo "$addr"
}

# Read the refund grace period from the live OriginSettler, so both always agree.
GRACE=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" 'REFUND_GRACE()(uint256)' | awk '{print $1}')
echo "Live OriginSettler $ORIGIN_SETTLER, refund grace $GRACE s"
forge build >/dev/null

echo "1/3 Lasna: SnapfillRefunder (funded with $REFUNDER_FUNDING lREACT)"
REFUNDER=$(deploy "$LASNA_RPC" src/SnapfillRefunder.sol:SnapfillRefunder --value "$REFUNDER_FUNDING" \
  --constructor-args "$BASE_SEPOLIA_CHAIN_ID" "$ORIGIN_SETTLER" "$UNICHAIN_SEPOLIA_CHAIN_ID" "$DEST_SETTLER" "$GRACE")
echo "  SnapfillRefunder: $REFUNDER"

echo "2/3 Base Sepolia: RefundRelay (funded with $RELAY_FUNDING ETH)"
RELAY=$(deploy "$BASE_SEPOLIA_RPC" src/RefundRelay.sol:RefundRelay --value "$RELAY_FUNDING" \
  --constructor-args "$BASE_SEPOLIA_CALLBACK_PROXY" "$REFUNDER" "$ORIGIN_SETTLER")
echo "  RefundRelay:      $RELAY"

echo "3/3 Lasna: configure (subscriptions + Cron1000)"
cast send --rpc-url "$LASNA_RPC" --private-key "$PRIVATE_KEY" "$REFUNDER" 'configure(address)' "$RELAY" >/dev/null
[[ "$(cast call --rpc-url "$LASNA_RPC" "$REFUNDER" 'relay()(address)')" == "$RELAY" ]] || { echo "configure did not take" >&2; exit 1; }
[[ "$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$RELAY" '_CALLBACK_SENDER()(address)')" == "$REFUNDER" ]] || { echo "relay does not name the refunder" >&2; exit 1; }
[[ "$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$RELAY" 'ORIGIN_SETTLER()(address)')" == "$ORIGIN_SETTLER" ]] || { echo "relay does not name OriginSettler" >&2; exit 1; }

cat > $OUT <<E2
REFUNDER=$REFUNDER
REFUND_RELAY=$RELAY
E2
echo "Saved $OUT. Wiring checked. Next: ./script/status.sh, ./script/verify-refunds.sh, ./script/refund-auto.sh"
