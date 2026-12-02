#!/usr/bin/env bash
# Publishes the source of SnapfillRefunder (Lasna) and RefundRelay (Base Sepolia) with Sourcify.
set -uo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; source deployments/testnet.env; source deployments/auto-refund.env; set +a
forge build >/dev/null
for item in "$LASNA_CHAIN_ID $REFUNDER src/SnapfillRefunder.sol:SnapfillRefunder SnapfillRefunder" \
            "$BASE_SEPOLIA_CHAIN_ID $REFUND_RELAY src/RefundRelay.sol:RefundRelay RefundRelay"; do
  set -- $item
  printf '\n%s on chain %s (%s)\n' "$4" "$1" "$2"
  forge verify-contract --verifier sourcify --chain "$1" "$2" "$3" 2>&1 | tail -3
done
echo
echo "  https://repo.sourcify.dev/$LASNA_CHAIN_ID/$REFUNDER"
echo "  https://repo.sourcify.dev/$BASE_SEPOLIA_CHAIN_ID/$REFUND_RELAY"
