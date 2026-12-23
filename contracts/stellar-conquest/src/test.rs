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

    let inits = vec![
        &env,
        PlanetInit {
            id: 0,
            x: 0,
            z: 0,
            biome: 4,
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
    ];

    assert_eq!(client.init_galaxy(&admin, &2026u64, &inits), 3);
    client.join_galaxy(&alice, &1, &1);

    // Send a scout fleet (mission=1) to explore planet 2
    let scout = client.dispatch_fleet(&alice, &1, &2, &5, &1);
    assert_eq!(scout.mission, 1);

    env.ledger().with_mut(|li| li.sequence_number = scout.arrive_ledger);
    assert_eq!(client.resolve_arrivals(), 1);
    let cmd = client.get_commander(&alice).unwrap();
    assert_eq!(cmd.worlds_explored, 2);
    assert!(cmd.alloy > 140);

    // Conquer planet 2 (mission=0) and verify `get_galaxy()` resolves it lazily without needing an explicit crank!
    let atk = client.dispatch_fleet(&alice, &1, &2, &22, &0);
    env.ledger().with_mut(|li| li.sequence_number = atk.arrive_ledger);
    let snap = client.get_galaxy();
    assert_eq!(snap.fleets.len(), 0);
    assert_eq!(snap.planets.get(2).unwrap().owner, Some(alice.clone()));
    assert_eq!(snap.total_battles, 1);

    // On-Chain AI Admiral Doctrine: Alice delegates a policy-capped AI agent
    let agent = Address::generate(&env);
    client.claim_astral_reward(&alice); // claims welcome 40 $ASTRAL
    let doc = client.set_admiral_doctrine(&alice, &agent, &true, &0, &50, &100, &25, &500);
    assert_eq!(doc.max_astral_spend, 25);

    // Agent executes an emergency +15 ship $ASTRAL drop within cap -> succeeds!
    assert_eq!(client.execute_doctrine_order(&agent, &alice, &1, &1, &1, &0), 15);
    // Second drop would exceed 25 $ASTRAL cap -> contract rejects with DoctrineCapExceeded!
    let over = client.try_execute_doctrine_order(&agent, &alice, &1, &1, &1, &0);
    assert!(over.is_err());
}
