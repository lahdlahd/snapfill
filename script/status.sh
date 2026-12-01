#!/usr/bin/env bash
# Health check for the live SNAPFILL deployment: funding, unpaid fees and wiring.
# Read-only: sends no transactions.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; source deployments/testnet.env; set +a

SYSTEM=0x8888888888888888888888888888888888888888
ok() { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad() { printf '  \033[31mFIX\033[0m  %s\n' "$*"; FAIL=1; }
FAIL=0

echo "SnapfillReactive on Lasna ($REACTIVE)"
RC_BAL=$(cast balance --ether --rpc-url "$LASNA_RPC" "$REACTIVE")
RC_DEBT=$(cast call --rpc-url "$LASNA_RPC" "$SYSTEM" 'debt(address)(uint256)' "$REACTIVE" | awk '{print $1}')
echo "       balance $RC_BAL lREACT (about 0.032 per order)"
[[ "$RC_DEBT" == "0" ]] && ok "no unpaid fees" || bad "unpaid fees: $RC_DEBT wei (top up with depositTo, see README)"
python3 -c "import sys; sys.exit(0 if float('$RC_BAL') >= 0.5 else 1)" && ok "enough lREACT for 15+ orders" || bad "low on lREACT: top up before the demo"
[[ "$(cast call --rpc-url "$LASNA_RPC" "$REACTIVE" 'originSettler()(address)')" == "$ORIGIN_SETTLER" ]] && ok "watches OriginSettler $ORIGIN_SETTLER" || bad "originSettler mismatch"
[[ "$(cast call --rpc-url "$LASNA_RPC" "$REACTIVE" 'destSettler()(address)')" == "$DEST_SETTLER" ]] && ok "watches DestinationSettler $DEST_SETTLER" || bad "destSettler mismatch"

echo "OriginSettler on Base Sepolia ($ORIGIN_SETTLER)"
OS_BAL=$(cast balance --ether --rpc-url "$BASE_SEPOLIA_RPC" "$ORIGIN_SETTLER")
OS_DEBT=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_SEPOLIA_CALLBACK_PROXY" 'debt(address)(uint256)' "$ORIGIN_SETTLER" | awk '{print $1}')
echo "       balance $OS_BAL ETH (pays for settlement callbacks)"
[[ "$OS_DEBT" == "0" ]] && ok "no unpaid callback fees" || bad "unpaid callback fees: $OS_DEBT wei"
python3 -c "import sys; sys.exit(0 if float('$OS_BAL') >= 0.002 else 1)" && ok "enough ETH for callbacks" || bad "low on ETH for callbacks"
LOCKED=$(cast call --rpc-url "$BASE_SEPOLIA_RPC" "$BASE_TOKEN" 'balanceOf(address)(uint256)' "$ORIGIN_SETTLER" | awk '{print $1}')
echo "       sfUSD locked in open orders: $(python3 -c "print($LOCKED/1e6)")"

ME=$(cast wallet address --private-key "$PRIVATE_KEY")
echo "Deployer / demo solver ($ME)"
echo "       Base Sepolia     $(cast balance --ether --rpc-url "$BASE_SEPOLIA_RPC" "$ME") ETH"
echo "       Unichain Sepolia $(cast balance --ether --rpc-url "$UNICHAIN_SEPOLIA_RPC" "$ME") ETH"
echo "       Lasna            $(cast balance --ether --rpc-url "$LASNA_RPC" "$ME") lREACT"
INV=$(cast call --rpc-url "$UNICHAIN_SEPOLIA_RPC" "$UNI_TOKEN" 'balanceOf(address)(uint256)' "$ME" | awk '{print $1}')
echo "       solver inventory on Unichain: $(python3 -c "print($INV/1e6)") sfUSD"

echo
[[ $FAIL == 0 ]] && echo "All checks passed." || { echo "Some checks need attention (marked FIX)."; exit 1; }
