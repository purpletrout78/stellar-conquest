# Stellar Conquest — Full Orbit

A **real-time, point-and-click 3D galaxy strategy game** built with **Three.js** and **Stellar Soroban**, created for **Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)**.

Occupy 18 procedurally sculpted 3D worlds across three concentric orbital rings, harvest **Alloy**, **Crystals**, and **Astral Flux** every Stellar ledger, construct orbital infrastructure, and watch starship armadas fly across deep space in real time — synchronized directly to **Stellar's ledger sequence numbers**.

---

## Why Stellar? (2026 Mixtape Integration)

1. **Ledger-Sequence Real-Time Transit (`env.ledger().sequence()`)**
   Every fleet dispatch, planetary harvest, upgrade, and orbital battle is anchored to Stellar's block/ledger number (`start_ledger` → `arrive_ledger`). Because Stellar ledgers close every ~4–5 seconds, the Three.js client interpolates sub-ledger progress (`smoothLedger = ledger + elapsed / avgLedgerSec`) so every player watching sees fleets crossing space smoothly in real time.
2. **Smart-Account Session Delegation (`delegate_session`)**
   Web3 RTS games fail if players have to click a wallet popup for every fleet order. Our Soroban contract implements `delegate_session(owner, delegate, ttl_ledgers)`, allowing a main **Varial (formerly Freighter)** wallet to delegate game-scoped signing authority to an ephemeral browser session keypair for popup-free point-and-click command.
3. **Varial Wallet (`@stellar/varial-sdk` v7) + Instant Testnet Friendbot Onboarding**
   Players can connect **Varial** or click **Instant Testnet Session Key** to generate and auto-fund a real Stellar Testnet `G...` commander account (10,000 Testnet XLM) in one click.
4. **Autonomous AI Agent Commanders (`pnpm agent`)**
   Inspired by *"Agents got wallets"*, `tools/stellar-agent.ts` lets an autonomous CLI commander fund its own Stellar Testnet wallet, read live ledger state, and execute on-chain moves.

---

## How to Run

### Prerequisites
- **Node.js** `>= 20.19` and **pnpm** (`npm i -g pnpm`)
- *(Optional, for compiling & deploying the Soroban contract)* **Rust** + **Stellar CLI** (`stellar`)

### One-Command Demo Start

```bash
pnpm install
pnpm dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`), click **Launch Conquest**, and command your empire immediately!

### Controls
- **Left-click** a planet to select it and open its Planetary Command Dock.
- **Drag from your planet → any destination planet** (or **Right-click** a destination while selected, or click **Send Fleet**) to launch a fleet with a live 3D trajectory arc & **Ledger ETA** preview.
- **Hotkeys `1`–`6`**: Build **Extractor**, **Shipyard**, **Aegis Shield**, **Warp Gate**, **Fleet Surge (+12 ships)**, or **Astral Overdrive (+20 ships)**.
- **Hotkeys `Z / X / C / V`**: Set fleet dispatch percentage (`25% / 50% / 75% / 100%`).
- **Left-drag space / `WASD`**: Pan camera · **Right-drag / `Q E`**: Orbit camera · **Scroll**: Zoom · **`Space`**: Focus Homeworld.

---

## Deploying the Soroban Smart Contract to Stellar Testnet

The full Rust Soroban contract lives in `contracts/stellar-conquest/src/lib.rs` with unit tests in `contracts/stellar-conquest/src/test.rs`.

```bash
# 1. Run Soroban Rust unit tests (ledger-timed fleet transit, session delegation, combat)
cd contracts && cargo test

# 2. Build, deploy to Stellar Testnet, initialize the 18-planet galaxy, and save VITE_STELLAR_CONTRACT_ID to .env
./scripts/deploy-testnet.sh
```

Once deployed, restart `pnpm dev` (or paste the `C...` Contract ID inside the in-game **Stellar Wallet & Contract** modal).

---

## Verification & Testing

```bash
# Type-check and production bundle
pnpm build

# Headless deterministic simulation & multi-seed AI battle soak tests
pnpm test

# Live Stellar Testnet RPC connectivity check
pnpm testnet:verify

# Playwright GPU browser E2E test (start preview server in another terminal or pass URL)
pnpm preview --port 4173
pnpm e2e http://127.0.0.1:4173/
```

---

## Architecture & Transparency (What's Live vs Fallback)

- **Live Stellar Testnet Ledger Sync (`src/stellar.ts`)**: Polls `https://soroban-testnet.stellar.org` (`getLatestLedger()`) in real time and drives the galaxy's master ledger clock.
- **On-Chain Soroban Mode**: Active automatically whenever `VITE_STELLAR_CONTRACT_ID` is configured (or entered in the Wallet modal). Invokes `join_galaxy`, `delegate_session`, `dispatch_fleet`, `upgrade_planet`, and `get_galaxy`.
- **Zero-Setup Testnet Proof Mode**: Before deploying a custom contract ID, funding an Instant Testnet Session Key via Friendbot anchors fleet dispatches and upgrades as real verifiable Stellar Testnet transactions (`ManageData` + `Memo`) with clickable **Stellar.Expert Testnet** links right in the in-game Live Feed.
- **Offline / Local Ledger Fallback**: If the browser is offline (or during automated CI/E2E runs), the engine seamlessly falls back to a 4.0s-per-ledger local Stellar block emulator against 3 AI rival empires so gameplay never stalls.
- **Multiplayer PvP (`src/net.ts`)**: Uses PeerJS WebRTC rooms (`Host New Sector` / `Join Sector`) synchronized to the shared Stellar Testnet ledger clock.
