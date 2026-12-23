import { BIOMES, type BiomeId } from './defs';
import { hash, noise3D, rng } from './rng';

export interface PlanetBlueprint {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  biome: BiomeId;
  seed: number;
  neutralShips: number;
  ring: boolean;
  tilt: number;
  spin: number;
  orbitRing: 0 | 1 | 2; // 0 = Inner Relic, 1 = Mid Sector, 2 = Outer Rim
  homeSlot: number; // -1 if not a starting homeworld, 0..3 for empire spawns
  lanes: number[]; // Neighboring planet IDs connected by primary navigation lanes
}

const PLANET_NAMES = [
  'Solara Prime',
  'Vespera Core',
  'Zenith Relic',
  'Pyros Forge',
  'Lyra Shard',
  'Cryon Reach',
  'Vulcanis',
  'Aetherion',
  'Verdant Haven',
  'Glacius',
  'Nova Terra',
  'Cindergate',
  'Helios Cradle',
  'Prism Drift',
  'Aurelia',
  'Frosthelm',
  'Orionis',
  'Lumen Spire',
];

/** Builds the deterministic 18-planet Full Orbit galaxy sector (matches scripts/init-galaxy.mjs). */
export function buildGalaxy(galaxySeed = 2026): PlanetBlueprint[] {
  const r = rng(galaxySeed ^ 0x5f3759df);
  const raw: {
    id: number;
    biome: BiomeId;
    ships: number;
    x: number;
    z: number;
    orbit: 0 | 1 | 2;
    home: number;
  }[] = [
    // Inner Pulsar Relic Ring (3 high-value worlds around the central binary star)
    { id: 0, biome: 4, ships: 24, x: 42, z: 0, orbit: 0, home: -1 },
    { id: 1, biome: 4, ships: 24, x: -21, z: 36, orbit: 0, home: -1 },
    { id: 2, biome: 4, ships: 24, x: -21, z: -36, orbit: 0, home: -1 },
    // Mid Resource Ring (7 worlds)
    { id: 3, biome: 1, ships: 14, x: 96, z: 18, orbit: 1, home: -1 },
    { id: 4, biome: 2, ships: 14, x: 52, z: 84, orbit: 1, home: -1 },
    { id: 5, biome: 3, ships: 15, x: -28, z: 95, orbit: 1, home: -1 },
    { id: 6, biome: 1, ships: 14, x: -92, z: 40, orbit: 1, home: -1 },
    { id: 7, biome: 2, ships: 14, x: -88, z: -48, orbit: 1, home: -1 },
    { id: 8, biome: 0, ships: 12, x: -18, z: -98, orbit: 1, home: -1 },
    { id: 9, biome: 3, ships: 15, x: 64, z: -76, orbit: 1, home: -1 },
    // Outer Homeworld & Frontier Ring (8 worlds: 4 symmetric homeworlds + 4 border worlds)
    { id: 10, biome: 0, ships: 10, x: 162, z: 0, orbit: 2, home: 0 },
    { id: 11, biome: 1, ships: 12, x: 114, z: 114, orbit: 2, home: -1 },
    { id: 12, biome: 0, ships: 10, x: 0, z: 162, orbit: 2, home: 1 },
    { id: 13, biome: 2, ships: 12, x: -114, z: 114, orbit: 2, home: -1 },
    { id: 14, biome: 0, ships: 10, x: -162, z: 0, orbit: 2, home: 2 },
    { id: 15, biome: 3, ships: 12, x: -114, z: -114, orbit: 2, home: -1 },
    { id: 16, biome: 0, ships: 10, x: 0, z: -162, orbit: 2, home: 3 },
    { id: 17, biome: 2, ships: 12, x: 114, z: -114, orbit: 2, home: -1 },
  ];

  const blueprints: PlanetBlueprint[] = raw.map((p) => {
    const pSeed = hash(`stellar-planet-${galaxySeed}-${p.id}`);
    const radius =
      p.orbit === 0 ? 6.8 + r() * 0.7 : p.home >= 0 ? 6.2 : 5.0 + r() * 1.3;
    const y = (r() - 0.5) * (p.orbit === 0 ? 4 : 9);
    return {
      id: p.id,
      name: PLANET_NAMES[p.id] || `Sector-${p.id + 1}`,
      x: p.x,
      y,
      z: p.z,
      radius,
      biome: p.biome,
      seed: pSeed,
      neutralShips: p.ships,
      ring: p.id === 4 || p.id === 9 || p.id === 13 || p.id === 17,
      tilt: (r() - 0.5) * 0.55,
      spin: (0.12 + r() * 0.16) * (r() > 0.2 ? 1 : -1),
      orbitRing: p.orbit,
      homeSlot: p.home,
      lanes: [],
    };
  });

  // Connect each planet to its 3 closest neighbors to form readable hyperlane corridors
  for (const a of blueprints) {
    const near = blueprints
      .filter((b) => b.id !== a.id)
      .map((b) => ({ id: b.id, d: Math.hypot(a.x - b.x, a.z - b.z) }))
      .sort((u, v) => u.d - v.d)
      .slice(0, a.orbitRing === 0 ? 4 : 3);
    for (const n of near) {
      if (!a.lanes.includes(n.id)) a.lanes.push(n.id);
      const other = blueprints[n.id];
      if (!other.lanes.includes(a.id)) other.lanes.push(a.id);
    }
  }

  return blueprints;
}

/** Deterministic spherical terrain height in [-0.14, 0.22] * radius (ported from nostrPlanet). */
export function samplePlanetTerrain(nx: number, ny: number, nz: number, seed: number, biome: BiomeId): number {
  const n1 = noise3D(nx * 2.4, ny * 2.4, nz * 2.4, seed);
  const n2 = noise3D(nx * 5.6, ny * 5.6, nz * 5.6, seed + 17);
  const ridge = biome === 1 || biome === 2 ? Math.abs(n2) * 0.5 : n2 * 0.35;
  return Math.max(-0.12, n1 * 0.15 + ridge * 0.12 + 0.02);
}

/** Exact ledger transit calculation matching contracts/stellar-conquest/src/lib.rs. */
export function calcTravelLedgers(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  hasWarpGate: boolean,
): number {
  const dx = Math.round(bx) - Math.round(ax);
  const dz = Math.round(bz) - Math.round(az);
  const dist = Math.floor(Math.sqrt(dx * dx + dz * dz));
  const speedDiv = hasWarpGate ? 82 : 54;
  const raw = Math.floor((dist + speedDiv - 1) / speedDiv);
  return Math.max(2, Math.min(12, raw));
}

export function effectiveDefense(ships: number, shieldLvl: number, biome: BiomeId): number {
  const shieldPct = 100 + shieldLvl * 28 + BIOMES[biome].defenseBonus;
  return Math.ceil((ships * shieldPct) / 100);
}
