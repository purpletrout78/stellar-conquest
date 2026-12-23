#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    vec, Address, Env,
};

#[test]
fn test_ledger_timed_conquest_and_session_delegation() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.sequence_number = 1_000;
    });

    let contract_id = env.register(StellarConquestContract, ());
    let client = StellarConquestContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);
    let alice_session = Address::generate(&env);
    let bob = Address::generate(&env);

    let inits = vec![
        &env,
        PlanetInit {
            id: 0,
            x: -100,
            z: 0,
            biome: 0,
            neutral_ships: 10,
        },
        PlanetInit {
            id: 1,
            x: 20,
            z: 0,
            biome: 4, // Pulsar Relic
            neutral_ships: 12,
        },
        PlanetInit {
            id: 2,
            x: 140,
            z: 0,
            biome: 1,
            neutral_ships: 10,
        },
    ];

    assert_eq!(client.init_galaxy(&admin, &42u64, &inits), 3);

    // Alice delegates gameplay authority to an ephemeral session key for 500 ledgers
    let sess = client.delegate_session(&alice, &alice_session, &500);
    assert_eq!(sess.expires_ledger, 1_500);

    // Alice joins using her delegated session key!
    let alice_cmd = client.join_galaxy(&alice_session, &alice, &1, &0);
    assert_eq!(alice_cmd.alloy, 120);

    // Bob joins on planet 2 directly
    client.join_galaxy(&bob, &bob, &2, &2);

    // Advance 4 ledgers -> resources and garrison accrue automatically
    env.ledger().with_mut(|li| {
        li.sequence_number = 1_004;
    });

    // Alice dispatches 20 ships from planet 0 (-100,0) to Relic planet 1 (20,0) -> dist = 120 -> 3 ledgers
    let fleet = client.dispatch_fleet(&alice_session, &alice, &0, &1, &20);
    assert_eq!(fleet.start_ledger, 1_004);
    assert_eq!(fleet.arrive_ledger, 1_007);

    // Mid-flight at ledger 1_005: fleet is still moving in space!
    env.ledger().with_mut(|li| {
        li.sequence_number = 1_005;
    });
    assert_eq!(client.resolve_arrivals(), 0);
    assert_eq!(client.get_galaxy().fleets.len(), 1);

    // At arrival ledger 1_007: battle resolves and Alice captures Relic planet 1!
    env.ledger().with_mut(|li| {
        li.sequence_number = 1_007;
    });
    assert_eq!(client.resolve_arrivals(), 1);
    let snap = client.get_galaxy();
    assert_eq!(snap.fleets.len(), 0);
    let relic = snap.planets.get(1).unwrap();
    assert_eq!(relic.owner, Some(alice.clone()));
    assert_eq!(relic.ships, 8); // 20 attackers vs 12 neutral defenders
}
