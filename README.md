# Stellar Conquest — Full Orbit

A **persistent, on-chain 3D spiral galaxy strategy game** built with **Three.js** and **Stellar Soroban (Protocol 30 / Bell)** for **Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)**.

One single persistent universe runs continuously on the **Stellar Testnet blockchain** — **zero PeerJS, zero bots in the main galaxy**, and **every player action confirms through a wallet popup** before executing on-chain. An isolated **Practice vs AI Bots** mode is also included for solo testing without touching the shared Testnet contract.

---

## Live Stellar Testnet Deployment (Protocol 30 / Bell)

| Item | Value |
| :--- | :--- |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Contract ID** | `CDSHKWIN4ESQ4I2VEK2Z23NIC3FTKKV46HZ5QHEVWJKC3CYFKPCPZHA3` |
| **Stellar Lab** | https://lab.stellar.org/r/testnet/contract/CDSHKWIN4ESQ4I2VEK2Z23NIC3FTKKV46HZ5QHEVWJKC3CYFKPCPZHA3 |
| **Deployer Address** | `GBCJN7HMJDDAUABNSOVJDRKDK7MYR5XZM7EKI7JJG66THGHZTYRVB2RO` |
| **WASM Upload TX** | [`94bc6d1d…dc89`](https://stellar.expert/explorer/testnet/tx/94bc6d1d76c7af3e576bf79da443548f4ef24e108e0db9a19fb4f632619bdc89) |
| **Deploy TX** | [`80377c16…2b29`](https://stellar.expert/explorer/testnet/tx/80377c16784f4e15e888345357c139ba2d0b13f99fdfcc90a2ae2935291f2b29) |
| **Galaxy Init TX (42 Worlds)** | [`62921454…c8dd`](https://stellar.expert/explorer/testnet/tx/62921454621946990100286b72a71599cb47cd1403d47ade90a6c1409d79c8dd) |

---

## On-Chain Architecture & Honest Feature Scope

Every feature below is genuinely implemented in [`contracts/stellar-conquest/src/lib.rs`](contracts/stellar-conquest/src/lib.rs) and verified by Rust unit tests (`cargo test`):

1. **Ledger-Sequenced Real-Time Simulation (`env.ledger().sequence()`)** — All fleet transit times, planetary resource harvests, shipyard production, and battle resolutions are anchored to Stellar ledger numbers (`start_ledger` / `arrive_ledger`). The client interpolates smoothly in milliseconds between ledgers so fleets glide continuously across the 3D spiral galaxy.
2. **Idempotent Multi-Player Galaxy Joining (`join_galaxy`)** — Supports up to 42 concurrent commanders (one per unclaimed world). If a faction's default homeworld is already claimed, the contract automatically assigns an unclaimed outer planet. Calling `join_galaxy` again from an existing commander returns cleanly without granting extra free planets.
3. **Escrowed SHA-256 Commit–Reveal Stealth Fleets (`commit_stealth_fleet` / `reveal_stealth_fleet`)** — Players hide fleet strength from rivals in transit by committing `sha256(ships_u32_le || salt_32_bytes)` on-chain while **escrowing `escrow_ships` from their origin planet up front**. On arrival, clicking **`◈ Reveal`** proves the commitment on-chain (`1 <= ships <= escrow_ships`), launches the revealed assault, and refunds unused decoy ships (`escrow_ships - ships`) to the origin planet. *(Note: This uses standard SHA-256 commit–reveal, not ZK-SNARKs.)*
4. **In-Contract `$ASTRAL` Game Currency (`astral_balance` / `claim_astral_reward` / `spend_astral_boost`)** — New commanders start with `40 $ASTRAL` directly in their contract balance and earn additional claimable `$ASTRAL` from capturing planets and holding Core Relics. Players can claim rewards via the HUD **`Claim`** button and burn `25 $ASTRAL` for an instant +15 Vanguard ship drop. *(Note: `$ASTRAL` is an internal Soroban game balance ledger with `astral_balance` / `astral_transfer`, not a full SEP-41 wallet asset interface.)*
5. **On-Chain AI Admiral Doctrine (`set_admiral_doctrine` / `execute_doctrine_order`)** — Commanders sign once to store a policy-capped offline defense doctrine on Soroban (tactical posture, garrison scramble %, Alloy & `$ASTRAL` spending caps, expiry ledger, and delegated agent wallet). While offline, an autonomous agent (`pnpm agent`) can read the galaxy state and execute defensive orders strictly within the contract-enforced caps.
6. **Varial Wallet (`@stellar/varial-sdk` v7) + Instant Testnet Key** — Every on-chain gameplay action opens an explicit confirmation popup before signing and broadcasting to Stellar Testnet.

### What Is Client-Side vs On-Chain
- **On-Chain (Soroban Testnet)**: Planet ownership, garrison counts, upgrades, fleet launches & arrivals, SHA-256 stealth commit–reveal with ship escrow, battle settlement (`resolve_arrivals` + lazy settlement in `get_galaxy`), `$ASTRAL` balances, commander resource ledgers, and AI Admiral Doctrine caps.
- **Client-Side (Three.js)**: 3D spiral galaxy rendering (16 star systems, 42 orbiting worlds, 4 Black Holes), dedicated aerial **Planet Surface View** (`src/surface.ts`), sub-ledger visual interpolation, procedural Web Audio SFX, and the isolated **Practice vs AI Bots** sandbox mode.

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

## Autonomous AI Admiral CLI (`pnpm agent`)

```bash
# Inspect doctrine and defend any threatened world on-chain:
OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent

# Or test a safe policy-capped Aegis Shield upgrade on-chain:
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
