// Headless deterministic simulation & balance test suite (runs via `pnpm test`).
import assert from 'node:assert/strict';
import { calcTravelLedgers } from '../src/galaxy';
import { Sim } from '../src/sim';

// 1. Deterministic ledger-timed fleet transit, accrual, upgrade, and capture
{
  const sim = new Sim(2026, 1000, 1);
  const alice = sim.joinCommander('GALICE', 'Alice', 1, false, 10);
  assert.ok(alice, 'Alice should join on homeworld 10');
  assert.equal(sim.planets[10].ships, 28);
  assert.equal(alice.alloy, 120);

  // Advance 4 ledgers -> resources & shipyard ships accrue
  sim.advanceToLedger(1004, false);
  assert.ok(alice.alloy > 120, 'Alloy should accrue per ledger');
  assert.ok(sim.planets[10].ships > 28, 'Shipyard should build ships per ledger');

  // Upgrade Extractor (kind 0) on planet 10
  const upErr = sim.upgradePlanet('GALICE', 10, 0);
  assert.equal(upErr, null, 'Extractor upgrade should succeed');
  assert.equal(sim.planets[10].extractor, 2);

  // Dispatch fleet from planet 10 -> neutral planet 3 (Pyros Forge, 14 neutral ships)
  const travel = calcTravelLedgers(
    sim.planets[10].def.x,
    sim.planets[10].def.z,
    sim.planets[3].def.x,
    sim.planets[3].def.z,
    false,
  );
  const { fleet, error } = sim.dispatchFleet('GALICE', 10, 3, 24);
  assert.equal(error, undefined);
  assert.ok(fleet);
  assert.equal(fleet.startLedger, 1004);
  assert.equal(fleet.arriveLedger, 1004 + travel);

  // Mid-flight check: smooth interpolation progress strictly in (0, 1)
  sim.advanceToLedger(1005, false);
  sim.subLedger = 0.5;
  const prog = sim.fleetProgress(fleet);
  assert.ok(prog > 0 && prog < 1, `Expected mid-flight progress in (0,1), got ${prog}`);
  assert.equal(sim.fleets.length, 1);

  // Arrival ledger check: resolves combat & captures planet 3
  sim.advanceToLedger(fleet.arriveLedger, false);
  assert.equal(sim.fleets.length, 0);
  assert.equal(sim.planets[3].owner, 'GALICE');
  assert.equal(sim.planets[3].faction, 1);
  assert.equal(sim.planets[3].ships, 10); // 24 attackers vs 14 neutral defenders

  // Snapshot serialization round-trip
  const snap = sim.snapshot();
  const clone = new Sim(2026, 1000, 1);
  clone.applyWireSnapshot(JSON.parse(JSON.stringify(snap)));
  assert.equal(clone.ledger, sim.ledger);
  assert.equal(clone.planets[3].owner, 'GALICE');
  assert.equal(clone.planets[10].extractor, 2);
}

// 2. Full 4-empire AI match soak test across 3 seeds
for (const seed of [2026, 7777, 9001]) {
  const sim = new Sim(seed, 2_000_000, 2);
  sim.populateBots(4);
  let battles = 0;
  let captures = 0;

  for (let i = 0; i < 180 && sim.winner === 0; i++) {
    sim.advanceToLedger(sim.ledger + 1, true);
    for (const ev of sim.events) {
      if (ev.type === 'battle') {
        battles++;
        if (ev.captured) captures++;
      }
    }
    sim.events.length = 0;
    for (const p of sim.planets) {
      assert.ok(Number.isFinite(p.ships) && p.ships >= 0, 'Planet ships must be finite non-negative');
    }
  }

  assert.ok(battles > 5, `Seed ${seed}: expected active AI battles, got ${battles}`);
  assert.ok(captures > 3, `Seed ${seed}: expected planet captures, got ${captures}`);
  console.log(
    `PASS seed=${seed} ledgers=${sim.ledger - 2_000_000} battles=${battles} captures=${captures} winner=F${sim.winner || 'none'}(${sim.winReason || 'ongoing'})`,
  );
}

console.log('ALL SIM TESTS PASSED');
