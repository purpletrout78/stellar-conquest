#![no_std]

mod admiral_nn;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Bytes, BytesN, Env,
    Vec,
};

const PERSISTENT_BUMP: u32 = 120_960; // ~7 days of ledgers
const PERSISTENT_THRESHOLD: u32 = 60_480;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ConquestError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    PlanetNotFound = 4,
    NotPlanetOwner = 5,
    PlanetAlreadyClaimed = 6,
    CommanderNotRegistered = 7,
    InsufficientResources = 8,
    InsufficientGarrison = 9,
    InvalidUpgrade = 10,
    MaxUpgradeReached = 11,
    SameOriginAndTarget = 12,
    AlreadyExplored = 13,
    FleetNotFound = 14,
    InvalidRevealProof = 15,
    RevealTooEarly = 16,
    DoctrineInactive = 17,
    DoctrineExpired = 18,
    DoctrineCapExceeded = 19,
    NomadCooldown = 20,
    HasPlanets = 21,
    NoMothership = 22,
    StationOutOfRange = 23,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Seed,
    NextFleetId,
    NextStationId,
    Planets,
    Fleets,
    Motherships,
    Stations,
    Commander(Address),
    CommanderList,
    TotalBattles,
    AstralBalance(Address),
    AstralTotalSupply,
    NextShardId,
    Doctrine(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpaceStation {
    pub id: u64,
    pub owner: Address,
    pub faction: u32,
    pub origin_planet: u32,
    pub x: i32,
    pub z: i32,
    pub hp: u32,
    pub power: u32,
    pub radius: i32,
    pub ready_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Mothership {
    pub owner: Address,
    pub faction: u32,
    pub x: i32,
    pub z: i32,
    pub ships: u32,
    pub last_spawn_ledger: u32,
    pub alive: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdmiralDoctrine {
    pub owner: Address,
    pub delegate_agent: Address, // Zipper CAP-0071 delegated AI agent wallet
    pub active: bool,
    pub posture: u32,           // 0=Defensive, 1=Expansionist, 2=RelicHunter, 3=AggressiveRaider
    pub auto_defend_ratio: u32, // 25..=75 % of garrison allowed to scramble
    pub max_alloy_spend: i128,
    pub max_astral_spend: i128,
    pub alloy_spent: i128,
    pub astral_spent: i128,
    pub ships_dispatched: u32,
    pub expires_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Commander {
    pub owner: Address,
    pub faction: u32,
    pub shard_id: u64, // On-chain Commander Shard ID
    pub alloy: i128,
    pub crystal: i128,
    pub flux: i128,
    pub astral_claimable: i128,
    pub joined_ledger: u32,
    pub worlds_captured: u32,
    pub worlds_explored: u32,
    pub ships_launched: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanetInit {
    pub id: u32,
    pub x: i32,
    pub z: i32,
    pub biome: u32, // 0=Terran, 1=Forge, 2=Crystal, 3=Cryo, 4=PulsarRelic
    pub neutral_ships: u32,
    pub richness: u32, // 1=Standard, 2=Rich, 3=Abundant
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanetState {
    pub id: u32,
    pub x: i32,
    pub z: i32,
    pub biome: u32,
    pub richness: u32,
    pub owner: Option<Address>,
    pub faction: u32, // 0 = neutral, 1..=4 = empire factions
    pub ships: u32,
    pub extractor: u32,
    pub shipyard: u32,
    pub shield: u32,
    pub warp_gate: u32,
    pub explored_by: Option<Address>,
    pub last_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Fleet {
    pub id: u64,
    pub owner: Address,
    pub faction: u32,
    pub from_planet: u32,
    pub to_planet: u32,
    pub ships: u32,
    pub mission: u32, // 0 = Attack/Reinforce, 1 = Explore/Scout
    pub start_ledger: u32,
    pub arrive_ledger: u32,
    /// Protocol 30 (Bell / CAP-0088) millisecond-accurate dispatch & arrival timestamps
    pub start_ms: u64,
    pub arrive_ms: u64,
    /// Feature #2 (SHA-256 Commit-Reveal Fog-of-War): escrows `escrow_ships` from origin at launch
    /// so players can hide decoy vs full strike (1..=escrow_ships) without ever forging ships.
    pub is_stealth: bool,
    pub escrow_ships: u32,
    pub commit_hash: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GalaxySnapshot {
    pub ledger: u32,
    pub ledger_ms: u64,
    pub protocol_version: u32,
    pub seed: u64,
    pub total_battles: u32,
    pub planets: Vec<PlanetState>,
    pub fleets: Vec<Fleet>,
    pub motherships: Vec<Mothership>,
    pub stations: Vec<SpaceStation>,
}

pub(crate) fn isqrt(n: i64) -> i64 {
    if n <= 0 {
        return 0;
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

fn calc_travel_ledgers(dist: i64, warp_gate: u32, mission: u32) -> u32 {
    let speed_div: i64 = if warp_gate > 0 {
        82
    } else if mission == 1 {
        72
    } else {
        48
    };
    (((dist + speed_div - 1) / speed_div) as u32).clamp(4, 28)
}

/// Pure-integer segment-circle intersection check (`AB` vs circle at `C` with radius `r`).
/// Uses `i128` dot-product projection clamped to `[0, len_sq]` without floats or division truncation.
pub(crate) fn segment_hits_circle(
    ax: i64,
    az: i64,
    bx: i64,
    bz: i64,
    cx: i64,
    cz: i64,
    r: i64,
) -> bool {
    if r < 0 {
        return false;
    }
    let abx = (bx - ax) as i128;
    let abz = (bz - az) as i128;
    let acx = (cx - ax) as i128;
    let acz = (cz - az) as i128;
    let r128 = r as i128;
    let r_sq = r128 * r128;

    let len_sq = abx * abx + abz * abz;
    if len_sq == 0 {
        return acx * acx + acz * acz <= r_sq;
    }

    let dot = acx * abx + acz * abz;
    let proj = dot.clamp(0, len_sq);
    let dx_scaled = acx * len_sq - abx * proj;
    let dz_scaled = acz * len_sq - abz * proj;
    let dist_sq_scaled = dx_scaled * dx_scaled + dz_scaled * dz_scaled;
    let limit_scaled = r_sq * len_sq * len_sq;
    dist_sq_scaled <= limit_scaled
}

fn biome_rates(biome: u32, richness: u32) -> (i128, i128, i128, u32) {
    let mult = match richness {
        3 => 150i128,
        2 => 125i128,
        _ => 100i128,
    };
    let (a, c, f, s) = match biome {
        0 => (6i128, 5i128, 1i128, 2u32),   // Terran
        1 => (10, 3, 1, 3),                 // Forge
        2 => (4, 10, 2, 1),                 // Aether Crystal
        3 => (5, 7, 3, 2),                  // Cryo Bastion
        _ => (14, 14, 7, 4),                // Pulsar Relic
    };
    ((a * mult) / 100, (c * mult) / 100, (f * mult) / 100, s)
}

pub(crate) fn settle_planet(planet: &mut PlanetState, commander: &mut Option<Commander>, now: u32) {
    if now <= planet.last_ledger {
        return;
    }
    let elapsed = now - planet.last_ledger;
    planet.last_ledger = now;

    if planet.owner.is_none() {
        return;
    }

    let (base_a, base_c, base_f, base_ships) = biome_rates(planet.biome, planet.richness);
    let ext_bonus = 100i128 + (planet.extractor as i128) * 45;
    if let Some(cmd) = commander.as_mut() {
        cmd.alloy += (base_a * ext_bonus * (elapsed as i128)) / 100;
        cmd.crystal += (base_c * ext_bonus * (elapsed as i128)) / 100;
        cmd.flux += (base_f * (100 + (planet.extractor as i128) * 25) * (elapsed as i128)) / 100;
    }

    let ship_gain = ((base_ships + planet.shipyard * 2) * elapsed) / 2;
    let cap = 140 + planet.shipyard * 50;
    if planet.ships < cap {
        planet.ships = (planet.ships + ship_gain).min(cap);
    }
}

/// Derives a planet's galactic orbit ring (`0` = Core Relic, `1` = Inner Arm, `2` = Outer Frontier)
/// directly from its coordinates and biome without altering on-chain ABI structs.
pub(crate) fn planet_orbit_ring(planet: &PlanetState) -> u32 {
    if planet.biome == 4 {
        return 0;
    }
    let dx = planet.x as i64;
    let dz = planet.z as i64;
    let dist = isqrt(dx * dx + dz * dz);
    if dist <= 165 {
        0
    } else if dist <= 275 {
        1
    } else {
        2
    }
}

/// Renews Soroban TTL on contract instance metadata and all global persistent galaxy vectors/ledgers.
fn bump_global_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
    for key in [
        DataKey::Planets,
        DataKey::Fleets,
        DataKey::Motherships,
        DataKey::Stations,
        DataKey::CommanderList,
        DataKey::AstralTotalSupply,
    ] {
        if env.storage().persistent().has(&key) {
            env.storage()
                .persistent()
                .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
        }
    }
}

/// Renews Soroban TTL on a commander's persistent state, $ASTRAL balance, and AI Admiral doctrine.
fn bump_player_ttl(env: &Env, owner: &Address) {
    for key in [
        DataKey::Commander(owner.clone()),
        DataKey::AstralBalance(owner.clone()),
        DataKey::Doctrine(owner.clone()),
    ] {
        if env.storage().persistent().has(&key) {
            env.storage()
                .persistent()
                .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
        }
    }
}

#[contract]
pub struct StellarConquestContract;

#[contractimpl]
impl StellarConquestContract {
    /// Initialize the persistent multi-player spiral galaxy on Stellar.
    pub fn init_galaxy(
        env: Env,
        admin: Address,
        seed: u64,
        inits: Vec<PlanetInit>,
    ) -> Result<u32, ConquestError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(ConquestError::AlreadyInitialized);
        }
        admin.require_auth();
        let now = env.ledger().sequence();

        let mut planets = Vec::new(&env);
        for p in inits.iter() {
            planets.push_back(PlanetState {
                id: p.id,
                x: p.x,
                z: p.z,
                biome: p.biome,
                richness: p.richness.clamp(1, 3),
                owner: None,
                faction: 0,
                ships: p.neutral_ships,
                extractor: 0,
                shipyard: 0,
                shield: 0,
                warp_gate: 0,
                explored_by: None,
                last_ledger: now,
            });
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Seed, &seed);
        env.storage().instance().set(&DataKey::NextFleetId, &1u64);
        env.storage().instance().set(&DataKey::NextStationId, &1u64);
        env.storage().instance().set(&DataKey::TotalBattles, &0u32);
        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage()
            .persistent()
            .set(&DataKey::Fleets, &Vec::<Fleet>::new(&env));
        env.storage()
            .persistent()
            .set(&DataKey::Motherships, &Vec::<Mothership>::new(&env));
        env.storage()
            .persistent()
            .set(&DataKey::Stations, &Vec::<SpaceStation>::new(&env));
        env.storage()
            .persistent()
            .set(&DataKey::CommanderList, &Vec::<Address>::new(&env));
        bump_global_ttl(&env);
        bump_player_ttl(&env, &admin);

        env.events().publish((symbol_short!("init"), admin), (seed, planets.len(), now));
        Ok(planets.len())
    }

    /// Join the galaxy.
    /// - If `owner` is already registered, returns their existing Commander (prevents free extra planets!).
    /// - If `owner` is new, claims `preferred_planet` if unclaimed, otherwise auto-assigns ANY unclaimed
    ///   outer/mid planet across the 42-world galaxy so dozens of players can join without collision.
    pub fn join_galaxy(
        env: Env,
        owner: Address,
        faction: u32,
        preferred_planet: u32,
    ) -> Result<Commander, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let cmd_key = DataKey::Commander(owner.clone());
        if let Some(existing) = env.storage().persistent().get::<DataKey, Commander>(&cmd_key) {
            bump_global_ttl(&env);
            bump_player_ttl(&env, &owner);
            return Ok(existing);
        }

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;

        // 1. Try preferred planet if unclaimed
        let mut chosen_idx: Option<u32> = planets
            .iter()
            .position(|p| p.id == preferred_planet && p.owner.is_none())
            .map(|i| i as u32);

        // 2. Otherwise pick ANY unclaimed non-relic world (biome != 4) first, then any unclaimed world
        if chosen_idx.is_none() {
            chosen_idx = planets
                .iter()
                .position(|p| p.owner.is_none() && p.biome != 4)
                .or_else(|| planets.iter().position(|p| p.owner.is_none()))
                .map(|i| i as u32);
        }

        let idx = chosen_idx.ok_or(ConquestError::PlanetAlreadyClaimed)?;
        let mut home = planets.get(idx).unwrap();
        let home_id = home.id;

        let now = env.ledger().sequence();
        let safe_faction = faction.clamp(1, 4);
        home.owner = Some(owner.clone());
        home.faction = safe_faction;
        home.ships = home.ships.max(30);
        home.extractor = home.extractor.max(1);
        home.shipyard = home.shipyard.max(1);
        home.explored_by = Some(owner.clone());
        home.last_ledger = now;
        planets.set(idx, home);

        let shard_id: u64 = env.storage().instance().get(&DataKey::NextShardId).unwrap_or(1);
        env.storage().instance().set(&DataKey::NextShardId, &(shard_id + 1));

        let cmd = Commander {
            owner: owner.clone(),
            faction: safe_faction,
            shard_id,
            alloy: 140,
            crystal: 110,
            flux: 35,
            astral_claimable: 0,
            joined_ledger: now,
            worlds_captured: 1,
            worlds_explored: 1,
            ships_launched: 0,
        };

        // Credit 40 $ASTRAL welcome grant directly into AstralBalance so players can use boosts right away
        let bal_key = DataKey::AstralBalance(owner.clone());
        let new_bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0) + 40;
        let supply: i128 = env.storage().instance().get(&DataKey::AstralTotalSupply).unwrap_or(0) + 40;
        env.storage().persistent().set(&bal_key, &new_bal);
        env.storage().instance().set(&DataKey::AstralTotalSupply, &supply);

        let mut list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::CommanderList)
            .unwrap_or(Vec::new(&env));
        list.push_back(owner.clone());
        env.storage().persistent().set(&DataKey::CommanderList, &list);

        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage().persistent().set(&cmd_key, &cmd);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events()
            .publish((symbol_short!("join"), owner), (home_id, safe_faction, now));
        Ok(cmd)
    }

    /// Re-enter or join an overflow galaxy as an orbital Nomad Mothership when controlling 0 planets.
    pub fn rejoin_as_nomad(env: Env, owner: Address) -> Result<Mothership, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        if planets.iter().any(|p| p.owner == Some(owner.clone())) {
            return Err(ConquestError::HasPlanets);
        }

        let now = env.ledger().sequence();
        let cmd_key = DataKey::Commander(owner.clone());
        let cmd = if let Some(existing) = env.storage().persistent().get::<DataKey, Commander>(&cmd_key) {
            existing
        } else {
            let shard_id: u64 = env.storage().instance().get(&DataKey::NextShardId).unwrap_or(1);
            env.storage().instance().set(&DataKey::NextShardId, &(shard_id + 1));

            let new_cmd = Commander {
                owner: owner.clone(),
                faction: 1,
                shard_id,
                alloy: 140,
                crystal: 110,
                flux: 35,
                astral_claimable: 0,
                joined_ledger: now,
                worlds_captured: 0,
                worlds_explored: 0,
                ships_launched: 0,
            };

            let bal_key = DataKey::AstralBalance(owner.clone());
            let new_bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0) + 40;
            let supply: i128 = env
                .storage()
                .instance()
                .get(&DataKey::AstralTotalSupply)
                .unwrap_or(0)
                + 40;
            env.storage().persistent().set(&bal_key, &new_bal);
            env.storage().instance().set(&DataKey::AstralTotalSupply, &supply);

            let mut list: Vec<Address> = env
                .storage()
                .persistent()
                .get(&DataKey::CommanderList)
                .unwrap_or(Vec::new(&env));
            list.push_back(owner.clone());
            env.storage().persistent().set(&DataKey::CommanderList, &list);
            env.storage().persistent().set(&cmd_key, &new_cmd);
            new_cmd
        };

        let mut motherships: Vec<Mothership> = env
            .storage()
            .persistent()
            .get(&DataKey::Motherships)
            .unwrap_or(Vec::new(&env));

        let existing_idx = motherships
            .iter()
            .position(|m| m.owner == owner)
            .map(|i| i as u32);

        if let Some(idx) = existing_idx {
            let prev = motherships.get(idx).unwrap();
            if prev.alive {
                bump_global_ttl(&env);
                bump_player_ttl(&env, &owner);
                return Ok(prev);
            }
            if now < prev.last_spawn_ledger.saturating_add(12) {
                return Err(ConquestError::NomadCooldown);
            }
        }

        let angle_idx = ((now as u64 + cmd.shard_id) % 8) as u32;
        let (rx, rz) = match angle_idx {
            0 => (380, 0),
            1 => (270, 270),
            2 => (0, 380),
            3 => (-270, 270),
            4 => (-380, 0),
            5 => (-270, -270),
            6 => (0, -380),
            _ => (270, -270),
        };

        let ms = Mothership {
            owner: owner.clone(),
            faction: cmd.faction,
            x: rx,
            z: rz,
            ships: 35,
            last_spawn_ledger: now,
            alive: true,
        };

        if let Some(idx) = existing_idx {
            motherships.set(idx, ms.clone());
        } else {
            motherships.push_back(ms.clone());
        }

        env.storage()
            .persistent()
            .set(&DataKey::Motherships, &motherships);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        env.events()
            .publish((symbol_short!("nomad"), owner), (ms.x, ms.z, ms.ships, now));
        Ok(ms)
    }

    /// Reposition an active Nomad Mothership anywhere within the galactic rim (-420..=420).
    pub fn move_mothership(
        env: Env,
        owner: Address,
        target_x: i32,
        target_z: i32,
    ) -> Result<Mothership, ConquestError> {
        owner.require_auth();
        let mut motherships: Vec<Mothership> = env
            .storage()
            .persistent()
            .get(&DataKey::Motherships)
            .unwrap_or(Vec::new(&env));
        let idx = motherships
            .iter()
            .position(|m| m.owner == owner && m.alive)
            .ok_or(ConquestError::NoMothership)? as u32;
        let mut ms = motherships.get(idx).unwrap();
        ms.x = target_x.clamp(-420, 420);
        ms.z = target_z.clamp(-420, 420);
        motherships.set(idx, ms.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Motherships, &motherships);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        Ok(ms)
    }

    /// Launch an orbital invasion fleet from an active Nomad Mothership toward a target planet.
    pub fn mothership_invade(
        env: Env,
        owner: Address,
        to_planet: u32,
        ships: u32,
    ) -> Result<Fleet, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let to_idx = planets
            .iter()
            .position(|p| p.id == to_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let target = planets.get(to_idx).unwrap();

        let mut motherships: Vec<Mothership> = env
            .storage()
            .persistent()
            .get(&DataKey::Motherships)
            .unwrap_or(Vec::new(&env));
        let ms_idx = motherships
            .iter()
            .position(|m| m.owner == owner && m.alive)
            .ok_or(ConquestError::NoMothership)? as u32;
        let mut ms = motherships.get(ms_idx).unwrap();

        if ships < 1 || ships > ms.ships {
            return Err(ConquestError::InsufficientGarrison);
        }

        ms.ships -= ships;
        if ms.ships == 0 {
            ms.alive = false;
        }
        motherships.set(ms_idx, ms.clone());

        let cmd_key = DataKey::Commander(owner.clone());
        if let Some(mut cmd) = env.storage().persistent().get::<DataKey, Commander>(&cmd_key) {
            cmd.ships_launched += ships;
            env.storage().persistent().set(&cmd_key, &cmd);
        }

        let dx = (target.x - ms.x) as i64;
        let dz = (target.z - ms.z) as i64;
        let dist = isqrt(dx * dx + dz * dz);
        let travel_ledgers = calc_travel_ledgers(dist, 0, 0);

        let fleet_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextFleetId)
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&DataKey::NextFleetId, &(fleet_id + 1));

        let now = env.ledger().sequence();
        let now_ms = env.ledger().timestamp() * 1000;
        let travel_ms = (travel_ledgers as u64) * 4_200;

        let fleet = Fleet {
            id: fleet_id,
            owner: owner.clone(),
            faction: ms.faction,
            from_planet: u32::MAX,
            to_planet,
            ships,
            mission: 0,
            start_ledger: now,
            arrive_ledger: now + travel_ledgers,
            start_ms: now_ms,
            arrive_ms: now_ms + travel_ms,
            is_stealth: false,
            escrow_ships: 0,
            commit_hash: None,
        };

        let mut fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        fleets.push_back(fleet.clone());

        env.storage()
            .persistent()
            .set(&DataKey::Motherships, &motherships);
        env.storage().persistent().set(&DataKey::Fleets, &fleets);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events().publish(
            (symbol_short!("ms_inv"), owner),
            (fleet_id, to_planet, ships, fleet.arrive_ledger),
        );
        Ok(fleet)
    }

    /// Attack a rival commander's active Nomad Mothership from a controlled planet.
    /// Returns `Ok(true)` if the target Mothership was destroyed, `Ok(false)` if it survived.
    pub fn attack_mothership(
        env: Env,
        owner: Address,
        from_planet: u32,
        target_owner: Address,
        ships: u32,
    ) -> Result<bool, ConquestError> {
        owner.require_auth();
        if target_owner == owner {
            return Err(ConquestError::SameOriginAndTarget);
        }
        Self::crank_arrivals(&env)?;

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let from_idx = planets
            .iter()
            .position(|p| p.id == from_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let mut origin = planets.get(from_idx).unwrap();
        if origin.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        let now = env.ledger().sequence();
        let cmd_key = DataKey::Commander(owner.clone());
        let mut opt_cmd = env.storage().persistent().get::<DataKey, Commander>(&cmd_key);
        settle_planet(&mut origin, &mut opt_cmd, now);
        if ships < 1 || origin.ships <= ships {
            return Err(ConquestError::InsufficientGarrison);
        }

        let mut motherships: Vec<Mothership> = env
            .storage()
            .persistent()
            .get(&DataKey::Motherships)
            .unwrap_or(Vec::new(&env));
        let ms_idx = motherships
            .iter()
            .position(|m| m.owner == target_owner && m.alive)
            .ok_or(ConquestError::NoMothership)? as u32;
        let mut ms = motherships.get(ms_idx).unwrap();

        origin.ships -= ships;
        if let Some(mut c) = opt_cmd {
            c.ships_launched += ships;
            env.storage().persistent().set(&cmd_key, &c);
        }

        let destroyed = if ships >= ms.ships {
            ms.ships = 0;
            ms.alive = false;
            true
        } else {
            ms.ships -= ships;
            false
        };

        planets.set(from_idx, origin);
        motherships.set(ms_idx, ms.clone());

        let battles: u32 = env
            .storage()
            .instance()
            .get(&DataKey::TotalBattles)
            .unwrap_or(0)
            + 1;
        env.storage()
            .instance()
            .set(&DataKey::TotalBattles, &battles);
        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage()
            .persistent()
            .set(&DataKey::Motherships, &motherships);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        bump_player_ttl(&env, &target_owner);

        env.events().publish(
            (symbol_short!("ms_hit"), owner, target_owner),
            (from_planet, ships, destroyed, ms.ships),
        );
        Ok(destroyed)
    }

    /// Harvest ledger-accrued resources and newly constructed ships from a controlled world.
    pub fn harvest_planet(
        env: Env,
        owner: Address,
        planet_id: u32,
    ) -> Result<Commander, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let cmd_key = DataKey::Commander(owner.clone());
        let cmd = env
            .storage()
            .persistent()
            .get::<DataKey, Commander>(&cmd_key)
            .ok_or(ConquestError::CommanderNotRegistered)?;

        let idx = planets
            .iter()
            .position(|p| p.id == planet_id)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let mut planet = planets.get(idx).unwrap();
        if planet.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        let now = env.ledger().sequence();
        let mut opt_cmd = Some(cmd);
        settle_planet(&mut planet, &mut opt_cmd, now);
        let updated_cmd = opt_cmd.unwrap();

        planets.set(idx, planet);
        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage().persistent().set(&cmd_key, &updated_cmd);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        env.events()
            .publish((symbol_short!("harvest"), owner), (planet_id, now));
        Ok(updated_cmd)
    }

    /// Upgrade orbital infrastructure or commission ships (requires direct wallet signature).
    /// kind: 0=Extractor, 1=Shipyard, 2=Aegis Shield, 3=Warp Gate, 4=Fleet Surge (+12), 5=Overdrive (+20)
    pub fn upgrade_planet(
        env: Env,
        owner: Address,
        planet_id: u32,
        kind: u32,
    ) -> Result<PlanetState, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let cmd_key = DataKey::Commander(owner.clone());
        let cmd = env
            .storage()
            .persistent()
            .get::<DataKey, Commander>(&cmd_key)
            .ok_or(ConquestError::CommanderNotRegistered)?;

        let idx = planets
            .iter()
            .position(|p| p.id == planet_id)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let mut planet = planets.get(idx).unwrap();
        if planet.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        let now = env.ledger().sequence();
        let mut opt_cmd = Some(cmd);
        settle_planet(&mut planet, &mut opt_cmd, now);
        let mut updated_cmd = opt_cmd.unwrap();

        let (cost_a, cost_c, cost_f): (i128, i128, i128) = match kind {
            0 => match planet.extractor {
                0 => (80, 50, 0),
                1 => (180, 115, 15),
                2 => (340, 220, 40),
                _ => return Err(ConquestError::MaxUpgradeReached),
            },
            1 => match planet.shipyard {
                0 => (100, 65, 0),
                1 => (220, 145, 20),
                2 => (420, 280, 50),
                _ => return Err(ConquestError::MaxUpgradeReached),
            },
            2 => match planet.shield {
                0 => (75, 105, 0),
                1 => (170, 230, 15),
                2 => (320, 420, 45),
                _ => return Err(ConquestError::MaxUpgradeReached),
            },
            3 => {
                if planet.warp_gate >= 1 {
                    return Err(ConquestError::MaxUpgradeReached);
                }
                (180, 210, 55)
            }
            4 => (110, 75, 10),
            5 => (80, 80, 70),
            _ => return Err(ConquestError::InvalidUpgrade),
        };

        if updated_cmd.alloy < cost_a
            || updated_cmd.crystal < cost_c
            || updated_cmd.flux < cost_f
        {
            return Err(ConquestError::InsufficientResources);
        }

        updated_cmd.alloy -= cost_a;
        updated_cmd.crystal -= cost_c;
        updated_cmd.flux -= cost_f;

        match kind {
            0 => planet.extractor += 1,
            1 => planet.shipyard += 1,
            2 => planet.shield += 1,
            3 => planet.warp_gate = 1,
            4 => planet.ships += 12,
            5 => planet.ships += 20,
            _ => {}
        }

        planets.set(idx, planet.clone());
        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage().persistent().set(&cmd_key, &updated_cmd);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events()
            .publish((symbol_short!("upgrade"), owner), (planet_id, kind, now));
        Ok(planet)
    }

    /// Deploy an automated Deep-Space Defense Station (`240 Alloy + 180 Crystal + 55 Flux`, within `135` units
    /// of the chosen owned `origin_planet`, max `((owned_planets + 1) / 2).min(6)` live stations).
    /// Intercepts and damages hostile offensive fleets whose flight corridor crosses its `46`-unit radius.
    pub fn deploy_station(
        env: Env,
        owner: Address,
        origin_planet: u32,
        x: i32,
        z: i32,
    ) -> Result<SpaceStation, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;

        let cmd_key = DataKey::Commander(owner.clone());
        let mut cmd: Commander = env
            .storage()
            .persistent()
            .get(&cmd_key)
            .ok_or(ConquestError::CommanderNotRegistered)?;

        let orig_idx = planets
            .iter()
            .position(|p| p.id == origin_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let orig = planets.get(orig_idx).unwrap();
        if orig.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        let owned_planets = planets
            .iter()
            .filter(|p| p.owner == Some(owner.clone()))
            .count();

        let (cx, cz) = (x.clamp(-400, 400), z.clamp(-400, 400));
        let dx = (cx as i64) - (orig.x as i64);
        let dz = (cz as i64) - (orig.z as i64);
        if dx.saturating_mul(dx).saturating_add(dz.saturating_mul(dz)) > 135 * 135 {
            return Err(ConquestError::StationOutOfRange);
        }

        let mut stations: Vec<SpaceStation> = env
            .storage()
            .persistent()
            .get(&DataKey::Stations)
            .unwrap_or(Vec::new(&env));

        let owned_live = stations
            .iter()
            .filter(|st| st.owner == owner && st.hp > 0)
            .count();
        let max_stations = if owned_planets == 0 {
            0
        } else {
            ((owned_planets + 1) / 2).min(6)
        };
        if owned_live >= max_stations {
            return Err(ConquestError::MaxUpgradeReached);
        }

        if cmd.alloy < 240 || cmd.crystal < 180 || cmd.flux < 55 {
            return Err(ConquestError::InsufficientResources);
        }

        cmd.alloy -= 240;
        cmd.crystal -= 180;
        cmd.flux -= 55;
        env.storage().persistent().set(&cmd_key, &cmd);
        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextStationId)
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&DataKey::NextStationId, &(id + 1));

        let now = env.ledger().sequence();
        let station = SpaceStation {
            id,
            owner: owner.clone(),
            faction: cmd.faction,
            origin_planet,
            x: cx,
            z: cz,
            hp: 24,
            power: 12,
            radius: 46,
            ready_ledger: now + 10,
        };

        stations.push_back(station.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Stations, &stations);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events()
            .publish((symbol_short!("station"), owner), (id, origin_planet, cx, cz));
        Ok(station)
    }

    /// Dispatch a fleet (mission 0 = Conquer/Reinforce, mission 1 = Explore/Scout for bonus resources).
    /// Travel duration depends strictly on Stellar ledger sequence numbers.
    pub fn dispatch_fleet(
        env: Env,
        owner: Address,
        from_planet: u32,
        to_planet: u32,
        ships: u32,
        mission: u32,
    ) -> Result<Fleet, ConquestError> {
        owner.require_auth();
        if from_planet == to_planet {
            return Err(ConquestError::SameOriginAndTarget);
        }
        Self::crank_arrivals(&env)?;

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let cmd_key = DataKey::Commander(owner.clone());
        let cmd = env
            .storage()
            .persistent()
            .get::<DataKey, Commander>(&cmd_key)
            .ok_or(ConquestError::CommanderNotRegistered)?;

        let from_idx = planets
            .iter()
            .position(|p| p.id == from_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let to_idx = planets
            .iter()
            .position(|p| p.id == to_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;

        let mut origin = planets.get(from_idx).unwrap();
        let target = planets.get(to_idx).unwrap();
        if origin.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        let now = env.ledger().sequence();
        let mut opt_cmd = Some(cmd);
        settle_planet(&mut origin, &mut opt_cmd, now);
        let mut updated_cmd = opt_cmd.unwrap();

        if ships == 0 || origin.ships <= ships {
            return Err(ConquestError::InsufficientGarrison);
        }

        origin.ships -= ships;
        updated_cmd.ships_launched += ships;

        let dx = (target.x - origin.x) as i64;
        let dz = (target.z - origin.z) as i64;
        let dist = isqrt(dx * dx + dz * dz);
        let travel_ledgers = calc_travel_ledgers(dist, origin.warp_gate, mission.min(1));

        let fleet_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextFleetId)
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&DataKey::NextFleetId, &(fleet_id + 1));

        let now_ms = env.ledger().timestamp() * 1000;
        let travel_ms = (travel_ledgers as u64) * 4_200;

        let fleet = Fleet {
            id: fleet_id,
            owner: owner.clone(),
            faction: origin.faction,
            from_planet,
            to_planet,
            ships,
            mission: mission.min(1),
            start_ledger: now,
            arrive_ledger: now + travel_ledgers,
            start_ms: now_ms,
            arrive_ms: now_ms + travel_ms,
            is_stealth: false,
            escrow_ships: 0,
            commit_hash: None,
        };

        planets.set(from_idx, origin);
        let mut fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        fleets.push_back(fleet.clone());

        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage().persistent().set(&DataKey::Fleets, &fleets);
        env.storage().persistent().set(&cmd_key, &updated_cmd);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events().publish(
            (symbol_short!("dispatch"), owner),
            (fleet_id, from_planet, to_planet, ships, mission, fleet.arrive_ledger),
        );
        Ok(fleet)
    }

    /// Recall an in-flight fleet back to its origin planet, taking proportional return time
    /// equal to the ledgers already traveled (`(now - start_ledger).max(1)`).
    pub fn cancel_fleet(
        env: Env,
        owner: Address,
        fleet_id: u64,
    ) -> Result<Fleet, ConquestError> {
        owner.require_auth();
        Self::crank_arrivals(&env)?;

        let mut fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        let pos = fleets
            .iter()
            .position(|f| f.id == fleet_id)
            .ok_or(ConquestError::FleetNotFound)? as u32;
        let mut fleet = fleets.get(pos).unwrap();

        if fleet.owner != owner {
            return Err(ConquestError::Unauthorized);
        }
        if fleet.from_planet == u32::MAX {
            return Err(ConquestError::PlanetNotFound);
        }

        let now = env.ledger().sequence();
        if now >= fleet.arrive_ledger {
            return Err(ConquestError::FleetNotFound);
        }

        let return_ledgers = now.saturating_sub(fleet.start_ledger).max(1);
        if fleet.is_stealth {
            fleet.ships = fleet.escrow_ships;
            fleet.escrow_ships = 0;
            fleet.is_stealth = false;
            fleet.commit_hash = None;
        }

        let orig_from = fleet.from_planet;
        let orig_to = fleet.to_planet;
        fleet.from_planet = orig_to;
        fleet.to_planet = orig_from;
        fleet.mission = 0;
        fleet.start_ledger = now;
        fleet.arrive_ledger = now + return_ledgers;
        let now_ms = env.ledger().timestamp() * 1000;
        fleet.start_ms = now_ms;
        fleet.arrive_ms = now_ms + (return_ledgers as u64) * 4_200;

        fleets.set(pos, fleet.clone());
        env.storage().persistent().set(&DataKey::Fleets, &fleets);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events().publish(
            (symbol_short!("recall"), owner),
            (fleet_id, orig_from, fleet.arrive_ledger),
        );
        Ok(fleet)
    }

    /// Launch a cloaked Stealth Fleet using a SHA-256 commitment:
    /// `commit_hash = sha256(ships_u32_le || salt_32_bytes)`.
    /// Escrows `escrow_ships` from `origin` up front so rivals cannot tell whether the fleet is a
    /// 1-ship decoy or full strike, while strictly preventing anyone from forging extra ships!
    pub fn commit_stealth_fleet(
        env: Env,
        owner: Address,
        from_planet: u32,
        to_planet: u32,
        escrow_ships: u32,
        commit_hash: BytesN<32>,
        mission: u32,
    ) -> Result<Fleet, ConquestError> {
        owner.require_auth();
        if from_planet == to_planet {
            return Err(ConquestError::SameOriginAndTarget);
        }
        Self::crank_arrivals(&env)?;

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let from_idx = planets
            .iter()
            .position(|p| p.id == from_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let to_idx = planets
            .iter()
            .position(|p| p.id == to_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;

        let mut origin = planets.get(from_idx).unwrap();
        let target = planets.get(to_idx).unwrap();
        if origin.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        let now = env.ledger().sequence();
        let cmd_key = DataKey::Commander(owner.clone());
        let mut opt_cmd = env.storage().persistent().get::<DataKey, Commander>(&cmd_key);
        settle_planet(&mut origin, &mut opt_cmd, now);
        if let Some(c) = opt_cmd {
            env.storage().persistent().set(&cmd_key, &c);
        }

        if escrow_ships == 0 || origin.ships <= escrow_ships {
            return Err(ConquestError::InsufficientGarrison);
        }
        origin.ships -= escrow_ships;

        let now_ms = env.ledger().timestamp() * 1000;
        let dx = (target.x - origin.x) as i64;
        let dz = (target.z - origin.z) as i64;
        let dist = isqrt(dx * dx + dz * dz);
        let travel_ledgers = calc_travel_ledgers(dist, origin.warp_gate, mission.min(1));

        let fleet_id: u64 = env.storage().instance().get(&DataKey::NextFleetId).unwrap_or(1);
        env.storage().instance().set(&DataKey::NextFleetId, &(fleet_id + 1));

        let fleet = Fleet {
            id: fleet_id,
            owner: owner.clone(),
            faction: origin.faction,
            from_planet,
            to_planet,
            ships: 0, // Exact strike count hidden until reveal!
            mission: mission.min(1),
            start_ledger: now,
            arrive_ledger: now + travel_ledgers,
            start_ms: now_ms,
            arrive_ms: now_ms + (travel_ledgers as u64) * 4_200,
            is_stealth: true,
            escrow_ships,
            commit_hash: Some(commit_hash.clone()),
        };

        let mut fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        fleets.push_back(fleet.clone());
        env.storage().persistent().set(&DataKey::Fleets, &fleets);
        planets.set(from_idx, origin);
        env.storage().persistent().set(&DataKey::Planets, &planets);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);

        env.events().publish(
            (symbol_short!("stealth"), owner),
            (fleet_id, to_planet, escrow_ships, commit_hash, fleet.arrive_ledger),
        );
        Ok(fleet)
    }

    /// Reveal a Stealth Fleet on arrival by supplying `(ships, salt)`.
    /// Enforces `1 <= ships <= escrow_ships` and `sha256(ships_le || salt) == commit_hash`.
    /// Any unused escrowed ships (`escrow_ships - ships`) return safely to the origin planet.
    pub fn reveal_stealth_fleet(
        env: Env,
        owner: Address,
        fleet_id: u64,
        ships: u32,
        salt: BytesN<32>,
    ) -> Result<bool, ConquestError> {
        owner.require_auth();
        let mut fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        let pos = fleets
            .iter()
            .position(|f| f.id == fleet_id && f.is_stealth)
            .ok_or(ConquestError::FleetNotFound)? as u32;
        let mut fleet = fleets.get(pos).unwrap();
        if fleet.owner != owner {
            return Err(ConquestError::Unauthorized);
        }
        if env.ledger().sequence() < fleet.arrive_ledger {
            return Err(ConquestError::RevealTooEarly);
        }
        if ships == 0 || ships > fleet.escrow_ships {
            return Err(ConquestError::InsufficientGarrison);
        }

        let mut preimage = Bytes::new(&env);
        preimage.append(&Bytes::from_array(&env, &ships.to_le_bytes()));
        preimage.append(&Bytes::from_slice(&env, &salt.to_array()));
        let computed = env.crypto().sha256(&preimage);
        if Some(computed.to_bytes()) != fleet.commit_hash {
            return Err(ConquestError::InvalidRevealProof);
        }

        // Refund unused escrowed decoy ships back to origin planet if still owned by player
        let refund = fleet.escrow_ships.saturating_sub(ships);
        if refund > 0 {
            if let Some(mut planets) = env.storage().persistent().get::<DataKey, Vec<PlanetState>>(&DataKey::Planets) {
                if let Some(opos) = planets.iter().position(|p| p.id == fleet.from_planet) {
                    let oidx = opos as u32;
                    let mut orig = planets.get(oidx).unwrap();
                    if orig.owner == Some(owner.clone()) {
                        orig.ships += refund;
                        planets.set(oidx, orig);
                        env.storage().persistent().set(&DataKey::Planets, &planets);
                    }
                }
            }
        }

        fleet.ships = ships;
        fleet.escrow_ships = 0;
        fleet.is_stealth = false;
        fleets.set(pos, fleet);
        env.storage().persistent().set(&DataKey::Fleets, &fleets);
        Self::crank_arrivals(&env)?;
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        Ok(true)
    }

    /// Permissionless crank: settles every arrived fleet across the galaxy on-chain.
    pub fn resolve_arrivals(env: Env) -> Result<u32, ConquestError> {
        let resolved = Self::crank_arrivals(&env)?;
        bump_global_ttl(&env);
        Ok(resolved)
    }

    /// Full authoritative galaxy state projected live to `env.ledger().sequence()`.
    /// Calling `crank_arrivals` here ensures read-only RPC simulations (`get_galaxy`) immediately
    /// reflect conquered planets, resolved battles, and accrued garrisons on the exact arrival ledger!
    pub fn get_galaxy(env: Env) -> Result<GalaxySnapshot, ConquestError> {
        Self::crank_arrivals(&env)?;
        let now = env.ledger().sequence();
        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        for i in 0..planets.len() {
            let mut p = planets.get(i).unwrap();
            if p.owner.is_some() && now > p.last_ledger {
                let mut none_cmd: Option<Commander> = None;
                settle_planet(&mut p, &mut none_cmd, now);
                planets.set(i, p);
            }
        }
        let fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        let motherships: Vec<Mothership> = env
            .storage()
            .persistent()
            .get(&DataKey::Motherships)
            .unwrap_or(Vec::new(&env));
        let stations: Vec<SpaceStation> = env
            .storage()
            .persistent()
            .get(&DataKey::Stations)
            .unwrap_or(Vec::new(&env));
        let seed: u64 = env.storage().instance().get(&DataKey::Seed).unwrap_or(0);
        let total_battles: u32 = env.storage().instance().get(&DataKey::TotalBattles).unwrap_or(0);

        Ok(GalaxySnapshot {
            ledger: now,
            ledger_ms: env.ledger().timestamp() * 1000,
            protocol_version: env.ledger().protocol_version(),
            seed,
            total_battles,
            planets,
            fleets,
            motherships,
            stations,
        })
    }

    pub fn get_commander(env: Env, owner: Address) -> Option<Commander> {
        env.storage().persistent().get(&DataKey::Commander(owner))
    }

    // ---- Feature #3: On-Chain $ASTRAL Game Currency (minted on conquest/exploration) ----

    pub fn astral_balance(env: Env, owner: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::AstralBalance(owner))
            .unwrap_or(0)
    }

    pub fn astral_total_supply(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::AstralTotalSupply)
            .unwrap_or(0)
    }

    pub fn claim_astral_reward(env: Env, owner: Address) -> Result<i128, ConquestError> {
        owner.require_auth();
        let cmd_key = DataKey::Commander(owner.clone());
        let mut cmd: Commander = env
            .storage()
            .persistent()
            .get(&cmd_key)
            .ok_or(ConquestError::CommanderNotRegistered)?;
        let amount = cmd.astral_claimable;
        if amount <= 0 {
            bump_global_ttl(&env);
            bump_player_ttl(&env, &owner);
            return Ok(Self::astral_balance(env, owner));
        }
        cmd.astral_claimable = 0;
        env.storage().persistent().set(&cmd_key, &cmd);

        let bal_key = DataKey::AstralBalance(owner.clone());
        let new_bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0) + amount;
        let supply: i128 = env.storage().instance().get(&DataKey::AstralTotalSupply).unwrap_or(0) + amount;
        env.storage().persistent().set(&bal_key, &new_bal);
        env.storage().instance().set(&DataKey::AstralTotalSupply, &supply);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        env.events().publish((symbol_short!("astral"), owner), (amount, new_bal));
        Ok(new_bal)
    }

    pub fn spend_astral_boost(
        env: Env,
        owner: Address,
        planet_id: u32,
    ) -> Result<PlanetState, ConquestError> {
        owner.require_auth();
        let cost: i128 = 25;
        let bal_key = DataKey::AstralBalance(owner.clone());
        let bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        if bal < cost {
            return Err(ConquestError::InsufficientResources);
        }

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let idx = planets
            .iter()
            .position(|p| p.id == planet_id)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let mut planet = planets.get(idx).unwrap();
        if planet.owner != Some(owner.clone()) {
            return Err(ConquestError::NotPlanetOwner);
        }

        env.storage().persistent().set(&bal_key, &(bal - cost));
        planet.ships += 15;
        planets.set(idx, planet.clone());
        env.storage().persistent().set(&DataKey::Planets, &planets);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        env.events().publish((symbol_short!("boost"), owner), (planet_id, 15u32));
        Ok(planet)
    }

    pub fn astral_transfer(
        env: Env,
        from: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), ConquestError> {
        from.require_auth();
        if amount <= 0 {
            return Err(ConquestError::InsufficientResources);
        }
        let from_key = DataKey::AstralBalance(from.clone());
        let from_bal: i128 = env.storage().persistent().get(&from_key).unwrap_or(0);
        if from_bal < amount {
            return Err(ConquestError::InsufficientResources);
        }
        let to_key = DataKey::AstralBalance(to.clone());
        let to_bal: i128 = env.storage().persistent().get(&to_key).unwrap_or(0);
        env.storage().persistent().set(&from_key, &(from_bal - amount));
        env.storage().persistent().set(&to_key, &(to_bal + amount));
        bump_global_ttl(&env);
        bump_player_ttl(&env, &from);
        bump_player_ttl(&env, &to);
        env.events().publish((symbol_short!("xfer"), from, to), amount);
        Ok(())
    }

    // ---- On-Chain AI Admiral Doctrine (Offline Persistent Defense + Delegated Caps) ----

    /// Owner signs once to store their autonomous AI Admiral guardrails on Soroban.
    pub fn set_admiral_doctrine(
        env: Env,
        owner: Address,
        delegate_agent: Address,
        active: bool,
        posture: u32,
        auto_defend_ratio: u32,
        max_alloy_spend: i128,
        max_astral_spend: i128,
        ttl_ledgers: u32,
    ) -> AdmiralDoctrine {
        owner.require_auth();
        let capped_ttl = ttl_ledgers.clamp(50, 17_280);
        let doctrine = AdmiralDoctrine {
            owner: owner.clone(),
            delegate_agent: delegate_agent.clone(),
            active,
            posture: posture.min(3),
            auto_defend_ratio: auto_defend_ratio.clamp(25, 75),
            max_alloy_spend: max_alloy_spend.max(0),
            max_astral_spend: max_astral_spend.max(0),
            alloy_spent: 0,
            astral_spent: 0,
            ships_dispatched: 0,
            expires_ledger: env.ledger().sequence() + capped_ttl,
        };
        let key = DataKey::Doctrine(owner.clone());
        env.storage().persistent().set(&key, &doctrine);
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        env.events().publish(
            (symbol_short!("doctrine"), owner),
            (delegate_agent, active, doctrine.posture, doctrine.expires_ledger),
        );
        doctrine
    }

    pub fn get_admiral_doctrine(env: Env, owner: Address) -> Option<AdmiralDoctrine> {
        env.storage().persistent().get(&DataKey::Doctrine(owner))
    }

    /// Delegated AI Agent executes an automated defense/expansion order strictly within the
    /// player's on-chain stored AdmiralDoctrine guardrails and spending caps.
    /// action_kind: 0 = Scramble Fleet, 1 = Emergency $ASTRAL Drop (+15 ships), 2 = Auto-Build Shield
    pub fn execute_doctrine_order(
        env: Env,
        agent: Address,
        owner: Address,
        action_kind: u32,
        from_planet: u32,
        to_planet: u32,
        ships: u32,
    ) -> Result<u32, ConquestError> {
        agent.require_auth();
        Self::crank_arrivals(&env)?;

        let doc_key = DataKey::Doctrine(owner.clone());
        let mut doc: AdmiralDoctrine = env
            .storage()
            .persistent()
            .get(&doc_key)
            .ok_or(ConquestError::DoctrineInactive)?;
        if !doc.active {
            return Err(ConquestError::DoctrineInactive);
        }
        if doc.delegate_agent != agent {
            return Err(ConquestError::Unauthorized);
        }
        let now = env.ledger().sequence();
        if now > doc.expires_ledger {
            return Err(ConquestError::DoctrineExpired);
        }

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;

        let res = Self::apply_doctrine_action(
            &env,
            &owner,
            &doc_key,
            &mut doc,
            &mut planets,
            now,
            action_kind,
            from_planet,
            to_planet,
            ships,
        )?;

        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        Ok(res)
    }

    /// Read-only on-chain inference preview of the integer Neural Network Tactical Admiral.
    /// Returns `Some((action_kind, from_planet, to_planet, ships, score))` without mutating state,
    /// or `None` if the doctrine is inactive/expired or the highest-scoring neural choice is Hold.
    pub fn preview_neural_admiral(
        env: Env,
        owner: Address,
    ) -> Option<(u32, u32, u32, u32, i32)> {
        let doc: AdmiralDoctrine = env
            .storage()
            .persistent()
            .get(&DataKey::Doctrine(owner.clone()))?;
        let now = env.ledger().sequence();
        if !doc.active || now > doc.expires_ledger {
            return None;
        }
        let planets: Vec<PlanetState> = env.storage().persistent().get(&DataKey::Planets)?;
        let fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        let opt_cmd: Option<Commander> = env
            .storage()
            .persistent()
            .get(&DataKey::Commander(owner.clone()));
        let astral_bal: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::AstralBalance(owner.clone()))
            .unwrap_or(0);

        admiral_nn::decide_best_order(
            &owner,
            &doc,
            &planets,
            &fleets,
            &opt_cmd,
            astral_bal,
            now,
        )
        .map(|d| (d.action_kind, d.from_planet, d.to_planet, d.ships, d.score))
    }

    /// Autonomous On-Chain Neural Admiral turn: runs the 2-layer fixed-point `i32` MLP directly
    /// inside Soroban WASM over live galaxy state and executes the top-scoring legal tactical move.
    /// Returns `Ok(0)` when the neural network elects to Hold / Stand By.
    pub fn execute_neural_admiral_turn(
        env: Env,
        agent: Address,
        owner: Address,
    ) -> Result<u32, ConquestError> {
        agent.require_auth();
        Self::crank_arrivals(&env)?;

        let doc_key = DataKey::Doctrine(owner.clone());
        let mut doc: AdmiralDoctrine = env
            .storage()
            .persistent()
            .get(&doc_key)
            .ok_or(ConquestError::DoctrineInactive)?;
        if !doc.active {
            return Err(ConquestError::DoctrineInactive);
        }
        if doc.delegate_agent != agent {
            return Err(ConquestError::Unauthorized);
        }
        let now = env.ledger().sequence();
        if now > doc.expires_ledger {
            return Err(ConquestError::DoctrineExpired);
        }

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        let opt_cmd: Option<Commander> = env
            .storage()
            .persistent()
            .get(&DataKey::Commander(owner.clone()));
        let astral_bal: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::AstralBalance(owner.clone()))
            .unwrap_or(0);

        let Some(decision) = admiral_nn::decide_best_order(
            &owner,
            &doc,
            &planets,
            &fleets,
            &opt_cmd,
            astral_bal,
            now,
        ) else {
            bump_global_ttl(&env);
            bump_player_ttl(&env, &owner);
            return Ok(0);
        };

        let res = Self::apply_doctrine_action(
            &env,
            &owner,
            &doc_key,
            &mut doc,
            &mut planets,
            now,
            decision.action_kind,
            decision.from_planet,
            decision.to_planet,
            decision.ships,
        )?;

        env.events().publish(
            (symbol_short!("nn_act"), owner.clone()),
            (
                decision.action_kind,
                decision.from_planet,
                decision.to_planet,
                decision.ships,
                decision.score,
            ),
        );
        bump_global_ttl(&env);
        bump_player_ttl(&env, &owner);
        Ok(res)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_doctrine_action(
        env: &Env,
        owner: &Address,
        doc_key: &DataKey,
        doc: &mut AdmiralDoctrine,
        planets: &mut Vec<PlanetState>,
        now: u32,
        action_kind: u32,
        from_planet: u32,
        to_planet: u32,
        ships: u32,
    ) -> Result<u32, ConquestError> {
        match action_kind {
            0 => {
                // Automated fleet dispatch capped by `auto_defend_ratio` and strictly gated by `doc.posture`
                if from_planet == to_planet {
                    return Err(ConquestError::SameOriginAndTarget);
                }
                let f_idx = planets
                    .iter()
                    .position(|p| p.id == from_planet)
                    .ok_or(ConquestError::PlanetNotFound)? as u32;
                let t_idx = planets
                    .iter()
                    .position(|p| p.id == to_planet)
                    .ok_or(ConquestError::PlanetNotFound)? as u32;
                let mut origin = planets.get(f_idx).unwrap();
                let target = planets.get(t_idx).unwrap();
                if origin.owner != Some(owner.clone()) {
                    return Err(ConquestError::NotPlanetOwner);
                }

                // Contract-enforced posture & destination authorization:
                let is_owned_target = target.owner == Some(owner.clone());
                match doc.posture {
                    0 => {
                        // Defensive: may ONLY reinforce worlds already owned by `owner`
                        if !is_owned_target {
                            return Err(ConquestError::Unauthorized);
                        }
                    }
                    1 => {
                        // Expansionist: may reinforce owned worlds OR colonize unclaimed neutral worlds
                        if !is_owned_target && target.owner.is_some() {
                            return Err(ConquestError::Unauthorized);
                        }
                    }
                    2 => {
                        // Relic Hunter: may reinforce owned worlds OR strike Core/Inner Relic worlds (orbit_ring <= 1)
                        if !is_owned_target && planet_orbit_ring(&target) > 1 {
                            return Err(ConquestError::Unauthorized);
                        }
                    }
                    3 => {
                        // Aggressive Raider: may dispatch to any non-self target within `auto_defend_ratio`
                    }
                    _ => return Err(ConquestError::Unauthorized),
                }

                let cmd_key = DataKey::Commander(owner.clone());
                let mut opt_cmd = env.storage().persistent().get::<DataKey, Commander>(&cmd_key);
                settle_planet(&mut origin, &mut opt_cmd, now);

                let avail_above_floor = origin.ships.saturating_sub(10);
                let max_send = ((origin.ships.saturating_sub(1) * doc.auto_defend_ratio) / 100)
                    .min(avail_above_floor);
                let send = ships.min(max_send);
                if send == 0 {
                    return Err(ConquestError::InsufficientGarrison);
                }
                let epoch_ship_cap = doc.auto_defend_ratio * 2;
                if doc.ships_dispatched.saturating_add(send) > epoch_ship_cap {
                    return Err(ConquestError::DoctrineCapExceeded);
                }
                doc.ships_dispatched += send;
                env.storage().persistent().set(doc_key, doc);

                origin.ships -= send;
                if let Some(mut c) = opt_cmd {
                    c.ships_launched += send;
                    env.storage().persistent().set(&cmd_key, &c);
                }
                planets.set(f_idx, origin.clone());

                let dx = (target.x - origin.x) as i64;
                let dz = (target.z - origin.z) as i64;
                let dist = isqrt(dx * dx + dz * dz);
                let travel = calc_travel_ledgers(dist, origin.warp_gate, 0);
                let fid: u64 = env.storage().instance().get(&DataKey::NextFleetId).unwrap_or(1);
                env.storage().instance().set(&DataKey::NextFleetId, &(fid + 1));

                let now_ms = env.ledger().timestamp() * 1000;
                let fleet = Fleet {
                    id: fid,
                    owner: owner.clone(),
                    faction: origin.faction,
                    from_planet,
                    to_planet,
                    ships: send,
                    mission: 0,
                    start_ledger: now,
                    arrive_ledger: now + travel,
                    start_ms: now_ms,
                    arrive_ms: now_ms + (travel as u64) * 4_200,
                    is_stealth: false,
                    escrow_ships: 0,
                    commit_hash: None,
                };
                let mut fleets: Vec<Fleet> = env
                    .storage()
                    .persistent()
                    .get(&DataKey::Fleets)
                    .unwrap_or(Vec::new(env));
                fleets.push_back(fleet);
                env.storage().persistent().set(&DataKey::Planets, planets);
                env.storage().persistent().set(&DataKey::Fleets, &fleets);
                env.events()
                    .publish((symbol_short!("ai_move"), owner.clone()), (from_planet, to_planet, send));
                Ok(send)
            }
            1 => {
                // Emergency $ASTRAL Drop (+15 ships) strictly bounded by `max_astral_spend`
                let cost: i128 = 25;
                if doc.astral_spent + cost > doc.max_astral_spend {
                    return Err(ConquestError::DoctrineCapExceeded);
                }
                let bal_key = DataKey::AstralBalance(owner.clone());
                let bal: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
                if bal < cost {
                    return Err(ConquestError::InsufficientResources);
                }
                let idx = planets
                    .iter()
                    .position(|p| p.id == from_planet)
                    .ok_or(ConquestError::PlanetNotFound)? as u32;
                let mut planet = planets.get(idx).unwrap();
                if planet.owner != Some(owner.clone()) {
                    return Err(ConquestError::NotPlanetOwner);
                }
                doc.astral_spent += cost;
                env.storage().persistent().set(doc_key, doc);
                env.storage().persistent().set(&bal_key, &(bal - cost));
                planet.ships += 15;
                planets.set(idx, planet);
                env.storage().persistent().set(&DataKey::Planets, planets);
                env.events()
                    .publish((symbol_short!("ai_drop"), owner.clone()), (from_planet, 15u32));
                Ok(15)
            }
            2 => {
                // Automated Shield reinforcement strictly bounded by `max_alloy_spend`
                let idx = planets
                    .iter()
                    .position(|p| p.id == from_planet)
                    .ok_or(ConquestError::PlanetNotFound)? as u32;
                let mut planet = planets.get(idx).unwrap();
                if planet.owner != Some(owner.clone()) {
                    return Err(ConquestError::NotPlanetOwner);
                }
                if planet.shield >= 3 {
                    return Err(ConquestError::MaxUpgradeReached);
                }
                let cost_a = match planet.shield {
                    0 => 75i128,
                    1 => 170i128,
                    _ => 320i128,
                };
                if doc.alloy_spent + cost_a > doc.max_alloy_spend {
                    return Err(ConquestError::DoctrineCapExceeded);
                }
                let cmd_key = DataKey::Commander(owner.clone());
                let cmd: Commander = env
                    .storage()
                    .persistent()
                    .get(&cmd_key)
                    .ok_or(ConquestError::CommanderNotRegistered)?;
                let mut opt_cmd = Some(cmd);
                settle_planet(&mut planet, &mut opt_cmd, now);
                let mut cmd = opt_cmd.unwrap();
                if cmd.alloy < cost_a {
                    return Err(ConquestError::InsufficientResources);
                }
                cmd.alloy -= cost_a;
                doc.alloy_spent += cost_a;
                planet.shield += 1;
                planets.set(idx, planet.clone());
                env.storage().persistent().set(&cmd_key, &cmd);
                env.storage().persistent().set(doc_key, doc);
                env.storage().persistent().set(&DataKey::Planets, planets);
                env.events()
                    .publish((symbol_short!("ai_shld"), owner.clone()), (from_planet, planet.shield));
                Ok(planet.shield)
            }
            _ => Err(ConquestError::InvalidUpgrade),
        }
    }

    fn crank_arrivals(env: &Env) -> Result<u32, ConquestError> {
        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(env));
        let mut stations: Vec<SpaceStation> = env
            .storage()
            .persistent()
            .get(&DataKey::Stations)
            .unwrap_or(Vec::new(env));
        let mut stations_modified = false;

        let now = env.ledger().sequence();
        let mut remaining = Vec::new(env);
        let mut resolved = 0u32;
        let mut battles: u32 = env.storage().instance().get(&DataKey::TotalBattles).unwrap_or(0);

        for mut f in fleets.iter() {
            // Unrevealed stealth fleets remain hidden in orbit until their owner proves the commitment
            if f.arrive_ledger > now || f.is_stealth {
                remaining.push_back(f);
                continue;
            }
            resolved += 1;

            if let Some(pos) = planets.iter().position(|p| p.id == f.to_planet) {
                let idx = pos as u32;
                let mut target = planets.get(idx).unwrap();

                if f.mission == 1 {
                    // Exploration / Scout mission: award discovery cache and return ships to origin
                    let atk_key = DataKey::Commander(f.owner.clone());
                    if let Some(mut cmd) = env.storage().persistent().get::<DataKey, Commander>(&atk_key) {
                        let first_time = target.explored_by.is_none();
                        let rich = target.richness as i128;
                        if first_time {
                            target.explored_by = Some(f.owner.clone());
                            cmd.alloy += 22 * rich;
                            cmd.crystal += 20 * rich;
                            cmd.flux += 8 * rich;
                            cmd.worlds_explored += 1;
                        } else {
                            cmd.alloy += 6 * rich;
                            cmd.crystal += 6 * rich;
                        }
                        env.storage().persistent().set(&atk_key, &cmd);
                    }
                    // Scout ships join friendly origin or target if owned
                    if target.owner == Some(f.owner.clone()) {
                        target.ships += f.ships;
                    } else if let Some(opos) = planets.iter().position(|p| p.id == f.from_planet) {
                        let oidx = opos as u32;
                        let mut orig = planets.get(oidx).unwrap();
                        if orig.owner == Some(f.owner.clone()) {
                            orig.ships += f.ships;
                            planets.set(oidx, orig);
                        }
                    }
                    planets.set(idx, target);
                    env.events().publish(
                        (symbol_short!("explored"), f.owner),
                        (f.to_planet, f.arrive_ledger),
                    );
                    continue;
                }

                // Mid-flight Deep-Space Defense Station interception for offensive fleets
                if f.mission == 0 && f.ships > 0 && !stations.is_empty() {
                    let (ox, oz) = if f.from_planet != u32::MAX {
                        if let Some(opos) = planets.iter().position(|p| p.id == f.from_planet) {
                            let orig = planets.get(opos as u32).unwrap();
                            (orig.x, orig.z)
                        } else {
                            (target.x + 120, target.z)
                        }
                    } else {
                        (target.x + 120, target.z)
                    };

                    for s_idx in 0..stations.len() {
                        let mut st = stations.get(s_idx).unwrap();
                        if st.hp > 0
                            && st.owner != f.owner
                            && segment_hits_circle(
                                ox as i64,
                                oz as i64,
                                target.x as i64,
                                target.z as i64,
                                st.x as i64,
                                st.z as i64,
                                st.radius as i64,
                            )
                        {
                            let (intercept, hull_dmg) = if now < st.ready_ledger {
                                (0u32, f.ships.saturating_mul(2).min(st.hp))
                            } else {
                                (
                                    f.ships.min(st.power).min(st.hp),
                                    (f.ships / 2).max(1).min(st.hp),
                                )
                            };
                            f.ships = f.ships.saturating_sub(intercept);
                            st.hp = st.hp.saturating_sub(hull_dmg);
                            stations.set(s_idx, st.clone());
                            stations_modified = true;
                            env.events().publish(
                                (symbol_short!("st_hit"), st.owner.clone()),
                                (st.id, intercept, st.hp),
                            );
                            if f.ships == 0 {
                                break;
                            }
                        }
                    }

                    if f.ships == 0 {
                        continue;
                    }
                }

                // Settle defender before combat
                if let Some(def_owner) = target.owner.clone() {
                    let def_key = DataKey::Commander(def_owner);
                    let mut def_cmd = env.storage().persistent().get::<DataKey, Commander>(&def_key);
                    settle_planet(&mut target, &mut def_cmd, f.arrive_ledger);
                    if let Some(c) = def_cmd {
                        env.storage().persistent().set(&def_key, &c);
                    }
                } else {
                    target.last_ledger = f.arrive_ledger;
                }

                if target.owner == Some(f.owner.clone()) {
                    let cap = 180 + target.shipyard * 50;
                    target.ships = (target.ships + f.ships).min(cap);
                } else {
                    battles += 1;
                    let shield_pct =
                        100u32 + target.shield * 28 + if target.biome == 3 { 15 } else { 0 };
                    let eff_defense = (target.ships * shield_pct + 99) / 100;

                    if f.ships > eff_defense {
                        let survivors = ((f.ships - eff_defense) * 100 / shield_pct).max(1);
                        target.owner = Some(f.owner.clone());
                        target.faction = f.faction;
                        target.ships = survivors;
                        target.explored_by = Some(f.owner.clone());
                        target.last_ledger = f.arrive_ledger;

                        let atk_key = DataKey::Commander(f.owner.clone());
                        if let Some(mut atk_cmd) =
                            env.storage().persistent().get::<DataKey, Commander>(&atk_key)
                        {
                            atk_cmd.flux += 12 + (target.richness * 3) as i128;
                            atk_cmd.astral_claimable += if target.biome == 4 { 50 } else { 15 };
                            atk_cmd.worlds_captured += 1;
                            env.storage().persistent().set(&atk_key, &atk_cmd);
                        }

                        env.events().publish(
                            (symbol_short!("capture"), f.owner),
                            (f.to_planet, survivors, f.arrive_ledger),
                        );
                    } else {
                        let rem = ((eff_defense - f.ships) * 100 / shield_pct).max(1);
                        target.ships = rem;
                        env.events().publish(
                            (symbol_short!("repel"), f.to_planet),
                            (target.ships, f.arrive_ledger),
                        );
                    }
                }
                planets.set(idx, target);
            }
        }

        if stations_modified {
            let mut live_stations = Vec::new(env);
            for st in stations.iter() {
                if st.hp > 0 {
                    live_stations.push_back(st);
                }
            }
            env.storage()
                .persistent()
                .set(&DataKey::Stations, &live_stations);
        }

        if resolved > 0 {
            env.storage().persistent().set(&DataKey::Planets, &planets);
            env.storage().persistent().set(&DataKey::Fleets, &remaining);
            env.storage().instance().set(&DataKey::TotalBattles, &battles);
            bump_global_ttl(env);
        }
        Ok(resolved)
    }
}

#[cfg(test)]
mod test;
