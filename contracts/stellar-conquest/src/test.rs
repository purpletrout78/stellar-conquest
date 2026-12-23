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
    env.ledger().with_mut(|li| li.sequence_number += 20);
    let snap = client.get_galaxy();
    assert_eq!(snap.planets.get(3).unwrap().owner, Some(alice.clone()));

    // 7. Defensive posture (0) CAN reinforce Alice's newly captured planet 3 from planet 1!
    client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &100, &25, &500);
    assert!(client.execute_doctrine_order(&agent, &alice, &0, &1, &3, &4) >= 1);
}
