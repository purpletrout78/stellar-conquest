import { BIOMES, type BiomeId } from './defs';
import { hash, noise3D, rng } from './rng';

export type StarClass = 'O' | 'G' | 'K' | 'M' | 'P'; // Blue, Yellow, Orange, Red Dwarf, Pulsar

export interface StarSystemBlueprint {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  sunRadius: number;
  starClass: StarClass;
  color: number;
  coronaColor: number;
  arm: number; // -1 = Core, 0..3 = Spiral Arm
  planetIds: number[];
  parentBhId: number;    // -1 = orbits Supermassive Core (0,0,0), >= 1 = orbits minor Black Hole id
  bhOrbitRadius: number; // orbital radius around parent minor Black Hole
  bhOrbitAngle: number;  // initial orbital angle around parent minor Black Hole
  bhOrbitSpeed: number;  // angular velocity (rad/s) around parent minor Black Hole
}

export interface BlackHoleBlueprint {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  horizonRadius: number; // visual pitch-black event horizon
  dangerRadius: number;  // gravitational pull radius that damages/destroys fleets
  isSupermassive: boolean;
}

export interface PlanetBlueprint {
  id: number;
  systemId: number;
  name: string;
  // Base orbital anchor (live position orbits around its parent Sun!)
  x: number;
  y: number;
  z: number;
  orbitRadius: number;
  orbitAngle0: number;
  orbitSpeed: number; // radians per second (visual Keplerian motion)
  orbitInclination: number;
  radius: number; // compact realistic size relative to its parent sun
  biome: BiomeId;
  richness: 1 | 2 | 3;
  seed: number;
  neutralShips: number;
  ring: boolean;
  tilt: number;
  spin: number;
  arm: number;
  orbitRing: 0 | 1 | 2; // 0 = Core Relic, 1 = Mid Arm, 2 = Outer Frontier
  homeSlot: number;
  lanes: number[];
}

export interface GalaxyLayout {
  systems: StarSystemBlueprint[];
  planets: PlanetBlueprint[];
  blackHoles: BlackHoleBlueprint[];
}

export const GALAXY_RADIUS = 520;

const STAR_CLASSES: Record<StarClass, { color: number; corona: number; sunMin: number; sunMax: number }> = {
  O: { color: 0xaad4ff, corona: 0x38bdf8, sunMin: 7.4, sunMax: 8.6 },
  G: { color: 0xfff1bf, corona: 0xffc857, sunMin: 6.2, sunMax: 7.2 },
  K: { color: 0xffc58a, corona: 0xff8c42, sunMin: 5.4, sunMax: 6.4 },
  M: { color: 0xff947a, corona: 0xe64833, sunMin: 4.6, sunMax: 5.4 },
  P: { color: 0xfff6d1, corona: 0xffd166, sunMin: 6.6, sunMax: 7.4 },
};

const SYS_NAMES = [
  'Solara', 'Vespera', 'Zenith', 'Aetheris',
  'Cygnus', 'Lyra', 'Pyros', 'Kaelon',
  'Vega', 'Orionis', 'Thalassa', 'Helios',
  'Nyxis', 'Draco', 'Arcturus', 'Eos',
  'Polaris', 'Aurion',
];

const ROMAN = ['I', 'II', 'III', 'IV'];

/**
 * Generates a realistic 4-arm barred spiral galaxy:
 * - 1 Supermassive Black Hole at the galactic core (0, 0, 0) + 3 Rogue Stellar Black Holes
 * - 16 Star Systems with glowing Suns distributed along 4 sweeping spiral arms
 * - 42 compact planets orbiting their parent Suns in real Keplerian motion (2–3 per Sun!)
 */
export function buildGalaxyLayout(galaxySeed = 2026): GalaxyLayout {
  const r = rng(galaxySeed ^ 0x5f3759df);
  const systems: StarSystemBlueprint[] = [];
  const planets: PlanetBlueprint[] = [];

  // 1. Black Holes: Supermassive Core + 3 Rogue Gravity Wells in cross-arm shortcuts
  const blackHoles: BlackHoleBlueprint[] = [
    {
      id: 0,
      name: 'Sagittarius Prime',
      x: 0,
      y: 0,
      z: 0,
      horizonRadius: 15,
      dangerRadius: 52,
      isSupermassive: true,
    },
    {
      id: 1,
      name: 'Gargantua-IX',
      x: 195,
      y: 4,
      z: -155,
      horizonRadius: 8.5,
      dangerRadius: 46,
      isSupermassive: false,
    },
    {
      id: 2,
      name: 'Erebus Rift',
      x: -210,
      y: -6,
      z: 145,
      horizonRadius: 8.5,
      dangerRadius: 46,
      isSupermassive: false,
    },
    {
      id: 3,
      name: 'Void Maw',
      x: -145,
      y: 5,
      z: -215,
      horizonRadius: 7.5,
      dangerRadius: 42,
      isSupermassive: false,
    },
  ];

  // 2. Build 16 Star Systems (4 Inner Relic Systems + 12 Spiral Arm Systems = 3 per arm)
  let sysId = 0;
  let planetId = 0;

  // 2a. 4 Core Relic Star Systems orbiting safely outside the Supermassive Black Hole
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2 + 0.42;
    const dist = 112;
    const sx = Math.round(Math.cos(angle) * dist);
    const sz = Math.round(Math.sin(angle) * dist);
    const sy = (r() - 0.5) * 10;
    const sc = STAR_CLASSES.P;
    const sunRadius = sc.sunMin + r() * (sc.sunMax - sc.sunMin);
    const sys: StarSystemBlueprint = {
      id: sysId,
      name: SYS_NAMES[sysId],
      x: sx,
      y: sy,
      z: sz,
      sunRadius,
      starClass: 'P',
      color: sc.color,
      coronaColor: sc.corona,
      arm: -1,
      planetIds: [],
      parentBhId: -1,
      bhOrbitRadius: 0,
      bhOrbitAngle: 0,
      bhOrbitSpeed: 0,
    };
    systems.push(sys);

    // 2 planets orbiting each core sun (1 Relic + 1 Forge/Crystal guardian)
    for (let j = 0; j < 2; j++) {
      const orbitRadius = sunRadius + 14 + j * 13;
      const orbitAngle0 = r() * Math.PI * 2;
      const orbitSpeed = (0.045 / Math.sqrt(orbitRadius / 18)) * (r() > 0.15 ? 1 : -1);
      const isRelic = j === 0;
      const biome: BiomeId = isRelic ? 4 : ((i % 2) + 1) as BiomeId;
      const bp: PlanetBlueprint = {
        id: planetId,
        systemId: sys.id,
        name: `${sys.name} ${ROMAN[j]}`,
        x: Math.round(sx + Math.cos(orbitAngle0) * orbitRadius),
        y: sy,
        z: Math.round(sz + Math.sin(orbitAngle0) * orbitRadius),
        orbitRadius,
        orbitAngle0,
        orbitSpeed,
        orbitInclination: (r() - 0.5) * 0.12,
        radius: isRelic ? 2.85 : 2.15,
        biome,
        richness: isRelic ? 3 : 2,
        seed: hash(`sc-planet-${galaxySeed}-${planetId}`),
        neutralShips: isRelic ? 24 : 15,
        ring: isRelic && i % 2 === 0,
        tilt: (r() - 0.5) * 0.45,
        spin: 0.25 + r() * 0.2,
        arm: -1,
        orbitRing: 0,
        homeSlot: -1,
        lanes: [],
      };
      sys.planetIds.push(planetId);
      planets.push(bp);
      planetId++;
    }
    sysId++;
  }

  // 2b. 12 Spiral Arm Star Systems (3 per sweeping arm, 2–3 planets each!)
  const classCycle: StarClass[] = ['G', 'K', 'O', 'M'];
  for (let arm = 0; arm < 4; arm++) {
    const baseAngle = (arm / 4) * Math.PI * 2;
    for (let step = 0; step < 3; step++) {
      const t = step / 2; // 0 = inner arm, 0.5 = mid arm (homeworld!), 1 = outer rim
      const dist = 215 + t * 235;
      const twist = 0.55 + t * 1.45;
      const angle = baseAngle + twist + (r() - 0.5) * 0.12;
      const sx = Math.round(Math.cos(angle) * dist);
      const sz = Math.round(Math.sin(angle) * dist);
      const sy = (r() - 0.5) * (12 + t * 16);

      const starClass: StarClass = step === 1 ? 'G' : classCycle[(arm + step) % classCycle.length];
      const sc = STAR_CLASSES[starClass];
      const sunRadius = sc.sunMin + r() * (sc.sunMax - sc.sunMin);

      const sys: StarSystemBlueprint = {
        id: sysId,
        name: SYS_NAMES[sysId % SYS_NAMES.length],
        x: sx,
        y: sy,
        z: sz,
        sunRadius,
        starClass,
        color: sc.color,
        coronaColor: sc.corona,
        arm,
        planetIds: [],
        parentBhId: -1,
        bhOrbitRadius: 0,
        bhOrbitAngle: 0,
        bhOrbitSpeed: 0,
      };
      systems.push(sys);

      const numPlanets = step === 1 ? 3 : r() > 0.35 ? 3 : 2;
      for (let j = 0; j < numPlanets; j++) {
        const orbitRadius = sunRadius + 13 + j * 11.5;
        const orbitAngle0 = (j / numPlanets) * Math.PI * 2 + r() * 0.9;
        const orbitSpeed = (0.051 / Math.sqrt(orbitRadius / 16)) * (r() > 0.1 ? 1 : -1);
        const isHome = step === 1 && j === 0;
        const biomePool: BiomeId[] = [0, 1, 2, 3];
        const biome: BiomeId = isHome ? 0 : biomePool[(arm + step + j * 2) % biomePool.length];
        const richness: 1 | 2 | 3 = isHome ? 2 : t < 0.25 ? 3 : r() > 0.48 ? 2 : 1;

        const bp: PlanetBlueprint = {
          id: planetId,
          systemId: sys.id,
          name: `${sys.name} ${ROMAN[j]}`,
          x: Math.round(sx + Math.cos(orbitAngle0) * orbitRadius),
          y: sy,
          z: Math.round(sz + Math.sin(orbitAngle0) * orbitRadius),
          orbitRadius,
          orbitAngle0,
          orbitSpeed,
          orbitInclination: (r() - 0.5) * 0.1,
          radius: isHome ? 2.55 : 1.55 + richness * 0.32 + r() * 0.18,
          biome,
          richness,
          seed: hash(`sc-planet-${galaxySeed}-${planetId}`),
          neutralShips: isHome ? 10 : Math.round(8 + (1 - t) * 8 + richness * 2),
          ring: !isHome && j === numPlanets - 1 && r() > 0.52,
          tilt: (r() - 0.5) * 0.5,
          spin: 0.22 + r() * 0.22,
          arm,
          orbitRing: step === 0 ? 1 : 2,
          homeSlot: isHome ? arm : -1,
          lanes: [],
        };
        sys.planetIds.push(planetId);
        planets.push(bp);
        planetId++;
      }
      sysId++;
    }
  }

  // 2c. Bind closest non-core Star System to each minor Black Hole as a hierarchical satellite system,
  //     and guarantee safe radial clearance for all other systems so NO planet or sun ever clips a Black Hole!
  const getMaxPlanetOrbit = (sys: StarSystemBlueprint): number => {
    let maxR = sys.sunRadius;
    for (const pid of sys.planetIds) {
      const bp = planets[pid];
      if (bp) maxR = Math.max(maxR, bp.orbitRadius + bp.radius);
    }
    return maxR;
  };

  const syncSystemPlanets = (sys: StarSystemBlueprint): void => {
    for (const pid of sys.planetIds) {
      const bp = planets[pid];
      if (!bp) continue;
      bp.x = Math.round(sys.x + Math.cos(bp.orbitAngle0) * bp.orbitRadius);
      bp.y = sys.y;
      bp.z = Math.round(sys.z + Math.sin(bp.orbitAngle0) * bp.orbitRadius);
    }
  };

  const minorBhs = blackHoles.filter((bh) => !bh.isSupermassive);
  for (const bh of minorBhs) {
    let bestSys: StarSystemBlueprint | null = null;
    let bestDist = Infinity;
    for (const sys of systems) {
      if (sys.arm < 0 || sys.parentBhId >= 0) continue;
      const d = Math.hypot(sys.x - bh.x, sys.z - bh.z);
      if (d < bestDist) {
        bestDist = d;
        bestSys = sys;
      }
    }
    if (bestSys) {
      const maxPlanetOrbit = getMaxPlanetOrbit(bestSys);
      bestSys.parentBhId = bh.id;
      bestSys.bhOrbitRadius = bh.dangerRadius + maxPlanetOrbit + 18;
      bestSys.bhOrbitAngle = Math.atan2(bestSys.z - bh.z, bestSys.x - bh.x);
      bestSys.bhOrbitSpeed = (0.036 + r() * 0.014) * 0.35;
      bestSys.x = Math.round(bh.x + Math.cos(bestSys.bhOrbitAngle) * bestSys.bhOrbitRadius);
      bestSys.y = bh.y + (r() - 0.5) * 6;
      bestSys.z = Math.round(bh.z + Math.sin(bestSys.bhOrbitAngle) * bestSys.bhOrbitRadius);
      syncSystemPlanets(bestSys);
    }
  }

  // Ensure all non-satellite systems have guaranteed radial clearance from every minor Black Hole's orbital ring
  for (const sys of systems) {
    if (sys.parentBhId > 0) continue;
    const maxPlanetOrbit = getMaxPlanetOrbit(sys);
    const ang = Math.atan2(sys.z, sys.x);
    let rSys = Math.hypot(sys.x, sys.z);
    let moved = false;

    for (let pass = 0; pass < 3; pass++) {
      let adjusted = false;
      for (const bh of minorBhs) {
        const rBh = Math.hypot(bh.x, bh.z);
        const minClear = bh.dangerRadius + maxPlanetOrbit + 14;
        if (Math.abs(rSys - rBh) < minClear) {
          const inward = rBh - minClear;
          const outward = rBh + minClear;
          // Prefer whichever direction is closer, unless inward would crowd the Core Relic ring (~156)
          if (rSys < rBh && inward >= 158) {
            rSys = inward;
          } else {
            rSys = outward;
          }
          adjusted = true;
          moved = true;
        }
      }
      if (!adjusted) break;
    }

    if (moved) {
      sys.x = Math.round(Math.cos(ang) * rSys);
      sys.z = Math.round(Math.sin(ang) * rSys);
      syncSystemPlanets(sys);
    }
  }

  // 3. Hyperlanes between planets inside the same star system + nearest inter-system gateways
  for (const sys of systems) {
    for (let i = 0; i < sys.planetIds.length - 1; i++) {
      const a = planets[sys.planetIds[i]];
      const b = planets[sys.planetIds[i + 1]];
      if (!a.lanes.includes(b.id)) a.lanes.push(b.id);
      if (!b.lanes.includes(a.id)) b.lanes.push(a.id);
    }
  }

  for (const a of planets) {
    const others = planets
      .filter((b) => b.systemId !== a.systemId)
      .map((b) => ({ id: b.id, d: Math.hypot(a.x - b.x, a.z - b.z) }))
      .sort((u, v) => u.d - v.d)
      .slice(0, a.orbitRing === 0 ? 2 : 1);
    for (const o of others) {
      if (!a.lanes.includes(o.id)) a.lanes.push(o.id);
      if (!planets[o.id].lanes.includes(a.id)) planets[o.id].lanes.push(a.id);
    }
  }

  return { systems, planets, blackHoles };
}

/** Backwards-compatible wrapper for scripts needing just the planet list. */
export function buildGalaxy(galaxySeed = 2026): PlanetBlueprint[] {
  return buildGalaxyLayout(galaxySeed).planets;
}

const _sysPos = { x: 0, y: 0, z: 0 };
const _bhPos = { x: 0, y: 0, z: 0 };

/**
 * Live galactic orbital position of a Star System (Sun):
 * - If bound to a minor Black Hole (`parentBhId > 0` and `blackHoles` supplied), orbits that moving minor Black Hole hierarchically.
 * - Otherwise orbits the Supermassive Core Black Hole (0, 0, 0) with Keplerian differential angular velocity (ω ∝ 1 / r^1.15).
 */
export function getSystemOrbitPos(
  sys: StarSystemBlueprint,
  tSec: number,
  out: { x: number; y: number; z: number },
  blackHoles?: BlackHoleBlueprint[],
): void {
  if (sys.parentBhId > 0 && blackHoles) {
    const bh = blackHoles.find((b) => b.id === sys.parentBhId);
    if (bh) {
      getBlackHoleOrbitPos(bh, tSec, _bhPos);
      const ang = sys.bhOrbitAngle + tSec * sys.bhOrbitSpeed;
      out.x = _bhPos.x + Math.cos(ang) * sys.bhOrbitRadius;
      out.y = sys.y;
      out.z = _bhPos.z + Math.sin(ang) * sys.bhOrbitRadius;
      return;
    }
  }
  const r = Math.hypot(sys.x, sys.z);
  if (r < 1e-3) {
    out.x = sys.x;
    out.y = sys.y;
    out.z = sys.z;
    return;
  }
  const ang0 = Math.atan2(sys.z, sys.x);
  const omega = 0.95 / Math.pow(Math.max(40, r), 1.15);
  const ang = ang0 + tSec * omega;
  out.x = Math.cos(ang) * r;
  out.y = sys.y;
  out.z = Math.sin(ang) * r;
}

/**
 * Live galactic orbital position of a Black Hole around the Supermassive Core Black Hole (0, 0, 0).
 * The Supermassive Core remains anchored at (0, 0, 0), while minor (rogue) Black Holes revolve
 * with the same Keplerian differential angular velocity (ω ∝ 1 / r^1.15) as Star Systems.
 */
export function getBlackHoleOrbitPos(
  bh: BlackHoleBlueprint,
  tSec: number,
  out: { x: number; y: number; z: number },
): void {
  const r = Math.hypot(bh.x, bh.z);
  if (bh.isSupermassive || r < 8) {
    out.x = bh.x;
    out.y = bh.y;
    out.z = bh.z;
    return;
  }
  const ang0 = Math.atan2(bh.z, bh.x);
  const omega = 0.95 / Math.pow(Math.max(40, r), 1.15);
  const ang = ang0 + tSec * omega;
  out.x = Math.cos(ang) * r;
  out.y = bh.y;
  out.z = Math.sin(ang) * r;
}

/**
 * Live orbital position of a Deep-Space Defense Station:
 * - When `planets` and `systems` are provided and `st.originPlanet` is a valid planet index,
 *   the station orbits that planet's parent Star System (Sun) in Keplerian motion while following
 *   the moving Star System through the galaxy.
 * - Otherwise falls back to orbiting the Supermassive Core Black Hole (0, 0, 0).
 */
export function getStationOrbitPos(
  st: { x: number; z: number; originPlanet?: number },
  tSec: number,
  out: { x: number; y: number; z: number },
  planets?: readonly ({ systemId: number } | { def: { systemId: number } })[],
  systems?: readonly StarSystemBlueprint[],
  blackHoles?: BlackHoleBlueprint[],
): void {
  const originIdx = typeof st.originPlanet === 'number' ? st.originPlanet : -1;
  if (planets && systems && originIdx >= 0 && originIdx < planets.length) {
    const orig = planets[originIdx];
    const sysId = orig ? ('systemId' in orig ? orig.systemId : orig.def.systemId) : -1;
    const sys = sysId >= 0 ? systems[sysId] : undefined;
    if (sys) {
      getSystemOrbitPos(sys, tSec, _sysPos, blackHoles);
      const r = Math.max(sys.sunRadius + 8, Math.min(135, Math.hypot(st.x - sys.x, st.z - sys.z)));
      const ang0 = Math.atan2(st.z - sys.z, st.x - sys.x);
      const omega = 0.085 / Math.pow(Math.max(12, r) / 28, 1.3);
      out.x = _sysPos.x + Math.cos(ang0 + tSec * omega) * r;
      out.y = _sysPos.y;
      out.z = _sysPos.z + Math.sin(ang0 + tSec * omega) * r;
      return;
    }
  }
  const r = Math.hypot(st.x, st.z);
  if (r < 1e-3) {
    out.x = st.x;
    out.y = 0;
    out.z = st.z;
    return;
  }
  const ang0 = Math.atan2(st.z, st.x);
  const omega = 0.95 / Math.pow(Math.max(40, r), 1.15);
  const ang = ang0 + tSec * omega;
  out.x = Math.cos(ang) * r;
  out.y = 0;
  out.z = Math.sin(ang) * r;
}

export function getStationSystemRadius(
  origin: { x: number; z: number },
  sys: { x: number; z: number },
  maxContractRange = 135,
): number {
  const offset = Math.ceil(Math.hypot(origin.x - sys.x, origin.z - sys.z));
  return Math.max(48, maxContractRange - offset);
}

/** Live orbital world position of a planet around its moving parent Sun at elapsed time `tSec`. */
export function getPlanetOrbitPos(
  bp: PlanetBlueprint,
  sys: StarSystemBlueprint,
  tSec: number,
  out: { x: number; y: number; z: number },
  blackHoles?: BlackHoleBlueprint[],
): void {
  getSystemOrbitPos(sys, tSec, _sysPos, blackHoles);
  const ang = bp.orbitAngle0 + tSec * bp.orbitSpeed;
  out.x = _sysPos.x + Math.cos(ang) * bp.orbitRadius;
  out.z = _sysPos.z + Math.sin(ang) * bp.orbitRadius;
  out.y = _sysPos.y + Math.sin(ang) * bp.orbitRadius * Math.sin(bp.orbitInclination);
}

/** Check if a straight/curved fleet path crosses any Black Hole's gravitational danger zone. */
export function checkBlackHoleHazard(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  blackHoles: BlackHoleBlueprint[],
): { hit: BlackHoleBlueprint | null; minDist: number; lossFraction: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1;
  let worst: BlackHoleBlueprint | null = null;
  let bestRatio = 99;
  let worstMinDist = 9999;

  for (const bh of blackHoles) {
    const t = Math.max(0.05, Math.min(0.95, ((bh.x - ax) * dx + (bh.z - az) * dz) / lenSq));
    const px = ax + dx * t;
    const pz = az + dz * t;
    const d = Math.hypot(bh.x - px, bh.z - pz);
    const ratio = d / bh.dangerRadius;
    if (ratio < 1.0 && ratio < bestRatio) {
      bestRatio = ratio;
      worst = bh;
      worstMinDist = d;
    }
  }

  if (!worst) return { hit: null, minDist: worstMinDist, lossFraction: 0 };
  // Inside event horizon = catastrophic loss (95%–100%); outer gravity well = 25%–75% loss
  const depth = Math.max(0, Math.min(1, 1 - worstMinDist / worst.dangerRadius));
  const lossFraction = worstMinDist <= worst.horizonRadius * 1.15 ? 0.96 : 0.22 + depth * 0.62;
  return { hit: worst, minDist: worstMinDist, lossFraction };
}

export interface StationHazardInput {
  id: number;
  owner: string;
  x: number;
  z: number;
  hp: number;
  power: number;
  radius: number;
}

/** Check if a fleet path passes within any hostile Deep-Space Defense Station's interception radius. */
export function checkStationInterception(
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  stations: StationHazardInput[],
  fleetOwner: string,
): { hits: StationHazardInput[]; totalDamage: number } {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  const hits: StationHazardInput[] = [];
  let totalDamage = 0;

  for (const st of stations) {
    if (st.hp <= 0 || st.owner === fleetOwner) continue;
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((st.x - x1) * dx + (st.z - z1) * dz) / lenSq)) : 0;
    const px = x1 + dx * t;
    const pz = z1 + dz * t;
    const dist = Math.hypot(st.x - px, st.z - pz);
    if (dist <= st.radius) {
      hits.push(st);
      totalDamage += Math.min(st.power, st.hp);
    }
  }

  return { hits, totalDamage };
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
  const speedDiv = isScout ? 72 : hasWarpGate ? 82 : 48;
  const raw = Math.floor((dist + speedDiv - 1) / speedDiv);
  return Math.max(4, Math.min(28, raw));
}

export function effectiveDefense(ships: number, shieldLvl: number, biome: BiomeId): number {
  const shieldPct = 100 + shieldLvl * 28 + BIOMES[biome].defenseBonus;
  return Math.ceil((ships * shieldPct) / 100);
}
