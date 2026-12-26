# Stellar Conquest — Full Orbit

A **persistent, on-chain 3D spiral galaxy strategy game** built with **Three.js** and **Stellar Soroban (Protocol 30 / Bell)** for **Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)**.

One single persistent universe runs continuously on the **Stellar Testnet blockchain** — **zero PeerJS, zero bots in the main galaxy**, and **every player action confirms through a wallet popup** before executing on-chain. An isolated **Practice vs AI Bots** mode is also included for solo testing without touching the shared Testnet contract.

---

## Live Stellar Testnet Deployment (Protocol 30 / Bell)

| Item | Value |
| :--- | :--- |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Contract ID** | `CAER37GSHOQSLGTX6KVJG24IFRUYWYW7N5I6W52ADRGNQDRQ72FMYQOD` |
| **Stellar Lab** | https://lab.stellar.org/r/testnet/contract/CAER37GSHOQSLGTX6KVJG24IFRUYWYW7N5I6W52ADRGNQDRQ72FMYQOD |
| **Deployer Address** | `GBCJN7HMJDDAUABNSOVJDRKDK7MYR5XZM7EKI7JJG66THGHZTYRVB2RO` |
| **WASM Upload TX** | [`63f4ee5a…92e8`](https://stellar.expert/explorer/testnet/tx/63f4ee5ad70b71cfca4745cba0643b69efc868197a2238739526652d937992e8) |
| **Deploy TX** | [`872ace2f…bff7`](https://stellar.expert/explorer/testnet/tx/872ace2fda65f660cfae8cbcecc9e9e8228fac90612c4535004a8fdc5ff3bff7) |
| **Galaxy Init TX (42 Worlds, L#6412867)** | [`132dc3aa…4162`](https://stellar.expert/explorer/testnet/tx/132dc3aa308d4cc3fcd5f319bdc76495587a3643c1204259b42b201fe08d4162) |

---

## On-Chain Architecture & Honest Feature Scope

Every feature below is genuinely implemented in [`contracts/stellar-conquest/src/lib.rs`](contracts/stellar-conquest/src/lib.rs) and verified by Rust unit tests (`cargo test`):

1. **Ledger-Sequenced Real-Time Simulation (`env.ledger().sequence()`), Fleet Recall (`cancel_fleet`) & First-Person Ship Bridge View** — All fleet transit times (`4–28` ledgers, sped up by Warp Gates and Scouts), planetary resource harvests, shipyard production, and battle resolutions are anchored to Stellar ledger numbers (`start_ledger` / `arrive_ledger`), with live orbital distance previews. Players can click any in-flight fleet to ride inside its **3D First-Person Commander Bridge Cockpit** with look-around drag and warp streaks, and call `cancel_fleet` on-chain to recall their fleet back to its origin world with return time proportional to the distance already travelled.
2. **Star-System Orbital Deep-Space Defense Stations (`deploy_station`)** — Commanders can deploy compact orbital 3D Space Defense Stations (`240 Alloy · 180 Crystal · 55 Flux`) anchored to an owned origin planet's Star System within **135 units** (cap scales with empire size: **1 station per 2 worlds**, up to 6 max). Each station orbits its origin Star System's Sun just like a celestial body, takes **10 ledgers** to construct (vulnerable wireframe scaffolding that rivals can destroy with zero ship losses before completion), and once operational engages hostile fleets crossing its 46-unit perimeter with spatial laser fire on-chain (`crank_arrivals`), destroying up to 12 enemy ships per pass while damaging station hull (`24 HP`).
2. **Idempotent Multi-Player Galaxy Joining (`join_galaxy`) & Nomad Mothership Re-entry (`rejoin_as_nomad`, `move_mothership`, `mothership_invade`, `attack_mothership`)** — Supports up to 42 planet-holding commanders (one per unclaimed world). If a faction's default homeworld is already claimed, the contract automatically assigns an unclaimed outer planet. Eliminated commanders (0 planets) or overflow players when all 42 worlds are occupied arrive in a movable, destructible **35-ship Nomad Mothership** that can traverse the galaxy (`move_mothership`), invade worlds (`mothership_invade`), and be engaged by rivals (`attack_mothership`), with a **12-ledger respawn cooldown** if destroyed. Calling `join_galaxy` again from an existing planet-holding commander returns cleanly without granting extra free planets.
3. **Escrowed SHA-256 Commit–Reveal Stealth Fleets (`commit_stealth_fleet` / `reveal_stealth_fleet`)** — Players hide fleet strength from rivals in transit by committing `sha256(ships_u32_le || salt_32_bytes)` on-chain while **escrowing `escrow_ships` from their origin planet up front**. On arrival, clicking **`◈ Reveal`** proves the commitment on-chain (`1 <= ships <= escrow_ships`), launches the revealed assault, and refunds unused decoy ships (`escrow_ships - ships`) to the origin planet. *(Note: This uses standard SHA-256 commit–reveal, not ZK-SNARKs.)*
4. **On-Chain `$ASTRAL` Game Currency (`astral_balance` / `claim_astral_reward` / `spend_astral_boost`)** — New commanders start with `40 $ASTRAL` directly in their contract balance and earn additional claimable `$ASTRAL` from capturing planets and holding Core Relics. Players can claim rewards via the HUD **`Claim`** button and burn `25 $ASTRAL` for an instant +15 Vanguard ship drop. *(Note: `$ASTRAL` is an internal Soroban game balance ledger with `astral_balance` / `astral_transfer`, not an external wallet token asset.)*
5. **On-Chain Soroban Integer Neural Network Admiral (`contracts/stellar-conquest/src/admiral_nn.rs` · `set_admiral_doctrine` / `preview_neural_admiral` / `execute_neural_admiral_turn`)** — Commanders sign once to store a policy-capped offline defense doctrine on Soroban (tactical posture — `Defensive`, `Expansionist`, `Relic Hunter`, or `Aggressive Raider` — plus garrison scramble %, a **10-ship planetary garrison floor**, cumulative **ship dispatch cap**, Alloy & `$ASTRAL` spending caps, expiry ledger, and delegated agent wallet). An **`8 → 8 ReLU → 4` fixed-point integer MLP** with 4 posture-specific weight sets executes deterministically inside Soroban WASM with **zero external LLM API keys**. Players can choose between **3 Execution Modes** directly in the in-game AI Admiral modal: **Cloud 24/7 (Offline)** via the Vercel serverless keeper (`api/admiral-keeper.ts`), **Browser Tab** (`executeNeuralAdmiralTurnOnChain()`), or **External CLI** (`pnpm agent -- --watch`), while Soroban enforces every guardrail on-chain.
6. **Soroban Persistent Storage & Contract-Enforced Authorization** — Galaxy, commander, fleet, Mothership, and doctrine entries use Soroban persistent storage with automatic TTL extension on writes, and every `execute_neural_admiral_turn` / `execute_doctrine_order` call enforces `delegate_agent.require_auth()`, expiry ledger, posture rules, the 10-ship garrison floor, cumulative ship cap, and Alloy/`$ASTRAL` spending caps directly inside the contract.
7. **Varial Wallet (`@stellar/varial-sdk` v7) + Instant Testnet Key** — Every on-chain gameplay action opens an explicit confirmation popup before signing and broadcasting to Stellar Testnet.

### What Is Client-Side vs On-Chain
- **On-Chain (Soroban Testnet)**: Planet ownership, garrison counts, escalated upgrades & economy, fleet launches, mid-flight proportional fleet recall (`cancel_fleet`), star-system-anchored Space Defense Stations (`deploy_station` with `origin_planet`, `135u` range, planet-scaled cap, 10-ledger vulnerable build period, and mid-flight laser interception), Nomad Mothership movement/invasion/destruction & 12-ledger respawn cooldown, SHA-256 stealth commit–reveal with ship escrow, battle settlement (`resolve_arrivals` + lazy settlement in `get_galaxy`), `$ASTRAL` balances, commander resource ledgers, and On-Chain `8 → 8 ReLU → 4` Integer Neural Network Admiral inference & doctrine guardrails.
- **Client-Side (Three.js)**: 3D barred-spiral galaxy rendering (16 star systems, 42 orbiting worlds, 4 Black Holes with gravitational lensing shaders), watertight 360° **First-Person Commander Starship Bridge View**, dedicated aerial **Planet Surface View** (`src/surface.ts` with axial Day/Night rotation, live galaxy sky, seeded biome fauna & multi-part buildings), `◎ Follow` planet camera lock, sub-ledger visual interpolation, procedural Web Audio SFX, and the isolated **Practice vs AI Bots** sandbox mode.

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
1. On the Main Menu Wallet Panel, click **Connect Varial Wallet** (or **Use Instant Testnet Key** for a Friendbot-funded Testnet keypair).
2. Click **Enter Persistent Galaxy** to claim an unclaimed world on Stellar Testnet, **Spectate Live Galaxy** for read-only viewing, or **Practice vs AI Bots** for an isolated local match.

### Controls
- **Left-click** planet: Select & inspect resources/yields; hover any button or upgrade card for rich instant tooltips.
- **Click any in-flight ship or fleet badge**: Enter the **360° First-Person Commander Starship Bridge View** (drag to look around the enclosed cockpit, click **`↩ Recall Fleet`** to sign `cancel_fleet` on-chain with proportional return time, or press **`Esc`** to exit).
- **Drag planet → target** (or Right-click target / **`🚀 Send`**): Dispatch fleet with live **Ledger ETA**, **Station Intercept**, and **Black Hole Hazard** preview.
- **`🛰 Base`**: Deploy a star-system-orbiting **Space Defense Station** inside the moving cyan perimeter ring (`240A · 180C · 55F`, cap `1 per 2 worlds` up to 6 max, `10`-ledger vulnerable build window).
- **`🔭 Scout` / `◈ Stealth`**: Send fast scout fleets for resource caches, or commit a cloaked SHA-256 fleet with escrowed decoy ships and click **`◈ Reveal`** on arrival.
- **`$ASTRAL` Pill / `✦ +15`**: Click the top-left `$ASTRAL` pill (or **Menu → Claim `$ASTRAL`**) to claim earned rewards, or burn `25 $ASTRAL` for +15 Vanguard ships.
- **AI Admiral**: Arm your On-Chain Soroban Neural Admiral (`Cloud 24/7`, `Browser Tab`, or `External CLI`) with hard posture, garrison floor, and spending caps.
- **`🌍 Surface` / Double-click planet**: Land on the planet's clean aerial surface vista (`WASD` look-relative flight, mouse drag 360° look, live per-planet day/night sky & lensed Black Holes).
- **`◎ Follow` (`F`)**: Lock camera onto a moving planet's orbit while freely orbiting/zooming around it.
- **`1`–`6`**: Upgrade **Extractor**, **Shipyard**, **Aegis Shield**, **Warp Gate**, **Fleet Surge (+12)**, or **Overdrive (+20)**.
- **`WASD` / Left-drag**: Pan · **Right-drag / `Q E`**: Orbit · **Scroll**: Zoom · **`Space`**: Homeworld · **`Tab`**: Cycle My Worlds · **`L`**: Toggle Labels · **`H`**: Hide HUD.

---

## Cloud 24/7 On-Chain Neural Admiral Keeper on Vercel (`api/admiral-keeper.ts`)

Deploy to Vercel to enable **zero-CLI 24/7 offline On-Chain Soroban Integer Neural Network (`8 → 8 ReLU → 4` MLP) cranking** (`vercel.json` + `api/admiral-keeper.ts`):

1. Generate and auto-fund a fresh Stellar Testnet Keeper keypair with one command:
   ```bash
   pnpm keeper:setup
   ```
   This prints ready-to-paste `VITE_KEEPER_PUBLIC_KEY` and `KEEPER_SECRET` values and funds the account via Testnet Friendbot (the Vercel endpoint also auto-funds on first invocation).
2. Add these Environment Variables in your **Vercel Project Settings** (**zero external LLM API keys required**):
   - `KEEPER_SECRET` — Server-only Stellar Testnet `S...` secret key used by `api/admiral-keeper.ts` to crank `execute_neural_admiral_turn(keeper, owner)` after simulating `preview_neural_admiral(owner)`.
   - `VITE_KEEPER_PUBLIC_KEY` — Matching Stellar `G...` public key so the frontend defaults the **AI Admiral → Execution Mode** selector to **Cloud 24/7 (Offline)**.
3. `vercel.json` configures a daily Vercel Hobby Cron (`0 0 * * *`) on `/api/admiral-keeper`, and active Persistent/Spectator clients gently ping `/api/admiral-keeper` every 45s so offline commanders' On-Chain Neural Admirals execute continuously for free on Vercel Hobby.

---

## On-Chain Neural Admiral CLI (`pnpm agent`)

A trustless, zero-API-key CLI crank (`tools/stellar-agent.ts`) for the **On-Chain Soroban Integer Neural Network (`contracts/stellar-conquest/src/admiral_nn.rs`)**:

- **100% On-Chain `8 → 8 ReLU → 4` Integer MLP**: Fixed-point integer neural inference with 4 posture weight sets (`Defensive`, `Expansionist`, `Relic Hunter`, `Aggressive Raider`) runs deterministically inside Soroban WASM—no `GEMINI_API_KEY` or `OPENAI_API_KEY` required.
- **Simulate-First Cranking**: Reads `preview_neural_admiral(owner)` and submits `execute_neural_admiral_turn(agent, owner)` only when the neural network selects an action (`> 0`) rather than `Hold (0)`. Soroban enforces posture permissions, the 10-ship planetary garrison floor, cumulative ship cap, and Alloy / `$ASTRAL` spending limits on-chain.

```bash
# Single-shot evaluation (simulates preview_neural_admiral + cranks execute_neural_admiral_turn):
OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent

# Continuous autonomous watch mode (polls ledgers every 12s & executes signed neural turns):
OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --watch
```

---

## Verification & Tests

```bash
# 1. Soroban Rust unit tests (7/7: idempotent join, stealth escrow, Nomad Mothership, On-Chain Integer Neural Network, Space Defense Stations, range/cap/economy & proportional fleet recall)
cd contracts && cargo test

# 2. Frontend TypeScript check + production bundle
pnpm build

# 3. Deterministic simulation, black hole hazards, SHA-256 commit-reveal & economy tests
pnpm test

# 4. Live Stellar Testnet RPC check
pnpm testnet:verify
```

---

## License

Released under the [MIT License](LICENSE).
