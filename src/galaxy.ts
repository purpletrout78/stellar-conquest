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
  richness: 1 | 2 | 3; // 1 = Standard, 2 = Rich, 3 = Abundant
  seed: number;
  neutralShips: number;
  ring: boolean;
  tilt: number;
  spin: number;
  arm: number; // -1 = Core Relic, 0..3 = Spiral Arm index
  orbitRing: 0 | 1 | 2; // 0 = Core Relic, 1 = Mid Arm, 2 = Outer Frontier
  homeSlot: number; // -1 if not a starting homeworld, 0..3 for empire spawns
  lanes: number[];
}

export const GALAXY_SIZE = 48;
export const GALAXY_RADIUS = 380;

const SYLLABLES_A = [
  'Sol', 'Ves', 'Zen', 'Pyr', 'Lyr', 'Cry', 'Vul', 'Aet', 'Ver', 'Gla', 'Nov', 'Cin',
  'Hel', 'Pri', 'Aur', 'Fro', 'Ori', 'Lum', 'Kal', 'Thal', 'Nyx', 'Dra', 'Eos', 'Zeph',
];
const SYLLABLES_B = [
  'ara', 'pera', 'ith', 'os', 'ia', 'on', 'can', 'ion', 'dant', 'cius', 'va', 'der',
  'ios', 'ism', 'elia', 'helm', 'ionis', 'men', 'ris', 'os', 'ora', 'vex', 'lux', 'mar',
];

function planetName(id: number, r: () => number, isRelic: boolean): string {
  if (isRelic) return ['Solara Core', 'Vespera Relic', 'Zenith Spire', 'Aether Crown'][id] || `Relic-${id}`;
  const a = SYLLABLES_A[(id * 3 + Math.floor(r() * 5)) % SYLLABLES_A.length];
  const b = SYLLABLES_B[(id * 5 + Math.floor(r() * 7)) % SYLLABLES_B.length];
  return `${a}${b} ${['Prime', 'IV', 'II', 'IX', 'Reach', 'Drift', 'Gate', 'VII'][id % 8]}`;
}

/**
 * Generates a true 4-arm barred spiral galaxy with 48 worlds:
 * - 4 Central Pulsar Relics around the galactic core (victory prizes)
 * - 4 sweeping logarithmic spiral arms with 11 worlds each (44 worlds)
 *   - 4 symmetric outer-mid homeworlds (one per spiral arm)
 *   - Richness tiers (1..3) so resource hotspots are visible across the arms
 */
export function buildGalaxy(galaxySeed = 2026): PlanetBlueprint[] {
  const r = rng(galaxySeed ^ 0x5f3759df);
  const blueprints: PlanetBlueprint[] = [];

  // 1. Galactic Core Relics (4 worlds orbiting the bright galactic bulge)
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2 + 0.35;
    const dist = 56;
    const x = Math.round(Math.cos(angle) * dist);
    const z = Math.round(Math.sin(angle) * dist);
    const y = (r() - 0.5) * 8;
    const seed = hash(`stellar-planet-${galaxySeed}-${i}`);
    blueprints.push({
      id: i,
      name: planetName(i, r, true),
      x,
      y,
      z,
      radius: 7.4,
      biome: 4,
      richness: 3,
      seed,
      neutralShips: 26,
      ring: i % 2 === 0,
      tilt: (r() - 0.5) * 0.45,
      spin: 0.14 + r() * 0.1,
      arm: -1,
      orbitRing: 0,
      homeSlot: -1,
      lanes: [],
    });
  }

  // 2. Four Logarithmic Spiral Arms (11 planets per arm = 44 worlds)
  let id = 4;
  const perArm = 11;
  const armCount = 4;
  for (let arm = 0; arm < armCount; arm++) {
    const baseAngle = (arm / armCount) * Math.PI * 2;
    for (let step = 0; step < perArm; step++) {
      const t = step / (perArm - 1); // 0 = near core, 1 = outer rim
      const dist = 94 + t * (GALAXY_RADIUS - 102);
      const twist = t * 2.15; // smooth sweeping spiral curvature
      const jitterAng = (r() - 0.5) * (0.12 + t * 0.14);
      const jitterRad = (r() - 0.5) * 20;
      const angle = baseAngle + twist + jitterAng;
      const rad = dist + jitterRad;
      const x = Math.round(Math.cos(angle) * rad);
      const z = Math.round(Math.sin(angle) * rad);
      const y = (r() - 0.5) * (10 + t * 18);

      const isHome = step === 6; // symmetric spawn point along each spiral arm
      const biomePool: BiomeId[] = [0, 1, 2, 3];
      const biome: BiomeId = isHome
        ? 0
        : biomePool[(arm + step * 3 + Math.floor(r() * 2)) % biomePool.length];
      const richness: 1 | 2 | 3 = isHome
        ? 2
        : t < 0.35
          ? 3
          : r() > 0.52
            ? 2
            : 1;
      const neutralShips = isHome ? 10 : Math.round(8 + (1 - t) * 11 + richness * 2);

      const seed = hash(`stellar-planet-${galaxySeed}-${id}`);
      blueprints.push({
        id,
        name: planetName(id, r, false),
        x,
        y,
        z,
        radius: isHome ? 6.8 : 4.6 + richness * 0.85 + r() * 0.45,
        biome,
        richness,
        seed,
        neutralShips,
        ring: !isHome && r() > 0.72,
        tilt: (r() - 0.5) * 0.55,
        spin: (0.1 + r() * 0.16) * (r() > 0.18 ? 1 : -1),
        arm,
        orbitRing: t < 0.42 ? 1 : 2,
        homeSlot: isHome ? arm : -1,
        lanes: [],
      });
      id++;
    }
  }

  // 3. Connect spiral arm chains + nearest cross-arm hyperlanes
  for (const a of blueprints) {
    const near = blueprints
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        id: b.id,
        d: Math.hypot(a.x - b.x, a.z - b.z) * (a.arm === b.arm ? 0.78 : 1.0),
      }))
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

export function samplePlanetTerrain(
  nx: number,
  ny: number,
  nz: number,
  seed: number,
  biome: BiomeId,
): number {
  const n1 = noise3D(nx * 2.5, ny * 2.5, nz * 2.5, seed);
  const n2 = noise3D(nx * 5.8, ny * 5.8, nz * 5.8, seed + 17);
  const ridge = biome === 1 || biome === 2 ? Math.abs(n2) * 0.55 : n2 * 0.35;
  return Math.max(-0.12, n1 * 0.16 + ridge * 0.12 + 0.02);
}

/** Exact ledger transit calculation matching contracts/stellar-conquest/src/lib.rs. */
export function calcTravelLedgers(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  hasWarpGate: boolean,
  isScout = false,
): number {
  const dx = Math.round(bx) - Math.round(ax);
  const dz = Math.round(bz) - Math.round(az);
  const dist = Math.floor(Math.sqrt(dx * dx + dz * dz));
  const baseDiv = hasWarpGate ? 115 : 76;
  const speedDiv = isScout ? baseDiv + 35 : baseDiv;
  const raw = Math.floor((dist + speedDiv - 1) / speedDiv);
  return Math.max(2, Math.min(14, raw));
}

export function effectiveDefense(ships: number, shieldLvl: number, biome: BiomeId): number {
  const shieldPct = 100 + shieldLvl * 28 + BIOMES[biome].defenseBonus;
  return Math.ceil((ships * shieldPct) / 100);
}
