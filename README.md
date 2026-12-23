# Stellar Conquest — Full Orbit

A **persistent, on-chain 3D spiral galaxy strategy game** built with **Three.js** and **Stellar Soroban (Protocol 30 / Bell)** for **Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)**.

One single persistent universe runs continuously on the **Stellar Testnet blockchain** — **zero PeerJS, zero bots in the main galaxy**, and **every player action confirms through a wallet popup** before executing on-chain. An isolated **Practice vs AI Bots** mode is also included for solo testing without touching the shared Testnet contract.

---

## Live Stellar Testnet Deployment (Protocol 30 / Bell)

| Item | Value |
| :--- | :--- |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Contract ID** | `CDMNQBZ6QN22TRG3A5G7MCZMJ2V3TNFMAJYL64WTWXVI6XEBU2X26MHE` |
| **Stellar Lab** | https://lab.stellar.org/r/testnet/contract/CDMNQBZ6QN22TRG3A5G7MCZMJ2V3TNFMAJYL64WTWXVI6XEBU2X26MHE |
| **Deployer Address** | `GBCJN7HMJDDAUABNSOVJDRKDK7MYR5XZM7EKI7JJG66THGHZTYRVB2RO` |
| **WASM Upload TX** | [`2e2dcbd3…7780`](https://stellar.expert/explorer/testnet/tx/2e2dcbd33640278421316df9860b538d40fdd232241120a8ff86eec2f0007780) |
| **Deploy TX** | [`250fc44c…1990`](https://stellar.expert/explorer/testnet/tx/250fc44cce03d6f96836297160a8171f7cfe78674f4d6c07e27882a13ad51990) |
| **Galaxy Init TX (42 Worlds, L#6404676)** | [`926b1520…c5d9`](https://stellar.expert/explorer/testnet/tx/926b1520b3a7036cffb917162d4510deffed6e4d0762bf43ca88b53519e5c5d9) |
| **Live AI Demo — `join_galaxy` TX** | [`3bcb3b1b…ffa3`](https://stellar.expert/explorer/testnet/tx/3bcb3b1b14e28508490664c5ec1647f5c10794cfa2e8c6d762382cfbfdb7ffa3) |
| **Live AI Demo — `set_admiral_doctrine` TX** | [`60920aad…4f7e`](https://stellar.expert/explorer/testnet/tx/60920aad6ca993688f42c814c043fc66275b9ba37ea4fdcf2b9e343472264f7e) |
| **Live AI Demo — Autonomous `execute_doctrine_order` TX (Expansionist: 17 ships P#10 → P#1)** | [`8c39bb9c…2353`](https://stellar.expert/explorer/testnet/tx/8c39bb9c25537ebd929f937dea6ed87683ca48edb878053f48c89c544a9b2353) |

---

## On-Chain Architecture & Honest Feature Scope

Every feature below is genuinely implemented in [`contracts/stellar-conquest/src/lib.rs`](contracts/stellar-conquest/src/lib.rs) and verified by Rust unit tests (`cargo test`):

1. **Ledger-Sequenced Real-Time Simulation (`env.ledger().sequence()`)** — All fleet transit times, planetary resource harvests, shipyard production, and battle resolutions are anchored to Stellar ledger numbers (`start_ledger` / `arrive_ledger`). The client interpolates smoothly in milliseconds between ledgers so fleets glide continuously across the 3D spiral galaxy.
2. **Idempotent Multi-Player Galaxy Joining (`join_galaxy`) & Nomad Mothership Re-entry (`rejoin_as_nomad`, `move_mothership`, `mothership_invade`, `attack_mothership`)** — Supports up to 42 planet-holding commanders (one per unclaimed world). If a faction's default homeworld is already claimed, the contract automatically assigns an unclaimed outer planet. Eliminated commanders (0 planets) or overflow players when all 42 worlds are occupied arrive in a movable, destructible **35-ship Nomad Mothership** that can traverse the galaxy (`move_mothership`), invade worlds (`mothership_invade`), and be engaged by rivals (`attack_mothership`), with a **12-ledger respawn cooldown** if destroyed. Calling `join_galaxy` again from an existing planet-holding commander returns cleanly without granting extra free planets.
3. **Escrowed SHA-256 Commit–Reveal Stealth Fleets (`commit_stealth_fleet` / `reveal_stealth_fleet`)** — Players hide fleet strength from rivals in transit by committing `sha256(ships_u32_le || salt_32_bytes)` on-chain while **escrowing `escrow_ships` from their origin planet up front**. On arrival, clicking **`◈ Reveal`** proves the commitment on-chain (`1 <= ships <= escrow_ships`), launches the revealed assault, and refunds unused decoy ships (`escrow_ships - ships`) to the origin planet. *(Note: This uses standard SHA-256 commit–reveal, not ZK-SNARKs.)*
4. **On-Chain `$ASTRAL` Game Currency (`astral_balance` / `claim_astral_reward` / `spend_astral_boost`)** — New commanders start with `40 $ASTRAL` directly in their contract balance and earn additional claimable `$ASTRAL` from capturing planets and holding Core Relics. Players can claim rewards via the HUD **`Claim`** button and burn `25 $ASTRAL` for an instant +15 Vanguard ship drop. *(Note: `$ASTRAL` is an internal Soroban game balance ledger with `astral_balance` / `astral_transfer`, not an external wallet token asset.)*
5. **On-Chain AI Admiral Doctrine (`set_admiral_doctrine` / `execute_doctrine_order`) + Cloud 24/7 Keeper & Optional LLM Brain** — Commanders sign once to store a policy-capped offline defense doctrine on Soroban (tactical posture — `Defensive`, `Expansionist`, `Relic Hunter`, or `Aggressive Raider` — plus garrison scramble %, a **10-ship planetary garrison floor**, cumulative **ship dispatch cap**, Alloy & `$ASTRAL` spending caps, expiry ledger, and delegated agent wallet). Players can choose between **3 Execution Modes** directly in the in-game AI Admiral modal: **Cloud 24/7 (Offline)** via the Vercel serverless keeper (`/api/admiral-keeper`), **Browser Tab** (zero-config local browser delegated key), or **External CLI** (`pnpm agent -- --watch`). Both `/api/admiral-keeper` and `pnpm agent` support an optional real **LLM Strategic Brain** (`GEMINI_API_KEY`) with a zero-config **Deterministic Engine** fallback, while Soroban enforces every guardrail on-chain.
6. **Soroban Persistent Storage & Contract-Enforced Authorization** — Galaxy, commander, fleet, Mothership, and doctrine entries use Soroban persistent storage with automatic TTL extension on writes, and every `execute_doctrine_order` call enforces `delegate_agent.require_auth()`, expiry ledger, posture rules, the 10-ship garrison floor, cumulative ship cap, and Alloy/`$ASTRAL` spending caps directly inside the contract.
7. **Varial Wallet (`@stellar/varial-sdk` v7) + Instant Testnet Key** — Every on-chain gameplay action opens an explicit confirmation popup before signing and broadcasting to Stellar Testnet.

### What Is Client-Side vs On-Chain
- **On-Chain (Soroban Testnet)**: Planet ownership, garrison counts, upgrades, fleet launches & arrivals, Nomad Mothership movement/invasion/destruction & 12-ledger respawn cooldown, SHA-256 stealth commit–reveal with ship escrow, battle settlement (`resolve_arrivals` + lazy settlement in `get_galaxy`), `$ASTRAL` balances, commander resource ledgers, and AI Admiral Doctrine guardrails.
- **Client-Side (Three.js)**: 3D spiral galaxy rendering (16 star systems, 42 orbiting worlds, 4 Black Holes), dedicated aerial **Planet Surface View** (`src/surface.ts`), sub-ledger visual interpolation, procedural Web Audio SFX, and the isolated **Practice vs AI Bots** sandbox mode.

---

## Who It's For & Why Stellar

- **Who It's For**: Fans of persistent 4X / grand-strategy browser games (like *Neptune's Pride* or *OGame*), on-chain game builders, and Stellar developers who want a real-time multiplayer universe where every fleet, battle, and automated defense order is verifiable.
- **Why Stellar & Soroban**: Centralized strategy servers can silently alter drop rates, roll back battles, or let bots act without accountability. On Soroban, every planet capture, SHA-256 stealth commitment, and battle resolution is settled deterministically against Stellar ledger clocks, and players can delegate offline defense to an autonomous, policy-constrained strategy agent whose posture, scramble %, spending caps, and expiry ledger are enforced directly by the smart contract.

---

## How to Run

```bash
pnpm install
pnpm dev
```

Open the local URL printed by Vite (typically `http://localhost:5173`):
1. Click **Stellar Wallet & Contract** to connect **Varial** (or click **Generate & Fund Instant Testnet Key** via Friendbot).
2. Click **Enter Persistent Galaxy** to claim an unclaimed world on Stellar Testnet, or **Practice vs AI Bots** for an isolated local match.

### Controls
- **Left-click** planet: Select & inspect resources/yields.
- **Drag planet → target** (or Right-click target / **Send Fleet**): Dispatch fleet with live **Ledger ETA** and **Black Hole Hazard** preview.
- **Explore Planet**: Send fast scout fleet to survey unclaimed worlds for bonus resources & `$ASTRAL`.
- **Stealth Ambush**: Commit a cloaked SHA-256 fleet with escrowed decoy ships, then click **`◈ Reveal`** on arrival.
- **`Claim` / `$ASTRAL Drop`**: Claim earned `$ASTRAL` rewards or burn `25 $ASTRAL` for +15 Vanguard ships.
- **AI Admiral**: Arm your on-chain offline defense doctrine with hard Alloy / `$ASTRAL` caps.
- **Double-click planet / Surface View / Scroll all the way in**: Land on the planet's aerial surface vista looking up at its parent Sun (`WASD` to fly around, mouse drag to look around).
- **`1`–`6`**: Upgrade **Extractor**, **Shipyard**, **Aegis Shield**, **Warp Gate**, **Fleet Surge (+12)**, or **Overdrive (+20)**.
- **`WASD` / Left-drag**: Pan · **Right-drag / `Q E`**: Orbit · **Scroll**: Zoom · **`Space`**: Homeworld.

---

## Cloud 24/7 AI Admiral Keeper on Vercel (`/api/admiral-keeper`)

Deploy to Vercel to enable **zero-CLI 24/7 offline AI Admiral execution** (`vercel.json` + `api/admiral-keeper.ts`):

1. Generate a fresh Stellar Testnet keypair (e.g., `node -e "import('@stellar/stellar-sdk').then(({Keypair})=>{const k=Keypair.random();console.log('VITE_KEEPER_PUBLIC_KEY='+k.publicKey()+'\nKEEPER_SECRET='+k.secret())})"`). The keeper auto-funds itself via Testnet Friendbot on first invocation.
2. Add these Environment Variables in your **Vercel Project Settings**:
   - `KEEPER_SECRET` — Server-only Stellar Testnet `S...` secret key used by `/api/admiral-keeper` to sign delegated `execute_doctrine_order` transactions.
   - `VITE_KEEPER_PUBLIC_KEY` — Matching Stellar `G...` public key so the frontend defaults the **AI Admiral → Execution Mode** selector to **Cloud 24/7 (Offline)**.
   - `GEMINI_API_KEY` *(optional)* — Enables Gemini (`gemini-2.5-flash`) tactical decision-making inside `/api/admiral-keeper` (falls back to the zero-config deterministic posture engine if unset or rejected by Soroban guardrails).
3. `vercel.json` configures a daily Vercel Hobby Cron (`0 0 * * *`) on `/api/admiral-keeper`, and active Persistent/Spectator clients gently ping `/api/admiral-keeper` every 45s so offline commanders' AI Admirals execute continuously for free on Vercel Hobby.

---

## Autonomous AI Admiral CLI (`pnpm agent`)

An autonomous, policy-constrained strategy agent operating through Stellar delegated authorization.

- **Real LLM Strategic Brain (`GEMINI_API_KEY` / `OPENAI_API_KEY`)**: Set `GEMINI_API_KEY` (uses `gemini-2.5-flash`) or `OPENAI_API_KEY` (uses `OPENAI_MODEL`, default `gpt-4o-mini`) to let an LLM inspect a compact live Soroban tactical briefing and choose `dispatch`, `astral_drop`, `upgrade_shield`, or `hold` with a 1-sentence tactical rationale. Even if the LLM hallucinates an illegal order, **Soroban enforces posture permissions, a 10-ship planetary garrison floor, cumulative ship cap, and Alloy / `$ASTRAL` spending limits on-chain**—rejecting out-of-policy transactions and safely falling back.
- **Zero-Config Deterministic Fallback**: With no API key set, `pnpm agent` automatically runs the **Deterministic Engine** across all 4 contract-enforced postures (`Defensive`, `Expansionist`, `Relic Hunter`, `Aggressive Raider`) with zero external dependencies.

```bash
# Zero-config Deterministic Engine (no API keys required):
OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent

# Real LLM Strategic Brain (Gemini or OpenAI) with Soroban on-chain guardrails:
GEMINI_API_KEY=... OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent
OPENAI_API_KEY=... OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent

# Continuous autonomous watch mode (polls ledgers every 12s & executes signed orders):
OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --watch

# Test a safe policy-capped Aegis Shield upgrade on-chain:
OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --demo
```

---

## Verification & Tests

```bash
# 1. Soroban Rust unit tests (idempotent join, auto-assigned worlds, stealth escrow anti-cheat, AI Admiral caps)
cd contracts && cargo test

# 2. Frontend TypeScript check + production bundle
pnpm build

# 3. Deterministic simulation, black hole hazards, SHA-256 commit-reveal & economy tests
pnpm test

# 4. Live Stellar Testnet RPC check
pnpm testnet:verify
```
