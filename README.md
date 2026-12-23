# Stellar Conquest — Full Orbit

A **persistent, on-chain 3D spiral galaxy strategy game** built with **Three.js** and **Stellar Soroban (Protocol 30 / Bell)** for **Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)**.

One single persistent universe runs continuously on the **Stellar Testnet blockchain** — **zero PeerJS, zero bots in the main galaxy**, and **every player action confirms through a wallet popup** before executing on-chain.

---

## Live Stellar Testnet Deployment (Protocol 30 / Bell)

| Item | Value |
| :--- | :--- |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Contract ID** | `CBN42GHHFZGV6GF6I4IC6YSHDS5UA6QDIR7XF7H3YUNWSJB2NBSBIS4D` |
| **Stellar Lab** | https://lab.stellar.org/r/testnet/contract/CBN42GHHFZGV6GF6I4IC6YSHDS5UA6QDIR7XF7H3YUNWSJB2NBSBIS4D |
| **Deployer Address** | `GBCJN7HMJDDAUABNSOVJDRKDK7MYR5XZM7EKI7JJG66THGHZTYRVB2RO` |
| **WASM Upload TX** | [`7ba33a79…f33c`](https://stellar.expert/explorer/testnet/tx/7ba33a79b39805d946b2f0c01030bfae84ed4ec2fd802fa93109975a7b81f33c) |
| **Deploy TX** | [`7ba1d9cc…fca7`](https://stellar.expert/explorer/testnet/tx/7ba1d9cca82793c78543305aa6f875a172d7314ac0500c28f2dec9f33382fca7) |
| **Galaxy Init TX (42 Worlds, L#6395617)** | [`6d5b4850…d0c7`](https://stellar.expert/explorer/testnet/tx/6d5b485036d9bfcd351b2d1cdf6bf8e10db161c622437f92723f020a1019d0c7) |

---

## 2026 Stellar Mixtape Capabilities Used

1. **Protocol 30 (Bell) Millisecond Ledger Clocks (`CAP-0088`)** — Fleets carry `start_ms` / `arrive_ms` alongside `start_ledger` / `arrive_ledger`. The live HUD shows `P30 SOROBAN · L#… · +XXXXms`.
2. **ZK-Ready Stealth Fleets (SHA-256 Commit–Reveal)** — `commit_stealth_fleet` stores `sha256(ships_u32_le || salt_32_bytes)` on-chain with `ships: 0` hidden from rivals (`◈ ??? stealth`) until `reveal_stealth_fleet` proves the commitment on arrival.
3. **SEP-41 `$ASTRAL` Galactic Token + `CAP-0084` `W`-Address Player Shards** — Players earn `$ASTRAL` for discovering worlds, capturing planets, and controlling Core Pulsar Relics, and burn `25 $ASTRAL` (`spend_astral_boost`) for instant +15 Vanguard ship drops. Every commander receives a sequential `shard_id: u64`.
4. **Varial Wallet (`@stellar/varial-sdk` v7) + Mandatory Confirmation Popups** — Every action (`join_galaxy`, `dispatch_fleet`, `commit_stealth_fleet`, `upgrade_planet`, `harvest_planet`, `spend_astral_boost`, `set_admiral_doctrine`, `resolve_arrivals`) requires explicit wallet approval before executing.
5. **On-Chain AI Admiral Doctrine (`set_admiral_doctrine` / `execute_doctrine_order`)** — Players sign once to store a policy-capped offline defense doctrine directly on Soroban (tactical posture, garrison scramble %, Alloy & `$ASTRAL` spending caps, delegated agent wallet). While offline, an AI Admiral (`pnpm agent`) can automatically defend threatened worlds strictly inside the contract-enforced caps.

---

## How to Run

```bash
pnpm install
pnpm dev
```

Open the local URL printed by Vite, click **Stellar Wallet & Contract** to connect **Varial** (or fund an **Instant Testnet Key** via Friendbot), then click **Enter Persistent Galaxy** (or **Practice vs AI Bots** for solo testing).

### Controls
- **Left-click** planet: Select & inspect resources/yields.
- **Drag planet → target** (or Right-click target / **Send Fleet**): Dispatch fleet with live **Ledger + ms ETA** and **Black Hole Hazard** preview.
- **Explore Planet**: Send fast scout fleet to survey unclaimed worlds for bonus resources & `$ASTRAL`.
- **Stealth Ambush**: Launch a cloaked SHA-256-committed fleet hidden from rivals until arrival.
- **Double-click planet / Surface View / Scroll all the way in**: Land on the planet's horizon vista looking up at its parent Sun!
- **`1`–`6`**: Upgrade **Extractor**, **Shipyard**, **Aegis Shield**, **Warp Gate**, **Fleet Surge (+12)**, or **Overdrive (+20)**.
- **`WASD` / Left-drag**: Pan · **Right-drag / `Q E`**: Orbit · **Scroll**: Zoom · **`Space`**: Homeworld.

---

## Verification & Tests

```bash
# Soroban Rust unit tests (soroban-sdk v30.1.0)
cd contracts && cargo test

# Frontend TypeScript check + production build
pnpm build

# Deterministic simulation, black hole hazards, SHA-256 stealth & $ASTRAL tests
pnpm test

# Live Stellar Testnet RPC check
pnpm testnet:verify
```
