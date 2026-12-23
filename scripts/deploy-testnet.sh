#!/usr/bin/env bash
set -euo pipefail

# One-command build, deploy, and initialization for the persistent Stellar Conquest Soroban contract.
# Uses the pre-funded deployer account in `.stellar-deployer.env` if present (10,000 Testnet XLM).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACT_DIR="$ROOT_DIR/contracts"
IDENTITY="${STELLAR_IDENTITY:-conquest-deployer}"
NETWORK="${STELLAR_NETWORK:-testnet}"

if ! command -v stellar >/dev/null 2>&1; then
  echo "ERROR: 'stellar' CLI is not installed yet."
  echo "Install Rust + wasm target + Stellar CLI with:"
  echo "  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
  echo "  rustup target add wasm32v1-none"
  echo "  cargo install --locked stellar-cli"
  exit 1
fi

echo "==> [1/4] Building Stellar Conquest Soroban contract..."
cd "$CONTRACT_DIR"
stellar contract build

WASM_PATH="$CONTRACT_DIR/target/wasm32v1-none/release/stellar_conquest_contract.wasm"
if [ ! -f "$WASM_PATH" ]; then
  WASM_PATH="$CONTRACT_DIR/target/wasm32-unknown-unknown/release/stellar_conquest_contract.wasm"
fi

echo "==> [2/4] Loading funded Testnet deployer identity '$IDENTITY'..."
if [ -f "$ROOT_DIR/.stellar-deployer.env" ]; then
  # shellcheck disable=SC1090
  source "$ROOT_DIR/.stellar-deployer.env"
  if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
    STELLAR_SECRET_KEY="$DEPLOYER_SECRET" stellar keys add "$IDENTITY" --secret-key || true
  fi
fi
if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
  stellar keys generate "$IDENTITY" --network "$NETWORK" --fund
fi
ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
echo "    Deployer address: $ADMIN_ADDR"

echo "==> [3/4] Deploying WASM to Stellar $NETWORK..."
CONTRACT_ID="$(stellar contract deploy \
  --wasm "$WASM_PATH" \
  --source "$IDENTITY" \
  --network "$NETWORK")"
echo "    Deployed Contract ID: $CONTRACT_ID"

echo "==> [4/4] Initializing single persistent multi-sun spiral galaxy on-chain..."
node "$ROOT_DIR/scripts/init-galaxy.mjs" "$CONTRACT_ID" "$IDENTITY" "$NETWORK"

ENV_FILE="$ROOT_DIR/.env"
touch "$ENV_FILE"
if grep -q "^VITE_STELLAR_CONTRACT_ID=" "$ENV_FILE"; then
  sed -i "s|^VITE_STELLAR_CONTRACT_ID=.*|VITE_STELLAR_CONTRACT_ID=$CONTRACT_ID|" "$ENV_FILE"
else
  echo "VITE_STELLAR_CONTRACT_ID=$CONTRACT_ID" >> "$ENV_FILE"
fi

echo ""
echo "Persistent Stellar Conquest is LIVE on Stellar Testnet!"
echo "  Contract ID : $CONTRACT_ID"
echo "  Explorer    : https://stellar.expert/explorer/testnet/contract/$CONTRACT_ID"
echo "  Saved to    : $ENV_FILE"
echo "Restart 'pnpm dev' and click 'Enter Persistent Galaxy'!"
