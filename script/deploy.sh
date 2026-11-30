#!/usr/bin/env bash
# Deploys SNAPFILL to Unichain Sepolia, Reactive Lasna and Base Sepolia, then wires them together.
# Order matters: destination -> reactive -> origin (needs both) -> reactive.configure(origin, dest).
# Writes all addresses to deployments/testnet.env and deployments/testnet.json.
set -euo pipefail
cd "$(dirname "$0")/.."

set -a; source .env; set +a
: "${PRIVATE_KEY:?PRIVATE_KEY is empty in .env}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

check_chain() { # rpc expected name
  local got
  got=$(cast chain-id --rpc-url "$1")
  if [[ "$got" != "$2" ]]; then echo "RPC $1 returned chain $got, expected $2 ($3). Stopping." >&2; exit 1; fi
  echo "  $3: chain $got OK"
}

deploy() { # rpc contract [extra forge args...]
  local rpc=$1 contract=$2; shift 2
  local out addr
  out=$(forge create --broadcast --rpc-url "$rpc" --private-key "$PRIVATE_KEY" "$contract" "$@")
  addr=$(awk '/Deployed to:/ {print $3}' <<<"$out")
  if [[ -z "$addr" ]]; then echo "$out" >&2; echo "Deployment of $contract failed." >&2; exit 1; fi
  echo "$addr"
}

DEPLOYER=$(cast wallet address --private-key "$PRIVATE_KEY")

say "Preflight"
check_chain "$BASE_SEPOLIA_RPC" "$BASE_SEPOLIA_CHAIN_ID" "Base Sepolia"
check_chain "$UNICHAIN_SEPOLIA_RPC" "$UNICHAIN_SEPOLIA_CHAIN_ID" "Unichain Sepolia"
check_chain "$LASNA_RPC" "$LASNA_CHAIN_ID" "Reactive Lasna"
echo "  Deployer: $DEPLOYER"
for pair in "Base Sepolia:$BASE_SEPOLIA_RPC" "Unichain Sepolia:$UNICHAIN_SEPOLIA_RPC" "Lasna:$LASNA_RPC"; do
  echo "  ${pair%%:*} balance: $(cast balance --ether --rpc-url "${pair#*:}" "$DEPLOYER")"
done

forge build

say "1/5 Unichain Sepolia: TestToken + DestinationSettler"
UNI_TOKEN=$(deploy "$UNICHAIN_SEPOLIA_RPC" src/TestToken.sol:TestToken)
echo "  TestToken:          $UNI_TOKEN"
DEST_SETTLER=$(deploy "$UNICHAIN_SEPOLIA_RPC" src/DestinationSettler.sol:DestinationSettler)
echo "  DestinationSettler: $DEST_SETTLER"

say "2/5 Reactive Lasna: SnapfillReactive (funded with $REACTIVE_FUNDING lREACT)"
REACTIVE=$(deploy "$LASNA_RPC" src/SnapfillReactive.sol:SnapfillReactive \
  --value "$REACTIVE_FUNDING" \
  --constructor-args "$BASE_SEPOLIA_CHAIN_ID" "$UNICHAIN_SEPOLIA_CHAIN_ID")
echo "  SnapfillReactive:   $REACTIVE"

say "3/5 Base Sepolia: TestToken + OriginSettler (funded with $ORIGIN_CALLBACK_FUNDING ETH for callbacks)"
BASE_TOKEN=$(deploy "$BASE_SEPOLIA_RPC" src/TestToken.sol:TestToken)
echo "  TestToken:          $BASE_TOKEN"
ORIGIN_SETTLER=$(deploy "$BASE_SEPOLIA_RPC" src/OriginSettler.sol:OriginSettler \
  --value "$ORIGIN_CALLBACK_FUNDING" \
  --constructor-args "$BASE_SEPOLIA_CALLBACK_PROXY" "$REACTIVE" "$UNICHAIN_SEPOLIA_CHAIN_ID" "$DEST_SETTLER" "$REFUND_GRACE_SECONDS")
echo "  OriginSettler:      $ORIGIN_SETTLER"

say "4/5 Reactive Lasna: configure subscriptions"
cast send --rpc-url "$LASNA_RPC" --private-key "$PRIVATE_KEY" "$REACTIVE" \
  "configure(address,address)" "$ORIGIN_SETTLER" "$DEST_SETTLER" >/dev/null
echo "  originSettler on reactive: $(cast call --rpc-url "$LASNA_RPC" "$REACTIVE" 'originSettler()(address)')"
echo "  destSettler on reactive:   $(cast call --rpc-url "$LASNA_RPC" "$REACTIVE" 'destSettler()(address)')"

say "5/5 Saving deployments/testnet.env and deployments/testnet.json"
mkdir -p deployments
cat > deployments/testnet.env <<EOF
DEPLOYER=$DEPLOYER
BASE_TOKEN=$BASE_TOKEN
ORIGIN_SETTLER=$ORIGIN_SETTLER
UNI_TOKEN=$UNI_TOKEN
DEST_SETTLER=$DEST_SETTLER
REACTIVE=$REACTIVE
EOF
cat > deployments/testnet.json <<EOF
{
  "deployer": "$DEPLOYER",
  "baseSepolia": { "chainId": $BASE_SEPOLIA_CHAIN_ID, "testToken": "$BASE_TOKEN", "originSettler": "$ORIGIN_SETTLER", "callbackProxy": "$BASE_SEPOLIA_CALLBACK_PROXY" },
  "unichainSepolia": { "chainId": $UNICHAIN_SEPOLIA_CHAIN_ID, "testToken": "$UNI_TOKEN", "destinationSettler": "$DEST_SETTLER" },
  "lasna": { "chainId": $LASNA_CHAIN_ID, "snapfillReactive": "$REACTIVE" }
}
EOF
cat deployments/testnet.json
say "Done. Next: ./script/smoke.sh"
