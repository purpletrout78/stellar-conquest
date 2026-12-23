// Headless deterministic simulation & balance test suite for multi-sun galaxy + black holes + P30 ms clock.
import assert from 'node:assert/strict';
import { calcTravelLedgers, checkBlackHoleHazard } from '../src/galaxy';
import { computeFleetCommitment, randomSaltHex, verifyFleetCommitment } from '../src/crypto';
import { Sim } from '../src/sim';

// 1. Verify star systems, orbiting planets, black holes, and millisecond clock
{
  const sim = new Sim(2026, 6_394_500, 1);
  assert.ok(sim.systems.length === 16, `Expected 16 star systems, got ${sim.systems.length}`);
  assert.ok(sim.planets.length >= 36, `Expected >= 36 orbiting planets, got ${sim.planets.length}`);
  assert.equal(sim.blackHoles.length, 4, 'Expected 4 black holes (1 core + 3 rogue)');
  for (const sys of sim.systems) {
    assert.ok(sys.planetIds.length >= 2, `Star system ${sys.name} should have >= 2 planets`);
  }

  // Verify direct crossing of supermassive core triggers black hole hazard
  const hz = checkBlackHoleHazard(-120, 0, 120, 0, sim.blackHoles);
  assert.ok(hz.hit && hz.lossFraction > 0.8, 'Crossing core black hole should trigger severe loss');

  const homeId = sim.homeworldForFaction(1);
  const alice = sim.joinCommander('GALICE', 'Alice', 1, false, homeId);
  assert.ok(alice);
  const targetId = sim.planets[homeId].def.lanes[0];
  const scoutRes = sim.dispatchFleet('GALICE', homeId, targetId, 3, 1);
  assert.ok(scoutRes.fleet);
  assert.ok(scoutRes.fleet.arriveMs > scoutRes.fleet.startMs, 'Fleet must carry Protocol 30 millisecond timestamps');

  sim.advanceToLedger(scoutRes.fleet.arriveLedger, false);
  assert.equal(sim.planets[targetId].exploredBy, 'GALICE');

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
}

// 2. Multi-empire AI soak tests across 3 seeds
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
  assert.ok(battles > 4, `Seed ${seed}: expected battles, got ${battles}`);
  assert.ok(explores > 2, `Seed ${seed}: expected explores, got ${explores}`);
  console.log(`PASS seed=${seed} suns=${sim.systems.length} worlds=${sim.planets.length} battles=${battles} explores=${explores}`);
}

console.log('ALL PROTOCOL 30 MULTI-SUN & BLACK HOLE TESTS PASSED');

// 3. Verify WebCrypto SHA-256 stealth commit-reveal proof
const salt = randomSaltHex();
const hash = await computeFleetCommitment(19, salt);
assert.equal(hash.length, 64, 'Expected 32-byte SHA-256 hex digest');
assert.equal(await verifyFleetCommitment(19, salt, hash), true, 'Valid reveal must verify');
assert.equal(await verifyFleetCommitment(20, salt, hash), false, 'Tampered ship count must fail reveal');
console.log('PASS stealth SHA-256 commit-reveal verified');

// 4. Verify SEP-41 $ASTRAL token economy & CAP-0084 W-address player shard IDs
{
  const sim = new Sim(2026, 6_394_500, 1);
  const homeId = sim.homeworldForFaction(1);
  const alice = sim.joinCommander('GALICE', 'Alice', 1, false, homeId)!;
  assert.equal(alice.shardId, 1, 'Expected sequential CAP-0084 shard ID');
  assert.equal(alice.astral, 40, 'Expected 40 $ASTRAL welcome grant');
  assert.equal(sim.spendAstralBoost('GALICE', homeId), null);
  assert.equal(alice.astral, 15);
  assert.equal(sim.planets[homeId].ships, 45); // 30 + 15 Vanguard drop
  assert.ok(sim.spendAstralBoost('GALICE', homeId) !== null, 'Insufficient $ASTRAL should fail');
  console.log('PASS On-chain $ASTRAL currency & commander shard verified');
}
