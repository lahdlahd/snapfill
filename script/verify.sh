#!/usr/bin/env bash
# Publishes the source code of all five deployed contracts with Sourcify, the verifier Reactive's docs
# use for Lasna. Sourcify needs no API key, and Blockscout-based explorers read it.
# If ETHERSCAN_API_KEY is set in .env, the Base Sepolia and Unichain Sepolia contracts are also verified
# on Basescan and Uniscan (one Etherscan API key covers both).
set -uo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; source deployments/testnet.env; set +a

forge build >/dev/null

sourcify() { # chainId address contract label
  printf '\n%s on chain %s (%s)\n' "$4" "$1" "$2"
  forge verify-contract --verifier sourcify --chain "$1" "$2" "$3" 2>&1 | tail -3
}
etherscan() { # chainId rpc address contract label
  printf '\n%s on chain %s via Etherscan\n' "$5" "$1"
  forge verify-contract --verifier etherscan --etherscan-api-key "$ETHERSCAN_API_KEY" --chain "$1" \
    --rpc-url "$2" --guess-constructor-args --watch "$3" "$4" 2>&1 | tail -3
}

sourcify "$LASNA_CHAIN_ID" "$REACTIVE" src/SnapfillReactive.sol:SnapfillReactive "SnapfillReactive"
sourcify "$BASE_SEPOLIA_CHAIN_ID" "$ORIGIN_SETTLER" src/OriginSettler.sol:OriginSettler "OriginSettler"
sourcify "$BASE_SEPOLIA_CHAIN_ID" "$BASE_TOKEN" src/TestToken.sol:TestToken "TestToken (Base Sepolia)"
sourcify "$UNICHAIN_SEPOLIA_CHAIN_ID" "$DEST_SETTLER" src/DestinationSettler.sol:DestinationSettler "DestinationSettler"
sourcify "$UNICHAIN_SEPOLIA_CHAIN_ID" "$UNI_TOKEN" src/TestToken.sol:TestToken "TestToken (Unichain Sepolia)"

if [[ -n "${ETHERSCAN_API_KEY:-}" ]]; then
  etherscan "$BASE_SEPOLIA_CHAIN_ID" "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER" src/OriginSettler.sol:OriginSettler "OriginSettler"
  etherscan "$BASE_SEPOLIA_CHAIN_ID" "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" src/TestToken.sol:TestToken "TestToken (Base Sepolia)"
  etherscan "$UNICHAIN_SEPOLIA_CHAIN_ID" "$UNICHAIN_SEPOLIA_RPC" "$DEST_SETTLER" src/DestinationSettler.sol:DestinationSettler "DestinationSettler"
  etherscan "$UNICHAIN_SEPOLIA_CHAIN_ID" "$UNICHAIN_SEPOLIA_RPC" "$UNI_TOKEN" src/TestToken.sol:TestToken "TestToken (Unichain Sepolia)"
else
  echo
  echo "ETHERSCAN_API_KEY not set: skipped Basescan/Uniscan (Sourcify verification above is enough)."
fi

echo
echo "Check them on Sourcify:"
for pair in "$LASNA_CHAIN_ID:$REACTIVE" "$BASE_SEPOLIA_CHAIN_ID:$ORIGIN_SETTLER" "$BASE_SEPOLIA_CHAIN_ID:$BASE_TOKEN" \
  "$UNICHAIN_SEPOLIA_CHAIN_ID:$DEST_SETTLER" "$UNICHAIN_SEPOLIA_CHAIN_ID:$UNI_TOKEN"; do
  echo "  https://repo.sourcify.dev/${pair%%:*}/${pair#*:}"
done
