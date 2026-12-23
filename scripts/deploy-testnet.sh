#!/usr/bin/env bash
set -euo pipefail

# Build, deploy, and initialize the Stellar Conquest Soroban smart contract on Stellar Testnet.
# Prerequisites: Rust toolchain (wasm32v1-none or wasm32-unknown-unknown) + Stellar CLI (`stellar`).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACT_DIR="$ROOT_DIR/contracts"
IDENTITY="${STELLAR_IDENTITY:-conquest-deployer}"
NETWORK="${STELLAR_NETWORK:-testnet}"

echo "==> [1/4] Building Stellar Conquest Soroban contract..."
cd "$CONTRACT_DIR"
stellar contract build

WASM_PATH="$CONTRACT_DIR/target/wasm32v1-none/release/stellar_conquest_contract.wasm"
if [ ! -f "$WASM_PATH" ]; then
  WASM_PATH="$CONTRACT_DIR/target/wasm32-unknown-unknown/release/stellar_conquest_contract.wasm"
fi

echo "==> [2/4] Ensuring Testnet deployer identity '$IDENTITY' is funded..."
if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
  stellar keys generate "$IDENTITY" --network "$NETWORK" --fund
else
  stellar keys fund "$IDENTITY" --network "$NETWORK" || true
fi
ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
echo "    Deployer address: $ADMIN_ADDR"

echo "==> [3/4] Deploying WASM to Stellar $NETWORK..."
CONTRACT_ID="$(stellar contract deploy \
  --wasm "$WASM_PATH" \
  --source "$IDENTITY" \
  --network "$NETWORK")"
echo "    Deployed Contract ID: $CONTRACT_ID"

echo "==> [4/4] Initializing Full Orbit 18-planet galaxy sector on-chain..."
node "$ROOT_DIR/scripts/init-galaxy.mjs" "$CONTRACT_ID" "$IDENTITY" "$NETWORK"

ENV_FILE="$ROOT_DIR/.env"
touch "$ENV_FILE"
if grep -q "^VITE_STELLAR_CONTRACT_ID=" "$ENV_FILE"; then
  sed -i "s|^VITE_STELLAR_CONTRACT_ID=.*|VITE_STELLAR_CONTRACT_ID=$CONTRACT_ID|" "$ENV_FILE"
else
  echo "VITE_STELLAR_CONTRACT_ID=$CONTRACT_ID" >> "$ENV_FILE"
fi

echo ""
echo "Stellar Conquest is live on Stellar Testnet!"
echo "  Contract ID : $CONTRACT_ID"
echo "  Explorer    : https://stellar.expert/explorer/testnet/contract/$CONTRACT_ID"
echo "  Saved to    : $ENV_FILE"
