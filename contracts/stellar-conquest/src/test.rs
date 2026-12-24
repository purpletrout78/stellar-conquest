#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    vec, Address, Env,
};

#[test]
fn test_spiral_galaxy_explore_and_conquer() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.sequence_number = 10_000);

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 0,
            x: 0,
            z: 0,
            biome: 4, // Core Relic (orbit_ring = 0)
            neutral_ships: 24,
            richness: 3,
        },
        PlanetInit {
            id: 1,
            x: 160,
            z: 0,
            biome: 0,
            neutral_ships: 10,
            richness: 2,
        },
        PlanetInit {
            id: 2,
            x: 240,
            z: 40,
            biome: 2,
            neutral_ships: 12,
            richness: 3,
        },
        PlanetInit {
            id: 3,
            x: 340,
            z: 80,
            biome: 0, // Outer neutral planet (orbit_ring = 2)
            neutral_ships: 5,
            richness: 2,
        },
    ];

    assert_eq!(client.init_galaxy(&admin, &2026u64, &inits), 4);

    // 1. Verify existing player cannot claim a free second planet!
    client.join_galaxy(&alice, &1, &1);
    client.join_galaxy(&alice, &1, &2); // idempotent re-entry — must NOT claim planet 2!
    assert_eq!(client.get_galaxy().planets.get(2).unwrap().owner, None);

    // 2. Verify Bob joining Faction 1 when planet 1 is taken auto-assigns an unclaimed planet cleanly!
    client.join_galaxy(&bob, &1, &1);
    assert_eq!(client.get_galaxy().planets.get(2).unwrap().owner, Some(bob.clone()));

    // 3. Verify welcome 40 $ASTRAL is immediately spendable without needing an extra claim!
    assert_eq!(client.astral_balance(&alice), 40);

    // 4. Verify stealth escrow prevents ship forging (committing 100 ships when only 10 escrowed fails!)
    let salt = BytesN::from_array(&env, &[7u8; 32]);
    let mut pre = Bytes::new(&env);
    pre.append(&Bytes::from_array(&env, &100u32.to_le_bytes()));
    pre.append(&Bytes::from_slice(&env, &salt.to_array()));
    let forged_hash = env.crypto().sha256(&pre).to_bytes();
    let st = client.commit_stealth_fleet(&alice, &1, &0, &10, &forged_hash, &0);
    env.ledger().with_mut(|li| li.sequence_number = st.arrive_ledger);
    assert!(client.try_reveal_stealth_fleet(&alice, &st.id, &100, &salt).is_err());

    // 5. On-Chain AI Admiral Doctrine: Alice delegates a Defensive (posture = 0) agent
    let agent = Address::generate(&env);
    let rogue = Address::generate(&env);
    let doc = client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &100, &25, &500);
    assert_eq!(doc.max_astral_spend, 25);

    // 5a. Unauthorized delegate address MUST fail on-chain!
    assert!(client.try_execute_doctrine_order(&rogue, &alice, &1, &1, &1, &0).is_err());

    // 5b. Defensive posture (0) MUST reject dispatching to a neutral planet (planet 3) or rival planet (planet 2)!
    assert!(client.try_execute_doctrine_order(&agent, &alice, &0, &1, &3, &5).is_err());
    assert!(client.try_execute_doctrine_order(&agent, &alice, &0, &1, &2, &5).is_err());

    // 5c. Agent executes emergency +15 ship $ASTRAL drop within 25 $ASTRAL cap -> succeeds!
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &1, &1, &1, &0), 15);
    // Second drop exceeds 25 $ASTRAL cap -> contract rejects!
    assert!(client.try_execute_doctrine_order(&agent, &alice, &1, &1, &1, &0).is_err());

    // 6. Expansionist posture (1): CAN dispatch to unclaimed neutral planet 3, CANNOT attack rival Bob's planet 2!
    client.set_admiral_doctrine(&alice, &agent, &true, &1, &50, &100, &25, &500);
    assert!(client.try_execute_doctrine_order(&agent, &alice, &0, &1, &2, &8).is_err());
    let sent_neutral = client.execute_doctrine_order(&agent, &alice, &0, &1, &3, &10);
    assert_eq!(sent_neutral, 10);

    // Advance ledgers so Alice's Expansionist delegated fleet captures neutral planet 3 on-chain!
    env.ledger().with_mut(|li| li.sequence_number += 32);
    let snap = client.get_galaxy();
    assert_eq!(snap.planets.get(3).unwrap().owner, Some(alice.clone()));

    // 7. Defensive posture (0) CAN reinforce Alice's newly captured planet 3 from planet 1!
    client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &100, &25, &500);
    assert!(client.execute_doctrine_order(&agent, &alice, &0, &1, &3, &4) >= 1);
}

#[test]
fn test_nomad_mothership_lifecycle_and_combat() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.sequence_number = 20_000);

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let nomad = Address::generate(&env);
    let rival_nomad = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 1,
            x: 160,
            z: 0,
            biome: 0,
            neutral_ships: 10,
            richness: 2,
        },
        PlanetInit {
            id: 2,
            x: 320,
            z: 60,
            biome: 0,
            neutral_ships: 6,
            richness: 2,
        },
    ];
    client.init_galaxy(&admin, &42u64, &inits);

    // Alice claims planet 1 -> rejoin_as_nomad MUST fail while owning >= 1 planet!
    client.join_galaxy(&alice, &2, &1);
    assert_eq!(
        client.try_rejoin_as_nomad(&alice),
        Err(Ok(ConquestError::HasPlanets))
    );

    // Unregistered commander with 0 planets joins via rejoin_as_nomad -> gets 40 $ASTRAL + 35-ship Mothership
    let ms = client.rejoin_as_nomad(&nomad);
    assert!(ms.alive);
    assert_eq!(ms.ships, 35);
    assert_eq!(client.astral_balance(&nomad), 40);
    // Idempotent while alive
    assert_eq!(client.rejoin_as_nomad(&nomad), ms);
    assert_eq!(client.get_galaxy().motherships.len(), 1);

    // Move Mothership (with rim clamping)
    let moved = client.move_mothership(&nomad, &300, &500);
    assert_eq!(moved.x, 300);
    assert_eq!(moved.z, 420);

    // Invade neutral planet 2 from Mothership
    let fleet = client.mothership_invade(&nomad, &2, &20);
    assert_eq!(fleet.from_planet, u32::MAX);
    assert_eq!(fleet.ships, 20);
    assert_eq!(
        client.get_galaxy().motherships.get(0).unwrap().ships,
        15
    );

    // Advance ledgers so Mothership invasion fleet captures neutral planet 2!
    env.ledger().with_mut(|li| li.sequence_number = fleet.arrive_ledger + 1);
    let snap = client.get_galaxy();
    assert_eq!(snap.planets.get(1).unwrap().owner, Some(nomad.clone()));
    // Nomad now owns a planet -> rejoin_as_nomad must fail!
    assert_eq!(
        client.try_rejoin_as_nomad(&nomad),
        Err(Ok(ConquestError::HasPlanets))
    );

    // Rival spawns a Nomad Mothership; Alice accrues ships and destroys Rival's Mothership!
    let rival_ms = client.rejoin_as_nomad(&rival_nomad);
    assert!(rival_ms.alive);
    assert_eq!(rival_ms.ships, 35);

    env.ledger().with_mut(|li| li.sequence_number += 30);
    // Partial strike (20 < 35) -> survives (`Ok(false)`) with 15 ships left
    assert!(!client.attack_mothership(&alice, &1, &rival_nomad, &20));
    // Finishing strike (15 >= 15) -> destroyed (`Ok(true)`)!
    assert!(client.attack_mothership(&alice, &1, &rival_nomad, &15));

    let post_hit = client
        .get_galaxy()
        .motherships
        .iter()
        .find(|m| m.owner == rival_nomad)
        .unwrap();
    assert!(!post_hit.alive);
    assert_eq!(post_hit.ships, 0);

    // Cooldown enforced if < 12 ledgers since last_spawn_ledger, then succeeds once cooldown expires
    let fresh_nomad = Address::generate(&env);
    client.rejoin_as_nomad(&fresh_nomad);
    assert!(client.attack_mothership(&alice, &1, &fresh_nomad, &35));
    assert_eq!(
        client.try_rejoin_as_nomad(&fresh_nomad),
        Err(Ok(ConquestError::NomadCooldown))
    );
    env.ledger().with_mut(|li| li.sequence_number += 12);
    let respawned = client.rejoin_as_nomad(&fresh_nomad);
    assert!(respawned.alive);
    assert_eq!(respawned.ships, 35);
}

#[test]
fn test_ai_admiral_garrison_floor_and_cumulative_ship_cap() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.sequence_number = 30_000);

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let agent = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 1,
            x: 160,
            z: 0,
            biome: 0,
            neutral_ships: 10,
            richness: 2,
        },
        PlanetInit {
            id: 2,
            x: 260,
            z: 40,
            biome: 0,
            neutral_ships: 80,
            richness: 2,
        },
    ];
    client.init_galaxy(&admin, &99u64, &inits);
    client.join_galaxy(&alice, &1, &1); // Starts with 30 ships on planet 1

    // 1. 10-ship garrison floor test (Expansionist posture = 1, ratio = 75% -> cap = 150)
    client.set_admiral_doctrine(&alice, &agent, &true, &1, &75, &100, &25, &500);
    // Requesting 25 ships from a 30-ship planet can send at most 20 (leaving exact 10-ship floor)
    let first_sent = client.execute_doctrine_order(&agent, &alice, &0, &1, &2, &25);
    assert_eq!(first_sent, 20);
    assert_eq!(client.get_galaxy().planets.get(0).unwrap().ships, 10);

    // Immediate second dispatch at 10 ships MUST fail and leave all 10 defenders intact!
    assert_eq!(
        client.try_execute_doctrine_order(&agent, &alice, &0, &1, &2, &5),
        Err(Ok(ConquestError::InsufficientGarrison))
    );
    assert_eq!(client.get_galaxy().planets.get(0).unwrap().ships, 10);

    // 2. Cumulative epoch ship cap test (ratio = 25% -> epoch_ship_cap = 50 ships total)
    env.ledger().with_mut(|li| li.sequence_number += 80); // Accrue full 140+ garrison on planet 1
    let doc = client.set_admiral_doctrine(&alice, &agent, &true, &1, &25, &100, &25, &500);
    assert_eq!(doc.ships_dispatched, 0);

    assert_eq!(client.execute_doctrine_order(&agent, &alice, &0, &1, &2, &20), 20);
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &0, &1, &2, &20), 20);
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &0, &1, &2, &10), 10);
    assert_eq!(
        client.get_admiral_doctrine(&alice).unwrap().ships_dispatched,
        50
    );

    // Even 1 more ship exceeds cumulative epoch cap of 50 (25 * 2), despite >100 ships still on planet 1!
    assert_eq!(
        client.try_execute_doctrine_order(&agent, &alice, &0, &1, &2, &1),
        Err(Ok(ConquestError::DoctrineCapExceeded))
    );
}

#[test]
fn test_onchain_neural_admiral_inference_and_execution() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.sequence_number = 40_000);

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let agent = Address::generate(&env);
    let rogue = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 0,
            x: 0,
            z: 0,
            biome: 4, // Core Relic fortress (heavily defended, 90 ships — NN must avoid suicide!)
            neutral_ships: 90,
            richness: 3,
        },
        PlanetInit {
            id: 1,
            x: 160,
            z: 0,
            biome: 0, // Alice's homeworld
            neutral_ships: 10,
            richness: 2,
        },
        PlanetInit {
            id: 2,
            x: 240,
            z: 40,
            biome: 2, // Bob's rival homeworld
            neutral_ships: 12,
            richness: 3,
        },
        PlanetInit {
            id: 3,
            x: 260,
            z: -30,
            biome: 1, // Winnable unclaimed neutral world (6 ships, rich)
            neutral_ships: 6,
            richness: 3,
        },
    ];

    client.init_galaxy(&admin, &2027u64, &inits);
    client.join_galaxy(&alice, &1, &1); // Alice owns planet 1 (30 ships, 140 alloy, 40 $ASTRAL)
    client.join_galaxy(&bob, &2, &2);   // Bob owns planet 2

    // 1. Expansionist posture (posture = 1, ratio = 75%, max_alloy = 30, max_astral = 25)
    client.set_admiral_doctrine(&alice, &agent, &true, &1, &75, &30, &25, &500);

    // 1a. Unauthorized caller MUST be rejected by `execute_neural_admiral_turn`!
    assert_eq!(
        client.try_execute_neural_admiral_turn(&rogue, &alice),
        Err(Ok(ConquestError::Unauthorized))
    );

    // 1b. `preview_neural_admiral` evaluates the 2-layer i32 MLP without mutating state:
    // Must pick `action_kind = 0` (Fleet Expand) from planet 1 -> winnable neutral planet 3
    // (ignoring rival planet 2 and avoiding 90-ship Core fortress planet 0!).
    let preview = client.preview_neural_admiral(&alice).expect("expected neural decision");
    assert_eq!(preview.0, 0); // action_kind = 0 (Fleet Expand)
    assert_eq!(preview.1, 1); // from_planet = 1
    assert_eq!(preview.2, 3); // to_planet = 3 (unclaimed winnable neutral)
    assert!(preview.3 >= 15 && preview.3 <= 20);
    assert!(preview.4 > 35);  // strictly beats Hold score
    // Verify preview did not mutate fleets or garrison
    assert_eq!(client.get_galaxy().fleets.len(), 0);
    assert_eq!(client.get_galaxy().planets.get(1).unwrap().ships, 30);

    // 1c. `execute_neural_admiral_turn` runs inference in WASM, dispatches the expansion fleet,
    // and strictly preserves >= 10 ships on Alice's homeworld!
    let sent = client.execute_neural_admiral_turn(&agent, &alice);
    assert_eq!(sent, preview.3);
    let post_expand = client.get_galaxy();
    assert_eq!(post_expand.fleets.len(), 1);
    assert_eq!(post_expand.fleets.get(0).unwrap().to_planet, 3);
    assert!(post_expand.planets.get(1).unwrap().ships >= 10);

    // 2. Defensive posture (posture = 0) with 30 Alloy cap & 25 $ASTRAL cap:
    client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &30, &25, &500);

    // 2a. With no incoming attack, Defensive Neural Admiral upgrades Aegis Shield (`action_kind = 2`)
    let def_preview = client.preview_neural_admiral(&alice).expect("expected shield upgrade");
    assert_eq!(def_preview.0, 2); // action_kind = 2 (Aegis Shield)
    assert_eq!(def_preview.1, 1);
    assert_eq!(client.execute_neural_admiral_turn(&agent, &alice), 1); // shield lvl -> 1
    assert_eq!(client.get_galaxy().planets.get(1).unwrap().shield, 1);
    assert_eq!(client.get_admiral_doctrine(&alice).unwrap().alloy_spent, 30);

    // 2b. Alloy cap (30) is now exhausted and there is no threat -> NN cleanly chooses Hold (`None` / `Ok(0)`)!
    assert_eq!(client.preview_neural_admiral(&alice), None);
    assert_eq!(client.execute_neural_admiral_turn(&agent, &alice), 0);

    // 2c. Rival Bob launches a hostile attack fleet at Alice's homeworld (planet 1)!
    // Neural Admiral detects live incoming hostile threat (`f[2]=100, f[3]=100`) and triggers
    // Emergency $ASTRAL Drop (`action_kind = 1`, +15 ships) within the 25 $ASTRAL cap!
    client.dispatch_fleet(&bob, &2, &1, &18, &0);
    let crisis_preview = client
        .preview_neural_admiral(&alice)
        .expect("expected emergency astral drop");
    assert_eq!(crisis_preview.0, 1); // action_kind = 1 (Emergency $ASTRAL Drop)
    assert_eq!(crisis_preview.1, 1);
    assert_eq!(crisis_preview.3, 15);
    assert_eq!(client.execute_neural_admiral_turn(&agent, &alice), 15);
    assert_eq!(client.get_admiral_doctrine(&alice).unwrap().astral_spent, 25);

    // 2d. Both Alloy (30/30) and $ASTRAL (25/25) caps are now exhausted -> NN strictly respects caps and Holds!
    assert_eq!(client.preview_neural_admiral(&alice), None);
    assert_eq!(client.execute_neural_admiral_turn(&agent, &alice), 0);

    // Advance ledgers and confirm Alice's earlier NN-dispatched fleet conquered neutral planet 3!
    env.ledger().with_mut(|li| li.sequence_number += 32);
    assert_eq!(
        client.get_galaxy().planets.get(3).unwrap().owner,
        Some(alice.clone())
    );
}

#[test]
fn test_space_station_interception_and_slower_transit() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.sequence_number = 50_000);

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 1,
            x: -20,
            z: 0,
            biome: 4, // High-yield Relic homeworld for fast resource harvesting
            neutral_ships: 10,
            richness: 3,
        },
        PlanetInit {
            id: 2,
            x: 200,
            z: 0,
            biome: 0, // Bob's rival homeworld
            neutral_ships: 10,
            richness: 3,
        },
        PlanetInit {
            id: 3,
            x: 0,
            z: 0,
            biome: 0, // Neutral planet directly behind Alice's station at (100, 0)
            neutral_ships: 5,
            richness: 2,
        },
        PlanetInit {
            id: 4,
            x: -380,
            z: -380,
            biome: 0, // Far-rim world for testing slower long-range transit (4..=28 ledgers)
            neutral_ships: 5,
            richness: 1,
        },
        PlanetInit {
            id: 5,
            x: 0,
            z: 10,
            biome: 0, // Second neutral planet behind (100, 0) for post-ready_ledger interception test
            neutral_ships: 5,
            richness: 2,
        },
    ];

    client.init_galaxy(&admin, &2028u64, &inits);
    client.join_galaxy(&alice, &1, &1); // Starts with 140A / 110C / 35F
    client.join_galaxy(&bob, &2, &2);

    // 1. Slower transit check: short hop is clamped >= 4 ledgers, cross-galaxy hop > 14 and <= 28 ledgers!
    let short_hop = client.dispatch_fleet(&alice, &1, &3, &1, &1); // dist = 20, scout speed_div = 72 -> clamp(4, 28) = 4
    assert_eq!(short_hop.arrive_ledger - short_hop.start_ledger, 4);
    let long_hop = client.dispatch_fleet(&bob, &2, &4, &1, &0); // dist = 693, normal speed_div = 48 -> 15 ledgers (> 14, <= 28)
    let long_dur = long_hop.arrive_ledger - long_hop.start_ledger;
    assert!(long_dur > 14 && long_dur <= 28);

    // 2. `deploy_station` deducts exact `120A / 90C / 25F` and sets `ready_ledger = now + 10`
    let st_early = client.deploy_station(&alice, &100, &0);
    assert_eq!(st_early.id, 1);
    assert_eq!(st_early.hp, 24);
    assert_eq!(st_early.power, 12);
    assert_eq!(st_early.radius, 46);
    assert_eq!(st_early.ready_ledger, 50_010);
    let cmd_after = client.get_commander(&alice).unwrap();
    assert_eq!(cmd_after.alloy, 20);
    assert_eq!(cmd_after.crystal, 20);
    assert_eq!(cmd_after.flux, 10);

    // Immediately deploying a 2nd station before harvesting fails with InsufficientResources
    assert_eq!(
        client.try_deploy_station(&alice, &100, &260),
        Err(Ok(ConquestError::InsufficientResources))
    );

    // 3. Attacking a station BEFORE `ready_ledger` (`now < st.ready_ledger`):
    //    - Station cannot fire lasers (`intercept = 0` -> 0 attacker ship losses!)
    //    - Fragile scaffolding takes `2x` hull damage (`hull_dmg = (ships * 2).min(hp)`)
    let early_hit_1 = client.dispatch_fleet(&bob, &2, &3, &6, &0); // arrives at 50_005 < 50_010
    assert!(early_hit_1.arrive_ledger < st_early.ready_ledger);

    env.ledger().with_mut(|li| li.sequence_number = 50_004);
    let early_hit_2 = client.dispatch_fleet(&bob, &2, &3, &12, &0); // arrives at 50_009 < 50_010
    assert!(early_hit_2.arrive_ledger < st_early.ready_ledger);

    // Resolve `early_hit_1` at ledger 50_005 (< 50_010):
    // 0 ships intercepted -> all 6 ships survive and capture Planet 3 (5 neutral defenders -> 1 survivor),
    // while `st_early` takes `6 * 2 = 12` fragile scaffolding damage (24 -> 12 HP).
    env.ledger().with_mut(|li| li.sequence_number = early_hit_1.arrive_ledger);
    let snap_early_1 = client.get_galaxy();
    let p3_early = snap_early_1.planets.iter().find(|p| p.id == 3).unwrap();
    assert_eq!(p3_early.owner, Some(bob.clone()));
    assert_eq!(p3_early.ships, 1);
    let st_early_mid = snap_early_1
        .stations
        .iter()
        .find(|s| s.id == st_early.id)
        .unwrap();
    assert_eq!(st_early_mid.hp, 12);

    // Resolve `early_hit_2` at ledger 50_009 (< 50_010):
    // 0 ships intercepted -> all 12 ships arrive intact (`1 + 4 accrued + 12 = 17` ships on Planet 3),
    // and `st_early` takes `(12 * 2).min(12) = 12` damage -> completely destroyed before completion!
    env.ledger().with_mut(|li| li.sequence_number = early_hit_2.arrive_ledger);
    let snap_early_2 = client.get_galaxy();
    let p3_reinforced = snap_early_2.planets.iter().find(|p| p.id == 3).unwrap();
    assert_eq!(p3_reinforced.ships, 17);
    assert_eq!(snap_early_2.stations.len(), 0);

    // 4. Advance ledgers & harvest so Alice can deploy 3 new stations (and verify 4th is rejected)
    env.ledger().with_mut(|li| li.sequence_number += 40);
    client.harvest_planet(&alice, &1);
    let st1 = client.deploy_station(&alice, &100, &0);
    let st2 = client.deploy_station(&alice, &100, &260);
    let st3 = client.deploy_station(&alice, &500, &-500); // Also verifies -400..=400 coordinate clamping
    assert_eq!(st1.id, 2);
    assert_eq!(st2.id, 3);
    assert_eq!(st3.x, 400);
    assert_eq!(st3.z, -400);
    assert_eq!(client.get_galaxy().stations.len(), 3);

    // 4th live station MUST be rejected with MaxUpgradeReached!
    assert_eq!(
        client.try_deploy_station(&alice, &0, &260),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // Advance past `st1.ready_ledger` so Station #1 is fully operational!
    env.ledger().with_mut(|li| li.sequence_number = st1.ready_ledger);

    // 5. Operational station interception AFTER `ready_ledger` (`now >= st1.ready_ledger`):
    //    Large enemy fleet (20 ships) flying from Bob (200, 0) -> Neutral Planet 5 (0, 10) crosses
    //    Alice's operational `st1` at (100, 0): loses 12 ships mid-flight (20 -> 8) and damages station HP (24 -> 14)!
    client.harvest_planet(&bob, &2);
    let big_attack = client.dispatch_fleet(&bob, &2, &5, &20, &0);
    env.ledger().with_mut(|li| li.sequence_number = big_attack.arrive_ledger);
    let snap_after_big = client.get_galaxy();

    // 8 surviving ships defeat 5 neutral defenders on Planet 5 -> 3 survivors (not 15!)
    let p5 = snap_after_big
        .planets
        .iter()
        .find(|p| p.id == 5)
        .unwrap();
    assert_eq!(p5.owner, Some(bob.clone()));
    assert_eq!(p5.ships, 3);

    // Operational `st1` took `hull_dmg = 20 / 2 = 10`, leaving `24 - 10 = 14` HP
    let st1_after_big = snap_after_big
        .stations
        .iter()
        .find(|s| s.id == st1.id)
        .unwrap();
    assert_eq!(st1_after_big.hp, 14);

    // 6. Small enemy fleet (<= 12 ships: 10 ships) flying from Bob (200, 0) -> Alice's Planet 1 (-20, 0)
    //    crosses Alice's operational `st1` at (100, 0) and is COMPLETELY DESTROYED before reaching the planet!
    let battles_before = snap_after_big.total_battles;
    let small_attack = client.dispatch_fleet(&bob, &2, &1, &10, &0);
    env.ledger().with_mut(|li| li.sequence_number = small_attack.arrive_ledger);
    let snap_after_small = client.get_galaxy();

    // Zero planet battles occurred (fleet wiped out in deep space!) and Alice still holds Planet 1 untouched
    assert_eq!(snap_after_small.total_battles, battles_before);
    let p1 = snap_after_small
        .planets
        .iter()
        .find(|p| p.id == 1)
        .unwrap();
    assert_eq!(p1.owner, Some(alice.clone()));

    // Operational `st1` took `hull_dmg = 10 / 2 = 5`, leaving `14 - 5 = 9` HP
    let st1_after_small = snap_after_small
        .stations
        .iter()
        .find(|s| s.id == st1.id)
        .unwrap();
    assert_eq!(st1_after_small.hp, 9);
}
