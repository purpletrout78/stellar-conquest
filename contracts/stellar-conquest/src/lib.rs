#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Env, Vec,
};

const PERSISTENT_BUMP: u32 = 120_960; // ~7 days of ledgers
const PERSISTENT_THRESHOLD: u32 = 60_480;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ConquestError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    UnauthorizedSession = 3,
    PlanetNotFound = 4,
    NotPlanetOwner = 5,
    PlanetAlreadyClaimed = 6,
    CommanderNotRegistered = 7,
    InsufficientResources = 8,
    InsufficientGarrison = 9,
    InvalidUpgrade = 10,
    MaxUpgradeReached = 11,
    SameOriginAndTarget = 12,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Seed,
    NextFleetId,
    Planets,
    Fleets,
    Commander(Address),
    Session(Address, Address), // (owner, delegate_key)
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionAuth {
    pub owner: Address,
    pub delegate: Address,
    pub expires_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Commander {
    pub owner: Address,
    pub faction: u32,
    pub alloy: i128,
    pub crystal: i128,
    pub flux: i128,
    pub joined_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanetInit {
    pub id: u32,
    pub x: i32,
    pub z: i32,
    pub biome: u32, // 0=Terran, 1=Forge, 2=Crystal, 3=Cryo, 4=PulsarRelic
    pub neutral_ships: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanetState {
    pub id: u32,
    pub x: i32,
    pub z: i32,
    pub biome: u32,
    pub owner: Option<Address>,
    pub faction: u32, // 0 = neutral, 1..=4 = empire factions
    pub ships: u32,
    pub extractor: u32,
    pub shipyard: u32,
    pub shield: u32,
    pub warp_gate: u32,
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
    pub start_ledger: u32,
    pub arrive_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GalaxySnapshot {
    pub ledger: u32,
    pub seed: u64,
    pub planets: Vec<PlanetState>,
    pub fleets: Vec<Fleet>,
}

fn isqrt(n: i64) -> i64 {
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

fn biome_rates(biome: u32) -> (i128, i128, i128, u32) {
    // Returns (alloy_per_ledger, crystal_per_ledger, flux_per_ledger, base_ships_per_2_ledgers)
    match biome {
        0 => (6, 5, 1, 2),  // Terran: balanced colony
        1 => (10, 3, 1, 3), // Forge: heavy alloy & ship output
        2 => (4, 10, 2, 1), // Crystalline: high energy crystal yield
        3 => (5, 7, 3, 2),  // Cryo: research & strong natural defense
        _ => (12, 12, 6, 4), // Pulsar Relic: central precursor prize world
    }
}

fn settle_planet(planet: &mut PlanetState, commander: &mut Option<Commander>, now: u32) {
    if now <= planet.last_ledger {
        return;
    }
    let elapsed = now - planet.last_ledger;
    planet.last_ledger = now;

    if planet.owner.is_none() {
        return;
    }

    let (base_a, base_c, base_f, base_ships) = biome_rates(planet.biome);
    let ext_bonus = 100i128 + (planet.extractor as i128) * 45;
    if let Some(cmd) = commander.as_mut() {
        cmd.alloy += (base_a * ext_bonus * (elapsed as i128)) / 100;
        cmd.crystal += (base_c * ext_bonus * (elapsed as i128)) / 100;
        cmd.flux += (base_f * (100 + (planet.extractor as i128) * 25) * (elapsed as i128)) / 100;
    }

    let ship_gain = ((base_ships + planet.shipyard * 2) * elapsed) / 2;
    let cap = 120 + planet.shipyard * 45;
    if planet.ships < cap {
        planet.ships = (planet.ships + ship_gain).min(cap);
    }
}

fn verify_actor(env: &Env, actor: &Address, owner: &Address) -> Result<(), ConquestError> {
    actor.require_auth();
    if actor == owner {
        return Ok(());
    }
    let key = DataKey::Session(owner.clone(), actor.clone());
    if let Some(sess) = env
        .storage()
        .persistent()
        .get::<DataKey, SessionAuth>(&key)
    {
        if env.ledger().sequence() <= sess.expires_ledger {
            env.storage()
                .persistent()
                .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
            return Ok(());
        }
    }
    Err(ConquestError::UnauthorizedSession)
}

#[contract]
pub struct StellarConquestContract;

#[contractimpl]
impl StellarConquestContract {
    /// Initialize the galaxy map with deterministic planetary coordinates & biomes.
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
                owner: None,
                faction: 0,
                ships: p.neutral_ships,
                extractor: 0,
                shipyard: 0,
                shield: 0,
                warp_gate: 0,
                last_ledger: now,
            });
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Seed, &seed);
        env.storage().instance().set(&DataKey::NextFleetId, &1u64);
        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage()
            .persistent()
            .set(&DataKey::Fleets, &Vec::<Fleet>::new(&env));
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Planets, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Fleets, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);

        Ok(planets.len())
    }

    /// 2026 Mixtape Delegated Auth: authorize a fast ephemeral session keypair
    /// so point-and-click RTS orders sign immediately without browser popups.
    pub fn delegate_session(
        env: Env,
        owner: Address,
        delegate: Address,
        ttl_ledgers: u32,
    ) -> SessionAuth {
        owner.require_auth();
        let capped_ttl = ttl_ledgers.min(17_280).max(20);
        let expires_ledger = env.ledger().sequence() + capped_ttl;
        let auth = SessionAuth {
            owner: owner.clone(),
            delegate: delegate.clone(),
            expires_ledger,
        };
        let key = DataKey::Session(owner, delegate);
        env.storage().persistent().set(&key, &auth);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
        auth
    }

    /// Register a commander and occupy an unclaimed frontier homeworld.
    pub fn join_galaxy(
        env: Env,
        actor: Address,
        owner: Address,
        faction: u32,
        home_planet: u32,
    ) -> Result<Commander, ConquestError> {
        verify_actor(&env, &actor, &owner)?;
        Self::crank_arrivals(&env)?;

        let mut planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;

        let idx = planets
            .iter()
            .position(|p| p.id == home_planet)
            .ok_or(ConquestError::PlanetNotFound)? as u32;
        let mut home = planets.get(idx).unwrap();
        if home.owner.is_some() && home.owner != Some(owner.clone()) {
            return Err(ConquestError::PlanetAlreadyClaimed);
        }

        let now = env.ledger().sequence();
        let safe_faction = if faction == 0 { 1 } else { faction.min(4) };
        home.owner = Some(owner.clone());
        home.faction = safe_faction;
        home.ships = home.ships.max(28);
        home.extractor = home.extractor.max(1);
        home.shipyard = home.shipyard.max(1);
        home.last_ledger = now;
        planets.set(idx, home);

        let cmd_key = DataKey::Commander(owner.clone());
        let cmd = env
            .storage()
            .persistent()
            .get::<DataKey, Commander>(&cmd_key)
            .unwrap_or(Commander {
                owner: owner.clone(),
                faction: safe_faction,
                alloy: 120,
                crystal: 90,
                flux: 25,
                joined_ledger: now,
            });

        env.storage().persistent().set(&DataKey::Planets, &planets);
        env.storage().persistent().set(&cmd_key, &cmd);
        env.storage()
            .persistent()
            .extend_ttl(&cmd_key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);

        env.events()
            .publish((symbol_short!("join"), owner), (home_planet, safe_faction, now));
        Ok(cmd)
    }

    /// Settle ledger-accrued resources and shipyard production for a controlled planet.
    pub fn harvest_planet(
        env: Env,
        actor: Address,
        owner: Address,
        planet_id: u32,
    ) -> Result<Commander, ConquestError> {
        verify_actor(&env, &actor, &owner)?;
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
        Ok(updated_cmd)
    }

    /// Upgrade planetary infrastructure or commission an immediate fleet surge.
    /// kind: 0 = Extractor, 1 = Shipyard, 2 = Aegis Shield, 3 = Warp Gate, 4 = Surge (+12 ships)
    pub fn upgrade_planet(
        env: Env,
        actor: Address,
        owner: Address,
        planet_id: u32,
        kind: u32,
    ) -> Result<PlanetState, ConquestError> {
        verify_actor(&env, &actor, &owner)?;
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

        let (cost_a, cost_c, cost_f) = match kind {
            0 => {
                if planet.extractor >= 3 {
                    return Err(ConquestError::MaxUpgradeReached);
                }
                let lvl = (planet.extractor + 1) as i128;
                (35 * lvl, 20 * lvl, 0)
            }
            1 => {
                if planet.shipyard >= 3 {
                    return Err(ConquestError::MaxUpgradeReached);
                }
                let lvl = (planet.shipyard + 1) as i128;
                (45 * lvl, 25 * lvl, 0)
            }
            2 => {
                if planet.shield >= 3 {
                    return Err(ConquestError::MaxUpgradeReached);
                }
                let lvl = (planet.shield + 1) as i128;
                (30 * lvl, 45 * lvl, 0)
            }
            3 => {
                if planet.warp_gate >= 1 {
                    return Err(ConquestError::MaxUpgradeReached);
                }
                (60, 70, 15)
            }
            4 => (40, 25, 0),
            5 => (20, 20, 30),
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

        env.events()
            .publish((symbol_short!("upgrade"), owner), (planet_id, kind, now));
        Ok(planet)
    }

    /// Dispatch a fleet across deep space. Travel duration is measured strictly in
    /// Stellar ledger sequence numbers so all players interpolate movement in real time.
    pub fn dispatch_fleet(
        env: Env,
        actor: Address,
        owner: Address,
        from_planet: u32,
        to_planet: u32,
        ships: u32,
    ) -> Result<Fleet, ConquestError> {
        if from_planet == to_planet {
            return Err(ConquestError::SameOriginAndTarget);
        }
        verify_actor(&env, &actor, &owner)?;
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
        let updated_cmd = opt_cmd.unwrap();

        if ships == 0 || origin.ships <= ships {
            // At least 1 garrison ship stays behind to hold planetary control
            return Err(ConquestError::InsufficientGarrison);
        }

        origin.ships -= ships;
        let dx = (target.x - origin.x) as i64;
        let dz = (target.z - origin.z) as i64;
        let dist = isqrt(dx * dx + dz * dz);
        // Galaxy coords span roughly [-220..220]; 1 ledger per ~55 units (min 2, max 10 ledgers)
        let speed_div = if origin.warp_gate > 0 { 82 } else { 54 };
        let travel_ledgers = (((dist + speed_div - 1) / speed_div) as u32).clamp(2, 12);

        let fleet_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextFleetId)
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&DataKey::NextFleetId, &(fleet_id + 1));

        let fleet = Fleet {
            id: fleet_id,
            owner: owner.clone(),
            faction: origin.faction,
            from_planet,
            to_planet,
            ships,
            start_ledger: now,
            arrive_ledger: now + travel_ledgers,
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

        env.events().publish(
            (symbol_short!("dispatch"), owner),
            (fleet_id, from_planet, to_planet, ships, fleet.arrive_ledger),
        );
        Ok(fleet)
    }

    /// Permissionless crank: resolves all fleets whose `arrive_ledger <= current_ledger`.
    pub fn resolve_arrivals(env: Env) -> Result<u32, ConquestError> {
        Self::crank_arrivals(&env)
    }

    /// Read full live galaxy state for real-time Three.js client interpolation.
    pub fn get_galaxy(env: Env) -> Result<GalaxySnapshot, ConquestError> {
        let planets: Vec<PlanetState> = env
            .storage()
            .persistent()
            .get(&DataKey::Planets)
            .ok_or(ConquestError::NotInitialized)?;
        let fleets: Vec<Fleet> = env
            .storage()
            .persistent()
            .get(&DataKey::Fleets)
            .unwrap_or(Vec::new(&env));
        let seed: u64 = env.storage().instance().get(&DataKey::Seed).unwrap_or(0);

        Ok(GalaxySnapshot {
            ledger: env.ledger().sequence(),
            seed,
            planets,
            fleets,
        })
    }

    /// Read a commander's resource treasury.
    pub fn get_commander(env: Env, owner: Address) -> Option<Commander> {
        env.storage().persistent().get(&DataKey::Commander(owner))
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

        let now = env.ledger().sequence();
        let mut remaining = Vec::new(env);
        let mut resolved = 0u32;

        for f in fleets.iter() {
            if f.arrive_ledger > now {
                remaining.push_back(f);
                continue;
            }
            resolved += 1;

            if let Some(pos) = planets.iter().position(|p| p.id == f.to_planet) {
                let idx = pos as u32;
                let mut target = planets.get(idx).unwrap();

                // Settle defender up to the exact arrival ledger before resolving battle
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
                    // Friendly reinforcement
                    let cap = 160 + target.shipyard * 50;
                    target.ships = (target.ships + f.ships).min(cap);
                } else {
                    // Orbital combat: shields & cryo biome boost defender resilience
                    let shield_pct = 100u32
                        + target.shield * 28
                        + if target.biome == 3 { 15 } else { 0 };
                    let eff_defense = (target.ships * shield_pct + 99) / 100;

                    if f.ships > eff_defense {
                        let survivors = ((f.ships - eff_defense) * 100 / shield_pct).max(1);
                        target.owner = Some(f.owner.clone());
                        target.faction = f.faction;
                        target.ships = survivors;
                        target.last_ledger = f.arrive_ledger;

                        // Award conquest flux bounty to attacker
                        let atk_key = DataKey::Commander(f.owner.clone());
                        if let Some(mut atk_cmd) =
                            env.storage().persistent().get::<DataKey, Commander>(&atk_key)
                        {
                            atk_cmd.flux += 12;
                            env.storage().persistent().set(&atk_key, &atk_cmd);
                        }

                        env.events().publish(
                            (symbol_short!("capture"), f.owner),
                            (f.to_planet, survivors, f.arrive_ledger),
                        );
                    } else {
                        let remaining_def =
                            ((eff_defense - f.ships) * 100 / shield_pct).max(if eff_defense == f.ships { 1 } else { 1 });
                        target.ships = remaining_def;
                        env.events().publish(
                            (symbol_short!("repel"), f.to_planet),
                            (target.ships, f.arrive_ledger),
                        );
                    }
                }

                planets.set(idx, target);
            }
        }

        if resolved > 0 {
            env.storage().persistent().set(&DataKey::Planets, &planets);
            env.storage().persistent().set(&DataKey::Fleets, &remaining);
        }
        Ok(resolved)
    }
}

#[cfg(test)]
mod test;
