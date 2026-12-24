//! On-Chain Deterministic Integer Neural Network Tactical Admiral (`no_std`, Q4 fixed-point `i32`).
//!
//! Architecture:
//!   `8 tactical inputs -> 8 ReLU hidden neurons -> 4 posture-conditioned action logits`
//!   - `a = 0`: Fleet Reinforce / Expand (`action_kind = 0`)
//!   - `a = 1`: Emergency `$ASTRAL` Drop (`action_kind = 1`)
//!   - `a = 2`: Aegis Shield Upgrade (`action_kind = 2`)
//!   - `a = 3`: Hold / Stand By (`hold_score`)
//!
//! Zero floating-point operations (`f32`/`f64`) are used anywhere in this module, ensuring
//! bit-exact consensus across all Stellar Soroban validators.

use soroban_sdk::{Address, Vec};

use crate::{isqrt, planet_orbit_ring, settle_planet, AdmiralDoctrine, Commander, Fleet, PlanetState};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TacticalDecision {
    pub action_kind: u32,
    pub from_planet: u32,
    pub to_planet: u32,
    pub ships: u32,
    pub score: i32,
}

/// First-layer weights `W1[hidden_neuron][input_feature]` in Q4 fixed-point (scale = 16).
///
/// Hidden neuron roles:
/// - `h0`: Neutral Frontier Colonizer
/// - `h1`: Core / Inner Relic Seeker
/// - `h2`: Rival Conquest / Raider Strike
/// - `h3`: Friendly Threat Scramble (reinforce owned planet under attack)
/// - `h4`: Origin Emergency Crisis (`$ASTRAL` orbital drop trigger)
/// - `h5`: Aegis Shield Bastion Readiness
/// - `h6`: Friendly Garrison Distribution (reinforce weaker owned colonies)
/// - `h7`: Overmatched / Suicide Attack Inhibitor (asymmetric ReLU hinge when `f[1] < 0`)
const W1: [[i32; 8]; 8] = [
    //  f0   f1   f2   f3   f4   f5   f6   f7
    [   6,  24, -20,   0,  16,   0,   6,   8], // h0: Neutral Frontier Colonizer
    [   6,  24, -16,   0,   4,  20,   8,   6], // h1: Core / Inner Relic Seeker
    [  10,  28, -20, -16,  -8,   8,   8,   8], // h2: Rival Conquest / Raider Strike
    [   8,   4, -16,  32, -16,   4,   4,   8], // h3: Friendly Threat Scramble
    [  -8,   0,  28,  28, -20,   4,   4,  10], // h4: Origin Emergency Crisis
    [   4,   0,  12,  12, -24,  10,  10,  14], // h5: Aegis Shield Bastion Readiness
    [  12,  12, -16,  12, -24,  10,   8,   6], // h6: Friendly Garrison Distribution
    [   0, -28,   0, -16,   4,   0,   0,   0], // h7: Overmatched / Suicide Inhibitor
];

const BIAS1: [i32; 8] = [-85, -75, -55, -135, -110, -40, -35, -8];

/// Posture-conditioned second-layer weights `W2[posture][action][hidden_neuron]` in Q4 fixed-point (scale = 16).
///
/// Postures:
/// - `0`: Defensive
/// - `1`: Expansionist
/// - `2`: Relic Hunter
/// - `3`: Aggressive Raider
const W2: [[[i32; 8]; 4]; 4] = [
    // Posture 0: Defensive — prioritizes emergency defense, Aegis shields, and reinforcing colonies
    [
        // h0   h1   h2   h3   h4   h5   h6   h7
        [   0,   0,   0,  24,  -8,   0,  18, -28], // a0: Fleet Reinforce
        [   0,   0,   0,   8,  22,   0,   0,   0], // a1: Emergency $ASTRAL Drop
        [   0,   0,   0,   6,   6,  18,   0,   0], // a2: Aegis Shield Upgrade
        [   0,   0,   0,  -4,  -6,   0,   0,   8], // a3: Hold / Stand By
    ],
    // Posture 1: Expansionist — prioritizes colonizing unclaimed neutral worlds, then fortifying
    [
        [  28,  14,   0,  20,  -8,   0,  12, -32], // a0: Fleet Reinforce / Expand
        [   0,   0,   0,   8,  20,   0,   0,   0], // a1: Emergency $ASTRAL Drop
        [   0,   0,   0,   4,   4,   6,   0,   0], // a2: Aegis Shield Upgrade
        [  -2,   0,   0,  -4,  -6,   0,   0,   8], // a3: Hold / Stand By
    ],
    // Posture 2: Relic Hunter — prioritizes Core & Inner Relic worlds (`orbit_ring <= 1`)
    [
        [  14,  28,  12,  18,  -8,   0,  12, -32], // a0: Fleet Reinforce / Relic Strike
        [   0,   0,   0,   8,  20,   0,   0,   0], // a1: Emergency $ASTRAL Drop
        [   0,   0,   0,   4,   4,   8,   0,   0], // a2: Aegis Shield Upgrade
        [   0,  -2,   0,  -4,  -6,   0,   0,   8], // a3: Hold / Stand By
    ],
    // Posture 3: Aggressive Raider — strikes vulnerable rivals, relics, and rich neutral worlds
    [
        [  20,  20,  28,  16,  -6,   0,  10, -34], // a0: Fleet Strike / Raid
        [   0,   0,   0,   8,  20,   0,   0,   0], // a1: Emergency $ASTRAL Drop
        [   0,   0,   0,   4,   4,   5,   0,   0], // a2: Aegis Shield Upgrade
        [  -2,  -2,  -2,  -4,  -6,   0,   0,   8], // a3: Hold / Stand By
    ],
];

const BIAS2: [i32; 4] = [10, 5, 15, 35];

#[inline]
fn relu(x: i32) -> i32 {
    if x > 0 {
        x
    } else {
        0
    }
}

/// Evaluates the 2-layer integer MLP (`8 -> 8 ReLU -> 4`) in Q4 fixed-point arithmetic.
pub fn forward_mlp(features: &[i32; 8], posture: u32) -> [i32; 4] {
    let p = (posture.min(3)) as usize;
    let mut hidden = [0i32; 8];
    let mut h = 0;
    while h < 8 {
        let mut acc = 0i32;
        let mut i = 0;
        while i < 8 {
            acc += W1[h][i] * features[i];
            i += 1;
        }
        hidden[h] = relu(BIAS1[h] + (acc / 16));
        h += 1;
    }

    let mut out = [0i32; 4];
    let mut a = 0;
    while a < 4 {
        let mut acc = 0i32;
        let mut j = 0;
        while j < 8 {
            acc += W2[p][a][j] * hidden[j];
            j += 1;
        }
        out[a] = BIAS2[a] + (acc / 16);
        a += 1;
    }
    out
}

fn is_planet_threatened(planet_id: u32, owner: &Address, fleets: &Vec<Fleet>, now: u32) -> bool {
    for fl in fleets.iter() {
        if fl.to_planet == planet_id
            && fl.owner != *owner
            && fl.mission == 0
            && (fl.arrive_ledger >= now || fl.is_stealth)
            && (fl.ships > 0 || fl.escrow_ships > 0)
        {
            return true;
        }
    }
    false
}

fn effective_defense_at(target: &PlanetState, now: u32) -> u32 {
    let mut proj = target.clone();
    if proj.owner.is_some() && now > proj.last_ledger {
        let mut none_cmd: Option<Commander> = None;
        settle_planet(&mut proj, &mut none_cmd, now);
    }
    let shield_pct = 100u32 + proj.shield * 28 + if proj.biome == 3 { 15 } else { 0 };
    (proj.ships * shield_pct + 99) / 100
}

fn posture_allows_target(posture: u32, is_owned_target: bool, target: &PlanetState) -> bool {
    match posture {
        // Defensive: may ONLY reinforce worlds already owned by `owner`
        0 => is_owned_target,
        // Expansionist: may reinforce owned worlds OR colonize unclaimed neutral worlds
        1 => is_owned_target || target.owner.is_none(),
        // Relic Hunter: may reinforce owned worlds OR strike Core/Inner Relic worlds (orbit_ring <= 1)
        2 => is_owned_target || planet_orbit_ring(target) <= 1,
        // Aggressive Raider: may dispatch to any non-self target
        3 => true,
        _ => false,
    }
}

/// Runs full on-chain tactical inference over live galaxy state and returns the highest-scoring
/// legal move strictly satisfying `AdmiralDoctrine` posture rules, 10-ship garrison floor,
/// cumulative ship dispatch cap, and Alloy / `$ASTRAL` spending caps.
///
/// Returns `None` (Hold / Stand By) if no legal move beats the neural `hold_score` (`out[3]`).
pub fn decide_best_order(
    owner: &Address,
    doc: &AdmiralDoctrine,
    planets: &Vec<PlanetState>,
    fleets: &Vec<Fleet>,
    commander: &Option<Commander>,
    astral_balance: i128,
    now: u32,
) -> Option<TacticalDecision> {
    if !doc.active || now > doc.expires_ledger || doc.posture > 3 {
        return None;
    }

    let epoch_ship_cap = doc.auto_defend_ratio * 2;
    let remaining_ship_cap = epoch_ship_cap.saturating_sub(doc.ships_dispatched);
    let can_drop_astral =
        doc.astral_spent + 25 <= doc.max_astral_spend && astral_balance >= 25;

    let mut best: Option<TacticalDecision> = None;

    for origin_raw in planets.iter() {
        if origin_raw.owner != Some(owner.clone()) {
            continue;
        }

        // Project origin garrison & commander alloy accrual to `now` identically to contract execution
        let mut settled_origin = origin_raw.clone();
        let mut settled_cmd = commander.clone();
        settle_planet(&mut settled_origin, &mut settled_cmd, now);

        let avail_above_floor = settled_origin.ships.saturating_sub(10);
        let max_ratio_send = ((settled_origin.ships.saturating_sub(1) * doc.auto_defend_ratio)
            / 100)
            .min(avail_above_floor);
        let max_legal_send = max_ratio_send.min(remaining_ship_cap);

        let origin_threat: i32 = if is_planet_threatened(settled_origin.id, owner, fleets, now) {
            100
        } else {
            0
        };
        let f0 = ((avail_above_floor as i32) * 3).clamp(0, 240);

        for target in planets.iter() {
            let is_self = settled_origin.id == target.id;
            let is_owned_target = target.owner == Some(owner.clone());
            let eff_def = effective_defense_at(&target, now);

            let send_ships = if is_self {
                max_legal_send
            } else if max_legal_send == 0 {
                0
            } else if is_owned_target {
                max_legal_send
            } else {
                (eff_def.saturating_add(12))
                    .max((max_legal_send * 3) / 4)
                    .min(max_legal_send)
                    .max(1)
            };

            let dx = (target.x - settled_origin.x) as i64;
            let dz = (target.z - settled_origin.z) as i64;
            let dist = isqrt(dx * dx + dz * dz) as i32;

            let target_threat: i32 =
                if is_owned_target && is_planet_threatened(target.id, owner, fleets, now) {
                    100
                } else {
                    0
                };
            let is_neutral: i32 = if target.owner.is_none() { 100 } else { 0 };
            let relic_score: i32 = match planet_orbit_ring(&target) {
                0 => 100,
                1 => 50,
                _ => 0,
            };
            let richness_score: i32 = (target.richness.clamp(1, 3) as i32) * 30;
            let proximity_bonus: i32 = (100 - (dist / 4)).clamp(0, 100);
            let force_adv: i32 = ((send_ships as i32) - (eff_def as i32)).clamp(-240, 240);

            let features: [i32; 8] = [
                f0,
                force_adv,
                origin_threat,
                target_threat,
                is_neutral,
                relic_score,
                richness_score,
                proximity_bonus,
            ];

            let scores = forward_mlp(&features, doc.posture);
            let hold_score = scores[3];

            if !is_self {
                // Action 0: Fleet Reinforce / Expand / Strike
                if send_ships > 0
                    && posture_allows_target(doc.posture, is_owned_target, &target)
                    && scores[0] > hold_score
                {
                    let is_better = match best {
                        None => true,
                        Some(ref cur) => scores[0] > cur.score,
                    };
                    if is_better {
                        best = Some(TacticalDecision {
                            action_kind: 0,
                            from_planet: settled_origin.id,
                            to_planet: target.id,
                            ships: send_ships,
                            score: scores[0],
                        });
                    }
                }
            } else {
                // Action 1: Emergency $ASTRAL Drop (+15 ships on origin)
                if can_drop_astral && scores[1] > hold_score {
                    let is_better = match best {
                        None => true,
                        Some(ref cur) => scores[1] > cur.score,
                    };
                    if is_better {
                        best = Some(TacticalDecision {
                            action_kind: 1,
                            from_planet: settled_origin.id,
                            to_planet: settled_origin.id,
                            ships: 15,
                            score: scores[1],
                        });
                    }
                }

                // Action 2: Aegis Shield Upgrade (+1 shield level on origin)
                if settled_origin.shield < 3 {
                    let cost_a = match settled_origin.shield {
                        0 => 75i128,
                        1 => 170i128,
                        _ => 320i128,
                    };
                    let alloy_ok = settled_cmd
                        .as_ref()
                        .map(|c| c.alloy >= cost_a)
                        .unwrap_or(false);
                    if doc.alloy_spent + cost_a <= doc.max_alloy_spend
                        && alloy_ok
                        && scores[2] > hold_score
                    {
                        let is_better = match best {
                            None => true,
                            Some(ref cur) => scores[2] > cur.score,
                        };
                        if is_better {
                            best = Some(TacticalDecision {
                                action_kind: 2,
                                from_planet: settled_origin.id,
                                to_planet: settled_origin.id,
                                ships: 0,
                                score: scores[2],
                            });
                        }
                    }
                }
            }
        }
    }

    best
}
