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

    // 1. Expansionist posture (posture = 1, ratio = 75%, max_alloy = 75, max_astral = 25)
    client.set_admiral_doctrine(&alice, &agent, &true, &1, &75, &75, &25, &500);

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

    // 2. Defensive posture (posture = 0) with 75 Alloy cap & 25 $ASTRAL cap:
    client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &75, &25, &500);

    // 2a. With no incoming attack, Defensive Neural Admiral upgrades Aegis Shield (`action_kind = 2`)
    let def_preview = client.preview_neural_admiral(&alice).expect("expected shield upgrade");
    assert_eq!(def_preview.0, 2); // action_kind = 2 (Aegis Shield)
    assert_eq!(def_preview.1, 1);
    assert_eq!(client.execute_neural_admiral_turn(&agent, &alice), 1); // shield lvl -> 1
    assert_eq!(client.get_galaxy().planets.get(1).unwrap().shield, 1);
    assert_eq!(client.get_admiral_doctrine(&alice).unwrap().alloy_spent, 75);

    // 2b. Alloy cap (75) is now exhausted and there is no threat -> NN cleanly chooses Hold (`None` / `Ok(0)`)!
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

    // 2d. Both Alloy (75/75) and $ASTRAL (25/25) caps are now exhausted -> NN strictly respects caps and Holds!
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
    env.ledger().with_mut(|li| li.sequence_number = 49_996);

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

    // Immediately deploying before harvesting fails with InsufficientResources (cost is 240A / 180C / 55F)
    assert_eq!(
        client.try_deploy_station(&alice, &1, &100, &0),
        Err(Ok(ConquestError::InsufficientResources))
    );

    // Advance 4 ledgers to 50_000 and harvest Relic homeworld -> 261A / 231C / 85F
    env.ledger().with_mut(|li| li.sequence_number = 50_000);
    client.harvest_planet(&alice, &1);

    // 1. Slower transit check: short hop is clamped >= 4 ledgers, cross-galaxy hop > 14 and <= 28 ledgers!
    let short_hop = client.dispatch_fleet(&alice, &1, &3, &1, &1); // dist = 20, scout speed_div = 72 -> clamp(4, 28) = 4
    assert_eq!(short_hop.arrive_ledger - short_hop.start_ledger, 4);
    let long_hop = client.dispatch_fleet(&bob, &2, &4, &1, &0); // dist = 693, normal speed_div = 48 -> 15 ledgers (> 14, <= 28)
    let long_dur = long_hop.arrive_ledger - long_hop.start_ledger;
    assert!(long_dur > 14 && long_dur <= 28);

    // Deploying farther than 135 units from Alice's owned Planet 1 (-20, 0) MUST fail with StationOutOfRange
    assert_eq!(
        client.try_deploy_station(&alice, &1, &116, &0), // dist = 136 > 135
        Err(Ok(ConquestError::StationOutOfRange))
    );
    assert_eq!(
        client.try_deploy_station(&alice, &1, &100, &260),
        Err(Ok(ConquestError::StationOutOfRange))
    );

    // 2. `deploy_station` at (100, 0) (dist = 120 <= 135) deducts exact `240A / 180C / 55F` and sets `ready_ledger = now + 10`
    let st_early = client.deploy_station(&alice, &1, &100, &0);
    assert_eq!(st_early.id, 1);
    assert_eq!(st_early.origin_planet, 1);
    assert_eq!(st_early.hp, 24);
    assert_eq!(st_early.power, 12);
    assert_eq!(st_early.radius, 46);
    assert_eq!(st_early.ready_ledger, 50_010);
    let cmd_after = client.get_commander(&alice).unwrap();
    assert_eq!(cmd_after.alloy, 21);
    assert_eq!(cmd_after.crystal, 51);
    assert_eq!(cmd_after.flux, 30);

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

    // 4. Advance ledgers & harvest so Alice has abundant resources, deploy 1 station within 135 units,
    //    and verify 2nd live station is rejected while Alice owns only 1 planet (cap = 1 for 1..=2 planets)!
    env.ledger().with_mut(|li| li.sequence_number += 40);
    client.harvest_planet(&alice, &1);
    let st1 = client.deploy_station(&alice, &1, &100, &0);
    assert_eq!(st1.id, 2);
    assert_eq!(st1.origin_planet, 1);
    assert_eq!(client.get_galaxy().stations.len(), 1);

    // 2nd live station when owning only 1 planet MUST be rejected with MaxUpgradeReached!
    assert_eq!(
        client.try_deploy_station(&alice, &1, &0, &0),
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

#[test]
fn test_station_range_dynamic_caps_and_higher_upgrade_costs() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.sequence_number = 60_000);

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let nomad = Address::generate(&env);
    let agent = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 1,
            x: 0,
            z: 0,
            biome: 4, // Alice's Relic homeworld at origin
            neutral_ships: 10,
            richness: 3,
        },
        PlanetInit {
            id: 2,
            x: 90,
            z: 0,
            biome: 0,
            neutral_ships: 5,
            richness: 2,
        },
        PlanetInit {
            id: 3,
            x: 360,
            z: -360,
            biome: 0, // Near galactic rim for testing (-400..=400) clamping + range check
            neutral_ships: 5,
            richness: 2,
        },
        PlanetInit {
            id: 4,
            x: -90,
            z: 0,
            biome: 0,
            neutral_ships: 5,
            richness: 2,
        },
        PlanetInit {
            id: 5,
            x: 0,
            z: 90,
            biome: 0,
            neutral_ships: 5,
            richness: 2,
        },
    ];

    client.init_galaxy(&admin, &2029u64, &inits);
    client.join_galaxy(&alice, &1, &1);
    client.rejoin_as_nomad(&nomad); // 0 owned planets

    // Accrue large resource treasury on Alice's Relic homeworld
    env.ledger().with_mut(|li| li.sequence_number += 200);
    client.harvest_planet(&alice, &1);

    // 1. Origin ownership & range checks (`135` units from chosen owned `origin_planet`)
    // Nomad owns 0 planets -> NotPlanetOwner when referencing an unowned planet, PlanetNotFound for invalid id
    assert_eq!(
        client.try_deploy_station(&nomad, &1, &0, &0),
        Err(Ok(ConquestError::NotPlanetOwner))
    );
    assert_eq!(
        client.try_deploy_station(&nomad, &99, &0, &0),
        Err(Ok(ConquestError::PlanetNotFound))
    );
    // Farther than 135 units along axis (136 > 135) and diagonal (96^2 + 96^2 = 18_432 > 18_225)
    assert_eq!(
        client.try_deploy_station(&alice, &1, &136, &0),
        Err(Ok(ConquestError::StationOutOfRange))
    );
    assert_eq!(
        client.try_deploy_station(&alice, &1, &96, &96),
        Err(Ok(ConquestError::StationOutOfRange))
    );
    // Exact boundary (135^2 + 0^2 == 135^2) succeeds!
    let s1 = client.deploy_station(&alice, &1, &135, &0);
    assert_eq!(s1.origin_planet, 1);
    assert_eq!(s1.x, 135);
    assert_eq!(s1.z, 0);

    // 2. Dynamic station cap scaling with owned planets:
    // 1 owned planet -> max 1 station (2nd station fails)
    assert_eq!(
        client.try_deploy_station(&alice, &1, &-50, &0),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // Conquer Planet 2 -> 2 owned planets -> max is STILL 1 station (`((2 + 1) / 2) = 1`)
    let f2 = client.dispatch_fleet(&alice, &1, &2, &20, &0);
    env.ledger().with_mut(|li| li.sequence_number = f2.arrive_ledger);
    assert_eq!(
        client.get_galaxy().planets.iter().find(|p| p.id == 2).unwrap().owner,
        Some(alice.clone())
    );
    assert_eq!(
        client.try_deploy_station(&alice, &2, &90, &50),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // Conquer Planet 3 (360, -360) -> 3 owned planets -> max becomes 2 stations!
    let f3 = client.dispatch_fleet(&alice, &1, &3, &20, &0);
    env.ledger().with_mut(|li| li.sequence_number = f3.arrive_ledger);
    // Anchoring to Planet 1 (0, 0) at (500, -500) fails with StationOutOfRange, while anchoring to Planet 3 succeeds!
    assert_eq!(
        client.try_deploy_station(&alice, &1, &500, &-500),
        Err(Ok(ConquestError::StationOutOfRange))
    );
    // Deploying anchored to Planet 3 at (500, -500) clamps to (400, -400), dist^2 = 40^2 + 40^2 = 3200 <= 18_225 -> succeeds!
    let s2 = client.deploy_station(&alice, &3, &500, &-500);
    assert_eq!(s2.origin_planet, 3);
    assert_eq!(s2.x, 400);
    assert_eq!(s2.z, -400);
    // 3rd station fails while owning 3 planets (cap = 2)
    assert_eq!(
        client.try_deploy_station(&alice, &1, &0, &50),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // Conquer Planet 4 & Planet 5 -> 5 owned planets -> max becomes 3 stations!
    let f4 = client.dispatch_fleet(&alice, &1, &4, &20, &0);
    let f5 = client.dispatch_fleet(&alice, &1, &5, &20, &0);
    env.ledger().with_mut(|li| {
        li.sequence_number = f4.arrive_ledger.max(f5.arrive_ledger);
    });
    let s3 = client.deploy_station(&alice, &5, &0, &90);
    assert_eq!(s3.origin_planet, 5);
    assert_eq!(s3.z, 90);
    assert_eq!(client.get_galaxy().stations.len(), 3);
    assert_eq!(
        client.try_deploy_station(&alice, &4, &-90, &0),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // 3. Verify all updated `upgrade_planet` costs on newly captured Planet 2 (all upgrades start at lvl 0)
    client.harvest_planet(&alice, &2); // settle Planet 2 to current ledger so deltas measure exact upgrade cost
    let assert_upgrade_cost = |kind: u32, exp_a: i128, exp_c: i128, exp_f: i128| {
        let before = client.get_commander(&alice).unwrap();
        let p = client.upgrade_planet(&alice, &2, &kind);
        let after = client.get_commander(&alice).unwrap();
        assert_eq!(before.alloy - after.alloy, exp_a);
        assert_eq!(before.crystal - after.crystal, exp_c);
        assert_eq!(before.flux - after.flux, exp_f);
        p
    };

    // kind 0: Extractor (max 3) -> (80, 50, 0), (180, 115, 15), (340, 220, 40)
    assert_eq!(assert_upgrade_cost(0, 80, 50, 0).extractor, 1);
    assert_eq!(assert_upgrade_cost(0, 180, 115, 15).extractor, 2);
    assert_eq!(assert_upgrade_cost(0, 340, 220, 40).extractor, 3);
    assert_eq!(
        client.try_upgrade_planet(&alice, &2, &0),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // kind 1: Shipyard (max 3) -> (100, 65, 0), (220, 145, 20), (420, 280, 50)
    assert_eq!(assert_upgrade_cost(1, 100, 65, 0).shipyard, 1);
    assert_eq!(assert_upgrade_cost(1, 220, 145, 20).shipyard, 2);
    assert_eq!(assert_upgrade_cost(1, 420, 280, 50).shipyard, 3);
    assert_eq!(
        client.try_upgrade_planet(&alice, &2, &1),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // kind 2: Aegis Shield (max 3) -> (75, 105, 0), (170, 230, 15), (320, 420, 45)
    assert_eq!(assert_upgrade_cost(2, 75, 105, 0).shield, 1);
    assert_eq!(assert_upgrade_cost(2, 170, 230, 15).shield, 2);
    assert_eq!(assert_upgrade_cost(2, 320, 420, 45).shield, 3);
    assert_eq!(
        client.try_upgrade_planet(&alice, &2, &2),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // kind 3: Warp Gate (max 1) -> (180, 210, 55)
    assert_eq!(assert_upgrade_cost(3, 180, 210, 55).warp_gate, 1);
    assert_eq!(
        client.try_upgrade_planet(&alice, &2, &3),
        Err(Ok(ConquestError::MaxUpgradeReached))
    );

    // kind 4: Fleet Surge (+12 ships) -> (110, 75, 10)
    let ships_before_surge = client
        .get_galaxy()
        .planets
        .iter()
        .find(|p| p.id == 2)
        .unwrap()
        .ships;
    assert_eq!(
        assert_upgrade_cost(4, 110, 75, 10).ships,
        ships_before_surge + 12
    );

    // kind 5: Overdrive (+20 ships) -> (80, 80, 70)
    assert_eq!(
        assert_upgrade_cost(5, 80, 80, 70).ships,
        ships_before_surge + 32
    );

    // 4. Verify AI Admiral Doctrine Auto-Build Shield (action 2) uses (75, 170, 320) Alloy on Planet 4
    client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &565, &0, &500);
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &2, &4, &4, &0), 1);
    assert_eq!(client.get_admiral_doctrine(&alice).unwrap().alloy_spent, 75);
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &2, &4, &4, &0), 2);
    assert_eq!(client.get_admiral_doctrine(&alice).unwrap().alloy_spent, 245); // 75 + 170
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &2, &4, &4, &0), 3);
    assert_eq!(client.get_admiral_doctrine(&alice).unwrap().alloy_spent, 565); // 75 + 170 + 320
}

#[test]
fn test_cancel_fleet_proportional_return_and_station_origin() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.sequence_number = 70_000;
        li.timestamp = 900;
    });

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let nomad = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 1,
            x: 0,
            z: 0,
            biome: 4, // Alice's Relic homeworld (base_ships = 4, shipyard = 1 -> +3 ships/ledger)
            neutral_ships: 10,
            richness: 3,
        },
        PlanetInit {
            id: 2,
            x: 350,
            z: 0,
            biome: 0, // Bob's rival homeworld (dist = 350 -> 8 ledgers transit)
            neutral_ships: 12,
            richness: 2,
        },
        PlanetInit {
            id: 3,
            x: -300,
            z: 0,
            biome: 0, // Unclaimed neutral world
            neutral_ships: 8,
            richness: 2,
        },
    ];

    client.init_galaxy(&admin, &2030u64, &inits);
    client.join_galaxy(&alice, &1, &1);
    client.join_galaxy(&bob, &2, &2);

    // Advance 10 ledgers to 70_010 and harvest Alice's Relic homeworld (444A / 414C / 160F, 60 ships)
    env.ledger().with_mut(|li| {
        li.sequence_number = 70_010;
        li.timestamp = 950;
    });
    client.harvest_planet(&alice, &1);

    // 1. Star-system bound Space Station origin checks:
    //    Deploying anchored to rival Bob's Planet 2 or unclaimed neutral Planet 3 MUST fail with NotPlanetOwner!
    assert_eq!(
        client.try_deploy_station(&alice, &2, &350, &0),
        Err(Ok(ConquestError::NotPlanetOwner))
    );
    assert_eq!(
        client.try_deploy_station(&alice, &3, &-300, &0),
        Err(Ok(ConquestError::NotPlanetOwner))
    );
    assert_eq!(
        client.try_deploy_station(&alice, &999, &0, &0),
        Err(Ok(ConquestError::PlanetNotFound))
    );
    // Deploying anchored to Alice's owned Planet 1 within 135 units succeeds and records `origin_planet = 1`
    let st = client.deploy_station(&alice, &1, &100, &0);
    assert_eq!(st.origin_planet, 1);

    // 2. Launch a 25-ship attack fleet from Planet 1 -> Planet 2 at ledger 70_010 (transit = 8 ledgers -> arrives 70_018)
    let fleet = client.dispatch_fleet(&alice, &1, &2, &25, &0);
    assert_eq!(fleet.start_ledger, 70_010);
    assert_eq!(fleet.arrive_ledger, 70_018);
    assert_eq!(
        client.get_galaxy().planets.iter().find(|p| p.id == 1).unwrap().ships,
        35 // 60 - 25
    );

    // Advance 3 ledgers mid-flight to 70_013
    env.ledger().with_mut(|li| {
        li.sequence_number = 70_013;
        li.timestamp = 1_000;
    });

    // 3. Unauthorized recall by rival Bob MUST fail with Unauthorized!
    assert_eq!(
        client.try_cancel_fleet(&bob, &fleet.id),
        Err(Ok(ConquestError::Unauthorized))
    );

    // 4. Alice calls `cancel_fleet` 3 ledgers into the 8-ledger flight:
    //    Reverses `from_planet` (2) and `to_planet` (1) with proportional return `arrive_ledger == now + 3`!
    let recalled = client.cancel_fleet(&alice, &fleet.id);
    assert_eq!(recalled.from_planet, 2);
    assert_eq!(recalled.to_planet, 1);
    assert_eq!(recalled.ships, 25);
    assert_eq!(recalled.mission, 0);
    assert_eq!(recalled.start_ledger, 70_013);
    assert_eq!(recalled.arrive_ledger, 70_016); // now (70_013) + 3
    assert_eq!(recalled.start_ms, 1_000_000);
    assert_eq!(recalled.arrive_ms, 1_000_000 + 3 * 4_200);

    // 2 ledgers after recall (70_015): fleet is still returning in deep space
    env.ledger().with_mut(|li| li.sequence_number = 70_015);
    assert_eq!(client.get_galaxy().fleets.len(), 1);

    // 3 ledgers after recall (70_016): all 25 recalled ships safely rejoin Alice's origin Planet 1!
    // (35 remaining at 70_010 + 18 accrued over 6 ledgers + 25 recalled = 78 ships; 0 battles fought!)
    env.ledger().with_mut(|li| li.sequence_number = 70_016);
    let snap = client.get_galaxy();
    assert_eq!(snap.fleets.len(), 0);
    assert_eq!(snap.total_battles, 0);
    let p1 = snap.planets.iter().find(|p| p.id == 1).unwrap();
    assert_eq!(p1.owner, Some(alice.clone()));
    assert_eq!(p1.ships, 78);

    // Attempting to recall an already-arrived fleet fails with FleetNotFound
    assert_eq!(
        client.try_cancel_fleet(&alice, &fleet.id),
        Err(Ok(ConquestError::FleetNotFound))
    );

    // 5. Recalling a cloaked Stealth Fleet mid-flight uncloaks `escrow_ships` and returns them proportionally
    let dummy_hash = BytesN::from_array(&env, &[9u8; 32]);
    let stealth = client.commit_stealth_fleet(&alice, &1, &2, &15, &dummy_hash, &1);
    env.ledger().with_mut(|li| li.sequence_number = 70_018); // 2 ledgers elapsed
    let recalled_stealth = client.cancel_fleet(&alice, &stealth.id);
    assert!(!recalled_stealth.is_stealth);
    assert_eq!(recalled_stealth.ships, 15);
    assert_eq!(recalled_stealth.escrow_ships, 0);
    assert_eq!(recalled_stealth.commit_hash, None);
    assert_eq!(recalled_stealth.from_planet, 2);
    assert_eq!(recalled_stealth.to_planet, 1);
    assert_eq!(recalled_stealth.mission, 0);
    assert_eq!(recalled_stealth.arrive_ledger, 70_020);
    env.ledger().with_mut(|li| li.sequence_number = 70_020);
    assert_eq!(client.get_galaxy().fleets.len(), 0);

    // 6. Nomad Mothership launches (`from_planet == u32::MAX`) have no origin planet and cannot be recalled
    client.rejoin_as_nomad(&nomad);
    let ms_fleet = client.mothership_invade(&nomad, &3, &10);
    assert_eq!(
        client.try_cancel_fleet(&nomad, &ms_fleet.id),
        Err(Ok(ConquestError::PlanetNotFound))
    );
}
