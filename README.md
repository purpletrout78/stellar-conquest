# Stellar Conquest — Full Orbit

A **persistent, on-chain 3D spiral galaxy strategy game** built with **Three.js** and **Stellar Soroban (Protocol 30 / Bell)** for **Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)**.

One single persistent universe runs continuously on the **Stellar Testnet blockchain** — **zero PeerJS, zero bots in the main galaxy**, and **every player action confirms through a wallet popup** before executing on-chain.

---

## Live Stellar Testnet Deployment (Protocol 30 / Bell)

| Item | Value |
| :--- | :--- |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **Contract ID** | `CBJL6CVL6PDY6EKN36FB323XS3JHPD2C4NIMRNH7VOIEQE2WHWEGROXE` |
| **Stellar Lab** | https://lab.stellar.org/r/testnet/contract/CBJL6CVL6PDY6EKN36FB323XS3JHPD2C4NIMRNH7VOIEQE2WHWEGROXE |
| **Deployer Address** | `GBCJN7HMJDDAUABNSOVJDRKDK7MYR5XZM7EKI7JJG66THGHZTYRVB2RO` |
| **WASM Upload TX** | [`4abff745…0546`](https://stellar.expert/explorer/testnet/tx/4abff74538fad3edca9fedb4bf11d1a63891019237f9292c898c1f77b74a0546) |
| **Deploy TX** | [`2c1a242b…a982`](https://stellar.expert/explorer/testnet/tx/2c1a242b41410d91efcc98473891895e3cd318d52c9d42a0fb65d5492cd6a982) |
| **Galaxy Init TX (42 Worlds, L#6394992)** | [`7ff98248…5262`](https://stellar.expert/explorer/testnet/tx/7ff98248021c3c1ad2572cc525527a5257f744cdfdd49c03b99eded1e3225262) |

---

## 2026 Stellar Mixtape Capabilities Used

1. **Protocol 30 (Bell) Millisecond Ledger Clocks (`CAP-0088`)** — Fleets carry `start_ms` / `arrive_ms` alongside `start_ledger` / `arrive_ledger`. The live HUD shows `P30 SOROBAN · L#… · +XXXXms`.
2. **ZK-Ready Stealth Fleets (SHA-256 Commit–Reveal)** — `commit_stealth_fleet` stores `sha256(ships_u32_le || salt_32_bytes)` on-chain with `ships: 0` hidden from rivals (`◈ ??? stealth`) until `reveal_stealth_fleet` proves the commitment on arrival.
3. **SEP-41 `$ASTRAL` Galactic Token + `CAP-0084` `W`-Address Player Shards** — Players earn `$ASTRAL` for discovering worlds, capturing planets, and controlling Core Pulsar Relics, and burn `25 $ASTRAL` (`spend_astral_boost`) for instant +15 Vanguard ship drops. Every commander receives a sequential `shard_id: u64`.
4. **Varial Wallet (`@stellar/varial-sdk` v7) + Mandatory Confirmation Popups** — Every action (`join_galaxy`, `dispatch_fleet`, `commit_stealth_fleet`, `upgrade_planet`, `harvest_planet`, `spend_astral_boost`, `resolve_arrivals`) requires explicit wallet approval before executing.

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
