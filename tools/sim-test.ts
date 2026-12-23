// Headless deterministic simulation & balance test suite for the 48-world spiral galaxy.
import assert from 'node:assert/strict';
import { calcTravelLedgers, GALAXY_SIZE } from '../src/galaxy';
import { Sim } from '../src/sim';

// 1. Verify 48-world spiral galaxy, exploration/scouting, harvest, upgrade & capture
{
  const sim = new Sim(2026, 6_394_500, 1);
  assert.equal(sim.planets.length, GALAXY_SIZE, 'Expected 48 worlds in the spiral galaxy');
  assert.equal(sim.planets.filter((p) => p.def.orbitRing === 0).length, 4, 'Expected 4 core relics');

  const homeId = sim.homeworldForFaction(1);
  const alice = sim.joinCommander('GALICE', 'Alice', 1, false, homeId);
  assert.ok(alice);
  assert.equal(sim.planets[homeId].ships, 30);

  // Pick a neighboring planet
  const targetId = sim.planets[homeId].def.lanes[0];
  const scoutRes = sim.dispatchFleet('GALICE', homeId, targetId, 3, 1);
  assert.ok(scoutRes.fleet && scoutRes.fleet.mission === 1);

  // Advance to scout arrival -> discovers bonus resources & returns ships
  sim.advanceToLedger(scoutRes.fleet.arriveLedger, false);
  assert.equal(sim.planets[targetId].exploredBy, 'GALICE');
  assert.ok(alice.planetsExplored >= 2);
  assert.ok(alice.alloy > 140);

  // Active harvest bonus
  const beforeH = alice.alloy;
  assert.equal(sim.harvestPlanet('GALICE', homeId), null);
  assert.ok(alice.alloy > beforeH);

  // Attack & capture neighbor
  const eta = calcTravelLedgers(
    sim.planets[homeId].def.x,
    sim.planets[homeId].def.z,
    sim.planets[targetId].def.x,
    sim.planets[targetId].def.z,
    false,
    false,
  );
  const atk = sim.dispatchFleet('GALICE', homeId, targetId, 24, 0);
  assert.ok(atk.fleet);
  assert.equal(atk.fleet.arriveLedger, sim.ledger + eta);
  sim.advanceToLedger(atk.fleet.arriveLedger, false);
  assert.equal(sim.planets[targetId].owner, 'GALICE');
  assert.ok(sim.totalBattles >= 1);
}

// 2. Full 4-empire AI soak tests across 3 seeds
for (const seed of [2026, 7777, 9001]) {
  const sim = new Sim(seed, 6_394_500, 2);
  sim.populateBots(4);
  let battles = 0;
  let explores = 0;
  for (let i = 0; i < 160 && sim.winner === 0; i++) {
    sim.advanceToLedger(sim.ledger + 1, true);
    for (const ev of sim.events) {
      if (ev.type === 'battle') battles++;
      if (ev.type === 'explore') explores++;
    }
    sim.events.length = 0;
  }
  assert.ok(battles > 5, `Seed ${seed}: expected battles, got ${battles}`);
  assert.ok(explores > 2, `Seed ${seed}: expected scout missions, got ${explores}`);
  console.log(`PASS seed=${seed} worlds=${sim.planets.length} battles=${battles} explores=${explores} winner=F${sim.winner || 'none'}`);
}

console.log('ALL 48-WORLD SPIRAL GALAXY TESTS PASSED');
