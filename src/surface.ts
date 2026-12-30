import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BIOMES, FACTIONS } from './defs';
import {
  GALAXY_RADIUS,
  getBlackHoleOrbitPos,
  getPlanetOrbitPos,
  getSystemOrbitPos,
  samplePlanetTerrain,
  type PlanetBlueprint,
  type StarSystemBlueprint,
} from './galaxy';
import { buildShipGeometry } from './models';
import { rng } from './rng';
import type { PlanetSim, Sim } from './sim';

const SURFACE_R = 48; // Full-scale globe radius so aerial flight feels vast and crisp (zero clipping!)
const HP = Math.PI / 2;

type V3 = [number, number, number];

/** Procedural part builder with vertex colors for crisp articulated rigs & multi-part structures. */
function part(
  g: T.BufferGeometry,
  c: string | number,
  p: V3 = [0, 0, 0],
  r: V3 = [0, 0, 0],
  s: V3 | number = 1,
): T.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  if (g.index) g.dispose();
  geo.deleteAttribute('uv');
  geo.applyMatrix4(
    new T.Matrix4().compose(
      new T.Vector3(...p),
      new T.Quaternion().setFromEuler(new T.Euler(...r)),
      typeof s === 'number' ? new T.Vector3(s, s, s) : new T.Vector3(...s),
    ),
  );
  const col = new T.Color(c);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
  geo.setAttribute('color', new T.BufferAttribute(a, 3));
  return geo;
}

function joinGeos(...gs: T.BufferGeometry[]): T.BufferGeometry {
  const merged = mergeGeometries(gs)!;
  for (const g of gs) g.dispose();
  return merged;
}
const ball = (r: number, d = 10) => new T.SphereGeometry(r, d, Math.ceil(d * 0.7));
const caps = (r: number, l: number) => new T.CapsuleGeometry(r, l, 4, 8);
const tube = (a: number, b: number, h: number, n = 8) => new T.CylinderGeometry(a, b, h, n);
const box = (x: number, y: number, z: number) => new T.BoxGeometry(x, y, z);
const cone = (r: number, h: number, n = 7) => new T.ConeGeometry(r, h, n);
const torus = (r: number, t: number, rs = 6, ts = 18) => new T.TorusGeometry(r, t, rs, ts);

function tintHex(hex: string, hShift: number, sShift: number, lShift: number): number {
  const c = new T.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(
    (hsl.h + hShift + 1) % 1,
    T.MathUtils.clamp(hsl.s + sShift, 0.08, 0.95),
    T.MathUtils.clamp(hsl.l + lShift, 0.12, 0.88),
  );
  return c.getHex();
}

interface FaunaProfile {
  groundName: string;
  flyerName: string;
  main: number;
  dark: number;
  accent: number;
  glow: number;
  flyerMain: number;
  flyerWing: number;
  hornScale: number;
  bodyScale: number;
  isBiped: boolean;
  flapSpeed: number;
  flapAmp: number;
  hipY: number;
}

/** Deterministically generates unique vertebrate/alien fauna traits & species names per planet using `bp.seed`. */
function getPlanetFaunaProfile(bp: PlanetBlueprint): FaunaProfile {
  const rr = rng(bp.seed ^ 0x9e3779b9);
  const hShift = (rr() - 0.5) * 0.16;
  const sShift = (rr() - 0.5) * 0.18;
  const lShift = (rr() - 0.5) * 0.12;
  const hornScale = 0.78 + rr() * 0.56;
  const bodyScale = 0.86 + rr() * 0.32;

  const baseSpecs: {
    groundBases: string[];
    flyerBases: string[];
    prefixes: string[];
    cols: [string, string, string, string, string, string];
    isBiped: boolean;
    flapSpeed: number;
    flapAmp: number;
    hipY: number;
  }[] = [
    // Biome 0 (Terran): Grazing Antelope / Horned Strider + Soaring Seabirds / Sky-Eagles
    {
      groundBases: ['Antelope', 'Horned Strider', 'Plains Oryx', 'Crown Gazelle'],
      flyerBases: ['Sky-Eagle', 'Sea Albatross', 'Wind Falcon', 'Crest Osprey'],
      prefixes: ['Amber', 'Verdant', 'Crimson', 'Azure', 'Silver', 'Sunlit', 'Tawny'],
      cols: ['#c28550', '#6b4423', '#f5e6cc', '#1e293b', '#e2e8f0', '#38bdf8'],
      isBiped: false,
      flapSpeed: 8.5,
      flapAmp: 0.58,
      hipY: 0.82,
    },
    // Biome 1 (Volcanic): Armored Magma Drake + Thermal Sky-Wyverns
    {
      groundBases: ['Magma Drake', 'Cinder Basilisk', 'Basalt Iguadon', 'Pyro Saurian'],
      flyerBases: ['Sky-Wyvern', 'Thermal Drake', 'Ash Roc', 'Ember Wyvern'],
      prefixes: ['Obsidian', 'Crimson', 'Molten', 'Ashen', 'Searing', 'Cinder', 'Sulfur'],
      cols: ['#472822', '#261412', '#f97316', '#fde047', '#7c2d12', '#fb923c'],
      isBiped: false,
      flapSpeed: 9.2,
      flapAmp: 0.65,
      hipY: 0.55,
    },
    // Biome 2 (Crystal/Ice): Frost Elk / Polar Stag + Aurora Sky-Mantas
    {
      groundBases: ['Frost Elk', 'Polar Stag', 'Glacier Caribou', 'Crystal Hart'],
      flyerBases: ['Sky-Manta', 'Aurora Ray', 'Glacier Glider', 'Prism Manta'],
      prefixes: ['Cobalt', 'Ivory', 'Silver', 'Glacial', 'Azure', 'Cerulean', 'Rime'],
      cols: ['#cbd5e1', '#475569', '#7dd3fc', '#38bdf8', '#93c5fd', '#bae6fd'],
      isBiped: false,
      flapSpeed: 4.2,
      flapAmp: 0.34,
      hipY: 0.88,
    },
    // Biome 3 (Nebula): Luminous Bipedal Raptor / Void-Deer + Floating Sky-Whales / Medusae
    {
      groundBases: ['Void-Deer', 'Nebula Raptor', 'Aether Strider', 'Lumen Runner'],
      flyerBases: ['Sky-Whale', 'Aether Leviathan', 'Star Medusa', 'Cloud Cetacean'],
      prefixes: ['Violet', 'Indigo', 'Luminous', 'Astral', 'Orchid', 'Radiant', 'Twilight'],
      cols: ['#7c3aed', '#3b0764', '#e879f9', '#38bdf8', '#6d28d9', '#c084fc'],
      isBiped: true,
      flapSpeed: 3.1,
      flapAmp: 0.28,
      hipY: 0.96,
    },
    // Biome 4 (Core Relic): Ancient Golem Stag / Relic Sentinel + Solar Phoenixes
    {
      groundBases: ['Golem Stag', 'Relic Sentinel', 'Monolith Hart', 'Aegis Construct'],
      flyerBases: ['Solar Phoenix', 'Aurelia Firebird', 'Helios Raptor', 'Crown Phoenix'],
      prefixes: ['Gilded', 'Solar', 'Ancient', 'Radiant', 'Aurelian', 'Celestial', 'Sanctum'],
      cols: ['#94a3b8', '#475569', '#facc15', '#38bdf8', '#f59e0b', '#fef08a'],
      isBiped: false,
      flapSpeed: 7.4,
      flapAmp: 0.56,
      hipY: 0.86,
    },
  ];

  const spec = baseSpecs[bp.biome % baseSpecs.length];
  const gPref = spec.prefixes[Math.floor(rr() * spec.prefixes.length)];
  const gBase = spec.groundBases[Math.floor(rr() * spec.groundBases.length)];
  const fPref = spec.prefixes[Math.floor(rr() * spec.prefixes.length)];
  const fBase = spec.flyerBases[Math.floor(rr() * spec.flyerBases.length)];

  return {
    groundName: `${gPref} ${gBase}`,
    flyerName: `${fPref} ${fBase}`,
    main: tintHex(spec.cols[0], hShift, sShift, lShift),
    dark: tintHex(spec.cols[1], hShift * 0.7, sShift * 0.5, lShift * 0.5),
    accent: tintHex(spec.cols[2], hShift * 1.1, sShift * 0.8, lShift * 0.6),
    glow: tintHex(spec.cols[3], hShift * 0.5, 0.05, 0.05),
    flyerMain: tintHex(spec.cols[4], hShift * 1.2, sShift * 0.8, lShift * 0.7),
    flyerWing: tintHex(spec.cols[5], hShift * 1.3, sShift * 0.9, lShift * 0.6),
    hornScale,
    bodyScale,
    isBiped: spec.isBiped,
    flapSpeed: spec.flapSpeed,
    flapAmp: spec.flapAmp,
    hipY: spec.hipY,
  };
}

/** Articulated Space Trooper upper body (tinted by faction color via instanceColor). */
function buildTrooperBodyGeo(): T.BufferGeometry {
  const A = '#ffffff';
  const B = '#cbd5e1';
  const D = '#64748b';
  const VISOR = '#7dd3fc';
  return joinGeos(
    // Armored torso & belt
    part(caps(0.32, 0.42), A, [0, 1.3, 0], [0, 0, 0], [1.12, 1, 0.85]),
    part(box(0.7, 0.16, 0.54), D, [0, 0.98, 0]),
    // Life-support backpack & antenna
    part(box(0.46, 0.52, 0.24), B, [0, 1.34, -0.34]),
    part(tube(0.025, 0.025, 0.9, 5), D, [-0.16, 1.88, -0.38], [-0.14, 0, 0]),
    // Helmet dome + glowing visor
    part(ball(0.27, 12), A, [0, 1.88, 0.02]),
    part(ball(0.22, 10), VISOR, [0, 1.88, 0.14], [0, 0, 0], [1.05, 0.62, 0.7]),
    // Shoulder pauldrons
    part(ball(0.17, 8), B, [0.38, 1.56, 0]),
    part(ball(0.17, 8), B, [-0.38, 1.56, 0]),
    // Arms holding forward plasma rifle
    part(caps(0.1, 0.44), A, [0.24, 1.32, 0.28], [1.15, 0, -0.35]),
    part(caps(0.1, 0.44), A, [-0.18, 1.3, 0.22], [1.1, 0, 0.3]),
    // Plasma rifle + muzzle
    part(box(0.11, 0.16, 0.85), D, [-0.04, 1.24, 0.56]),
    part(tube(0.045, 0.045, 0.55, 6), VISOR, [-0.04, 1.26, 1.06], [HP, 0, 0]),
  );
}

/** Articulated Trooper Leg (pivots at hip y=0). */
function buildTrooperLegGeo(): T.BufferGeometry {
  return joinGeos(
    part(caps(0.13, 0.3), '#e2e8f0', [0, -0.22, 0]),
    part(caps(0.11, 0.28), '#94a3b8', [0, -0.58, 0]),
    part(box(0.22, 0.18, 0.4), '#475569', [0, -0.84, 0.08]),
  );
}

/** Luminous Trooper visor, plasma barrel & backpack status accent for crisp day/night readability. */
function buildTrooperAccentsGeo(): T.BufferGeometry {
  return joinGeos(
    part(ball(0.228, 10), '#7dd3fc', [0, 1.88, 0.148], [0, 0, 0], [1.06, 0.64, 0.72]),
    part(tube(0.052, 0.052, 0.56, 6), '#7dd3fc', [-0.04, 1.26, 1.06], [HP, 0, 0]),
    part(box(0.22, 0.075, 0.05), '#fde047', [0, 1.48, -0.47]),
  );
}

/**
 * 5 Distinct Non-Insect Vertebrate/Alien Ground Fauna Bodies (varied per planet via `FaunaProfile`).
 * Biome 0: Grazing Antelope | Biome 1: Armored Magma Drake | Biome 2: Frost Elk
 * Biome 3: Luminous Bipedal Raptor | Biome 4: Ancient Golem Stag
 */
function buildWildlifeBodyGeo(biome: number, p: FaunaProfile): T.BufferGeometry {
  const hs = p.hornScale;
  if (biome === 0) {
    // Terran: Grazing Antelope / Horned Strider
    return joinGeos(
      // Slender mammal torso & chest
      part(caps(0.38, 0.95), p.main, [0, 1.02, 0.0], [HP, 0, 0], [0.92, 1.0, 1.05]),
      part(ball(0.38, 10), p.accent, [0, 0.96, 0.42], [0, 0, 0], [0.82, 0.85, 0.9]),
      // Slender angled neck
      part(caps(0.17, 0.62), p.main, [0, 1.48, 0.74], [0.42, 0, 0]),
      // Sculpted antelope head, snout & ears
      part(caps(0.16, 0.34), p.main, [0, 1.84, 1.04], [1.28, 0, 0]),
      part(ball(0.1, 8), p.accent, [0, 1.76, 1.28], [0, 0, 0], [0.85, 0.75, 1.1]),
      part(cone(0.07, 0.26, 5), p.dark, [0.16, 1.98, 0.9], [-0.35, 0, -0.45]),
      part(cone(0.07, 0.26, 5), p.dark, [-0.16, 1.98, 0.9], [-0.35, 0, 0.45]),
      // Eyes
      part(ball(0.045, 6), p.glow, [0.13, 1.89, 1.12]),
      part(ball(0.045, 6), p.glow, [-0.13, 1.89, 1.12]),
      // Sweeping curved antlers (scaled per planet)
      part(tube(0.03, 0.055, 0.58 * hs, 6), p.dark, [0.14, 2.15 + 0.14 * hs, 0.86], [-0.48, 0, -0.26]),
      part(tube(0.03, 0.055, 0.58 * hs, 6), p.dark, [-0.14, 2.15 + 0.14 * hs, 0.86], [-0.48, 0, 0.26]),
      part(cone(0.035, 0.42 * hs, 6), p.accent, [0.24, 2.38 + 0.22 * hs, 0.64], [-0.95, 0, -0.18]),
      part(cone(0.035, 0.42 * hs, 6), p.accent, [-0.24, 2.38 + 0.22 * hs, 0.64], [-0.95, 0, 0.18]),
      // Tufted tail
      part(caps(0.07, 0.34), p.accent, [0, 1.02, -0.78], [-0.65, 0, 0]),
    );
  }
  if (biome === 1) {
    // Volcanic: Armored Magma Drake (low reptilian dinosaur/drake body + dorsal spines + long tail)
    return joinGeos(
      // Low armored reptilian torso
      part(caps(0.46, 1.15), p.main, [0, 0.68, 0.0], [HP, 0, 0], [1.18, 1.0, 0.82]),
      part(box(0.55, 0.16, 1.35), p.dark, [0, 1.04, 0.02]),
      // Dorsal magma crest spines (scaled by hornScale)
      part(cone(0.11, 0.42 * hs, 5), p.accent, [0, 1.22 + 0.08 * hs, 0.45], [-0.2, 0, 0]),
      part(cone(0.12, 0.48 * hs, 5), p.accent, [0, 1.24 + 0.1 * hs, 0.05], [-0.22, 0, 0]),
      part(cone(0.1, 0.4 * hs, 5), p.accent, [0, 1.2 + 0.08 * hs, -0.35], [-0.25, 0, 0]),
      part(cone(0.08, 0.32 * hs, 5), p.glow, [0, 1.02, -0.82], [-0.35, 0, 0]),
      // Heavy neck & horned reptilian head
      part(caps(0.28, 0.45), p.main, [0, 0.86, 0.82], [1.15, 0, 0]),
      part(box(0.48, 0.34, 0.72), p.dark, [0, 0.92, 1.28]),
      part(cone(0.07, 0.38 * hs, 5), p.accent, [0.22, 1.14, 1.08], [-0.65, 0, -0.25]),
      part(cone(0.07, 0.38 * hs, 5), p.accent, [-0.22, 1.14, 1.08], [-0.65, 0, 0.25]),
      // Glowing amber eyes
      part(ball(0.07, 6), p.glow, [0.23, 0.99, 1.44]),
      part(ball(0.07, 6), p.glow, [-0.23, 0.99, 1.44]),
      // Long tapering tail
      part(cone(0.32, 1.65, 7), p.main, [0, 0.62, -1.45], [-HP + 0.08, 0, 0]),
    );
  }
  if (biome === 2) {
    // Crystal/Ice: Frost Elk / Polar Stag (broad furry/icy shoulders + tall branching crystal antlers)
    return joinGeos(
      // Broad humped winter torso
      part(caps(0.45, 1.0), p.main, [0, 1.12, -0.05], [HP, 0, 0], [1.05, 1.0, 1.08]),
      part(ball(0.52, 10), p.dark, [0, 1.24, 0.46], [0, 0, 0], [1.02, 1.06, 0.96]),
      // Sturdy frosted neck & stag head
      part(caps(0.24, 0.56), p.main, [0, 1.62, 0.82], [0.46, 0, 0]),
      part(caps(0.2, 0.42), p.dark, [0, 1.96, 1.16], [1.32, 0, 0]),
      part(ball(0.055, 6), p.glow, [0.16, 2.02, 1.22]),
      part(ball(0.055, 6), p.glow, [-0.16, 2.02, 1.22]),
      // Tall branching crystalline antlers
      part(tube(0.035, 0.06, 0.88 * hs, 6), p.accent, [0.22, 2.34 + 0.18 * hs, 0.95], [-0.35, 0, -0.45]),
      part(tube(0.035, 0.06, 0.88 * hs, 6), p.accent, [-0.22, 2.34 + 0.18 * hs, 0.95], [-0.35, 0, 0.45]),
      part(cone(0.04, 0.45 * hs, 5), p.glow, [0.44, 2.58 + 0.24 * hs, 0.86], [0.2, 0, -0.55]),
      part(cone(0.04, 0.45 * hs, 5), p.glow, [-0.44, 2.58 + 0.24 * hs, 0.86], [0.2, 0, 0.55]),
      part(cone(0.035, 0.36 * hs, 5), p.accent, [0.34, 2.32 + 0.16 * hs, 1.16], [0.55, 0, -0.35]),
      part(cone(0.035, 0.36 * hs, 5), p.accent, [-0.34, 2.32 + 0.16 * hs, 1.16], [0.55, 0, 0.35]),
      // Short winter tail
      part(ball(0.14, 8), p.accent, [0, 1.16, -0.78]),
    );
  }
  if (biome === 3) {
    // Nebula: Luminous Bipedal Raptor / Void-Deer (upright alien biped with glowing crest & tail)
    return joinGeos(
      // Sleek upright torso
      part(caps(0.32, 0.72), p.main, [0, 1.32, 0.06], [0.32, 0, 0], [0.9, 1.0, 1.05]),
      part(ball(0.24, 8), p.accent, [0, 1.46, 0.28], [0, 0, 0], [0.75, 0.95, 0.65]),
      // Tucked graceful forelimbs
      part(caps(0.06, 0.36), p.dark, [0.26, 1.24, 0.38], [0.9, 0, -0.2]),
      part(caps(0.06, 0.36), p.dark, [-0.26, 1.24, 0.38], [0.9, 0, 0.2]),
      // Sinuous neck & alien head with glowing sweeping crest
      part(caps(0.14, 0.52), p.main, [0, 1.84, 0.32], [0.22, 0, 0]),
      part(caps(0.15, 0.32), p.dark, [0, 2.12, 0.54], [1.35, 0, 0]),
      part(cone(0.09, 0.72 * hs, 5), p.glow, [0, 2.28 + 0.1 * hs, 0.22], [-1.05, 0, 0]),
      part(ball(0.055, 6), p.glow, [0.13, 2.16, 0.6]),
      part(ball(0.055, 6), p.glow, [-0.13, 2.16, 0.6]),
      // Counterbalancing tail with luminous plume
      part(cone(0.16, 1.35, 6), p.main, [0, 1.04, -0.78], [-HP + 0.26, 0, 0]),
      part(ball(0.15, 8), p.glow, [0, 0.88, -1.44], [0, 0, 0], [0.8, 0.65, 1.4]),
    );
  }
  // Biome 4 (Core Relic): Ancient Golem Stag / Relic Sentinel (stone-and-gold quadruped + floating halo crown)
  return joinGeos(
    // Sculpted stone-and-gold monolith torso
    part(box(0.82, 0.66, 1.38), p.main, [0, 1.18, 0.0]),
    part(box(0.94, 0.24, 0.58), p.accent, [0, 1.42, 0.38]),
    part(box(0.9, 0.2, 0.48), p.accent, [0, 1.38, -0.44]),
    // Glowing cyan relic core on chest
    part(new T.OctahedronGeometry(0.22, 0), p.glow, [0, 1.18, 0.74]),
    // Sculpted neck & crowned stag head
    part(box(0.36, 0.68, 0.38), p.dark, [0, 1.72, 0.62], [0.26, 0, 0]),
    part(box(0.38, 0.34, 0.56), p.main, [0, 2.08, 0.86]),
    part(ball(0.06, 6), p.glow, [0.18, 2.12, 1.06]),
    part(ball(0.06, 6), p.glow, [-0.18, 2.12, 1.06]),
    // Golden crown spikes + floating halo ring
    part(cone(0.055, 0.55 * hs, 5), p.accent, [0.16, 2.42 + 0.1 * hs, 0.78], [-0.25, 0, -0.3]),
    part(cone(0.055, 0.55 * hs, 5), p.accent, [-0.16, 2.42 + 0.1 * hs, 0.78], [-0.25, 0, 0.3]),
    part(torus(0.34 * hs, 0.045, 6, 18), p.accent, [0, 2.66 + 0.12 * hs, 0.74], [HP, 0, 0]),
    // Relic tail blade
    part(cone(0.11, 0.65, 4), p.accent, [0, 1.14, -0.96], [-HP - 0.35, 0, 0]),
  );
}

/**
 * Articulated Non-Insect Legs (pivoted around y = 0 at hip height `p.hipY`).
 * Quadrupeds (Biomes 0,1,2,4): diagonal leg pairs (setIdx 0 = FL+RR, setIdx 1 = FR+RL).
 * Biped (Biome 3): single striding leg per set (setIdx 0 = Left, setIdx 1 = Right).
 */
function buildWildlifeLegsGeo(biome: number, p: FaunaProfile, setIdx: 0 | 1): T.BufferGeometry {
  const s = setIdx === 0 ? 1 : -1;
  if (biome === 3) {
    // Nebula Biped: 1 articulated digitigrade leg per set (Left or Right)
    const x = s * 0.24;
    return joinGeos(
      part(caps(0.11, 0.42), p.main, [x, -0.24, 0.08], [0.28, 0, 0]),
      part(caps(0.075, 0.46), p.dark, [x, -0.64, -0.02], [-0.24, 0, 0]),
      part(box(0.15, 0.1, 0.3), p.accent, [x, -0.92, 0.08]),
    );
  }
  if (biome === 1) {
    // Volcanic Magma Drake: splayed muscular reptilian legs (diagonal pair)
    const coords: [number, number][] = [
      [s * 0.52, 0.48],
      [-s * 0.52, -0.52],
    ];
    const gs: T.BufferGeometry[] = [];
    for (const [x, z] of coords) {
      const side = Math.sign(x);
      gs.push(
        part(caps(0.14, 0.34), p.main, [x, -0.1, z], [0, 0, side * 0.65]),
        part(caps(0.11, 0.34), p.dark, [x + side * 0.16, -0.34, z], [0, 0, -side * 0.12]),
        part(box(0.24, 0.11, 0.28), p.accent, [x + side * 0.18, -0.52, z + 0.06]),
      );
    }
    return joinGeos(...gs);
  }
  if (biome === 4) {
    // Core Relic Golem Stag: sculpted stone-and-gold pillar legs (diagonal pair)
    const coords: [number, number][] = [
      [s * 0.34, 0.5],
      [-s * 0.34, -0.52],
    ];
    const gs: T.BufferGeometry[] = [];
    for (const [x, z] of coords) {
      gs.push(
        part(box(0.2, 0.44, 0.22), p.main, [x, -0.22, z]),
        part(box(0.16, 0.42, 0.18), p.dark, [x, -0.62, z]),
        part(box(0.22, 0.12, 0.24), p.accent, [x, -0.82, z + 0.02]),
      );
    }
    return joinGeos(...gs);
  }
  // Biome 0 (Antelope) & Biome 2 (Frost Elk): slender/sturdy mammal quadruped legs (diagonal pair)
  const rTop = biome === 2 ? 0.12 : 0.09;
  const rBot = biome === 2 ? 0.085 : 0.06;
  const xOff = biome === 2 ? 0.34 : 0.26;
  const legLen = biome === 2 ? 0.44 : 0.42;
  const coords: [number, number][] = [
    [s * xOff, 0.48],
    [-s * xOff, -0.48],
  ];
  const gs: T.BufferGeometry[] = [];
  for (const [x, z] of coords) {
    gs.push(
      part(caps(rTop, legLen * 0.85), p.main, [x, -legLen * 0.5, z]),
      part(caps(rBot, legLen * 0.85), p.dark, [x, -legLen * 1.35, z]),
      part(tube(rBot * 1.05, rBot * 1.25, 0.12, 6), p.dark, [x, -legLen * 1.85, z + 0.03]),
    );
  }
  return joinGeos(...gs);
}

/**
 * 5 Distinct Non-Insect Sky Fauna Bodies:
 * Biome 0: Sky-Eagle | Biome 1: Thermal Sky-Wyvern | Biome 2: Aurora Sky-Manta
 * Biome 3: Floating Sky-Whale | Biome 4: Solar Phoenix
 */
function buildFlyerBodyGeo(biome: number, p: FaunaProfile): T.BufferGeometry {
  if (biome === 0) {
    // Terran: Soaring Seabird / Sky-Eagle
    return joinGeos(
      part(caps(0.22, 0.62), p.flyerMain, [0, 0, 0.05], [HP, 0, 0], [0.95, 1.0, 0.85]),
      part(ball(0.18, 8), p.accent, [0, 0.05, 0.52]),
      part(cone(0.08, 0.28, 6), '#f59e0b', [0, 0.02, 0.76], [HP, 0, 0]),
      part(box(0.56, 0.04, 0.44), p.flyerMain, [0, 0.0, -0.62]),
    );
  }
  if (biome === 1) {
    // Volcanic: Thermal Sky-Wyvern
    return joinGeos(
      part(caps(0.24, 0.72), p.flyerMain, [0, 0, 0.05], [HP, 0, 0]),
      part(box(0.28, 0.22, 0.42), p.dark, [0, 0.08, 0.62]),
      part(cone(0.05, 0.26, 5), p.accent, [0.12, 0.22, 0.48], [-0.5, 0, -0.25]),
      part(cone(0.05, 0.26, 5), p.accent, [-0.12, 0.22, 0.48], [-0.5, 0, 0.25]),
      part(cone(0.14, 1.15, 6), p.flyerMain, [0, -0.02, -0.92], [-HP, 0, 0]),
      part(cone(0.18, 0.34, 4), p.glow, [0, -0.02, -1.52], [-HP, 0, 0]),
    );
  }
  if (biome === 2) {
    // Crystal/Ice: Aurora Sky-Manta (sculpted manta body + cephalic fins + long trailing ribbon tail)
    return joinGeos(
      part(ball(0.42, 10), p.flyerMain, [0, 0, 0.08], [0, 0, 0], [1.2, 0.32, 1.45]),
      part(cone(0.1, 0.42, 5), p.flyerWing, [0.24, -0.02, 0.68], [HP, 0, 0]),
      part(cone(0.1, 0.42, 5), p.flyerWing, [-0.24, -0.02, 0.68], [HP, 0, 0]),
      part(cone(0.09, 1.65, 5), p.glow, [0, -0.02, -1.2], [-HP, 0, 0]),
    );
  }
  if (biome === 3) {
    // Nebula: Floating Sky-Whale / Leviathan Medusa
    return joinGeos(
      part(ball(0.54, 12), p.flyerMain, [0, 0, 0.15], [0, 0, 0], [0.95, 0.82, 1.65]),
      part(ball(0.42, 10), p.glow, [0, -0.14, 0.22], [0, 0, 0], [0.82, 0.45, 1.35]),
      part(box(1.15, 0.07, 0.42), p.flyerWing, [0, 0.04, -1.05]),
      part(cone(0.06, 0.85, 5), p.glow, [0.22, -0.32, -0.45], [-1.3, 0, 0]),
      part(cone(0.06, 0.85, 5), p.glow, [-0.22, -0.32, -0.45], [-1.3, 0, 0]),
    );
  }
  // Biome 4 (Core Relic): Solar Phoenix (radiant golden avian body + crown + tri-plume tail)
  return joinGeos(
    part(caps(0.22, 0.68), p.flyerMain, [0, 0, 0.1], [HP, 0, 0]),
    part(ball(0.2, 8), p.flyerWing, [0, 0.08, 0.56]),
    part(cone(0.06, 0.26, 5), '#ffffff', [0, 0.06, 0.78], [HP, 0, 0]),
    part(cone(0.06, 0.34, 5), p.glow, [0, 0.28, 0.44], [-0.45, 0, 0]),
    part(cone(0.09, 1.45, 5), p.flyerWing, [0, 0.0, -1.02], [-HP, 0, 0]),
    part(cone(0.07, 1.2, 5), p.flyerMain, [0.22, -0.02, -0.94], [-HP, 0.18, 0]),
    part(cone(0.07, 1.2, 5), p.flyerMain, [-0.22, -0.02, -0.94], [-HP, -0.18, 0]),
  );
}

/** 5 Distinct Sky Fauna Wings / Fins (pivoted at x = 0). */
function buildFlyerWingGeo(biome: number, p: FaunaProfile, side: -1 | 1): T.BufferGeometry {
  if (biome === 0) {
    // Swept feathered eagle wings
    return joinGeos(
      part(box(0.95, 0.06, 0.52), p.flyerMain, [side * 0.52, 0.02, 0.04], [0, -side * 0.18, side * 0.06]),
      part(box(0.88, 0.045, 0.34), p.flyerWing, [side * 1.28, 0.06, -0.14], [0, -side * 0.34, side * 0.12]),
    );
  }
  if (biome === 1) {
    // Leathery bat-like wyvern wings with leading-edge bone spar
    return joinGeos(
      part(tube(0.04, 0.05, 1.45, 5), p.dark, [side * 0.72, 0.04, 0.24], [0, -side * 0.22, HP]),
      part(box(1.38, 0.04, 0.72), p.flyerWing, [side * 0.78, 0, -0.08], [0, -side * 0.28, 0]),
      part(cone(0.24, 0.85, 4), p.flyerMain, [side * 1.52, 0.02, -0.26], [0, 0, -side * HP]),
    );
  }
  if (biome === 2) {
    // Wide graceful gliding manta wing-fins
    return joinGeos(
      part(cone(0.68, 1.65, 4), p.flyerWing, [side * 0.88, 0, -0.02], [0, side * 0.12, -side * HP], [0.18, 1.0, 1.0]),
    );
  }
  if (biome === 3) {
    // Undulating sky-whale pectoral fins
    return joinGeos(
      part(ball(0.52, 8), p.flyerWing, [side * 0.78, -0.08, 0.12], [0, -side * 0.35, 0], [1.45, 0.12, 0.65]),
    );
  }
  // Biome 4: Radiant layered Solar Phoenix wings
  return joinGeos(
    part(box(1.05, 0.06, 0.58), p.flyerMain, [side * 0.58, 0.03, 0.04], [0, -side * 0.2, side * 0.08]),
    part(box(0.95, 0.045, 0.38), p.flyerWing, [side * 1.38, 0.08, -0.18], [0, -side * 0.36, side * 0.14]),
  );
}

// ============================================================================
// Detailed Multi-Part Procedural 3D Planetary Buildings
// ============================================================================

/** 1. Command Citadel (North Pole): Octagonal deck, ribbed geodesic dome, bridge tower, perimeter beacons. */
function buildCommandCitadelGeo(atmoHex: number, gemHex: number): T.BufferGeometry {
  const hull = '#1e293b';
  const steel = '#94a3b8';
  const bright = '#e2e8f0';
  const gs: T.BufferGeometry[] = [
    // Octagonal illuminated landing deck + trim collar
    part(tube(6.0, 6.9, 0.9, 8), hull, [0, 0.45, 0]),
    part(tube(5.3, 5.5, 0.22, 8), steel, [0, 0.96, 0]),
    // Geodesic glass dome
    part(new T.SphereGeometry(3.4, 16, 10, 0, Math.PI * 2, 0, HP), atmoHex, [0, 1.0, 0]),
    // 4 structural geodesic ribs arching over the dome
    part(torus(3.46, 0.14, 6, 20), bright, [0, 1.0, 0], [0, 0, 0]),
    part(torus(3.46, 0.14, 6, 20), bright, [0, 1.0, 0], [0, HP, 0]),
    part(torus(3.46, 0.12, 6, 20), steel, [0, 1.0, 0], [0, Math.PI / 4, 0]),
    part(torus(3.46, 0.12, 6, 20), steel, [0, 1.0, 0], [0, -Math.PI / 4, 0]),
    // Command bridge tower on side of deck
    part(box(1.9, 4.4, 1.9), steel, [3.5, 2.7, 0]),
    part(box(2.35, 1.15, 2.35), hull, [3.5, 5.05, 0]),
    part(box(2.45, 0.48, 2.45), gemHex, [3.5, 5.1, 0]),
    // Central comms spire
    part(tube(0.18, 0.36, 4.8, 6), bright, [0, 5.9, 0]),
    part(ball(0.36, 8), gemHex, [0, 8.4, 0]),
  ];
  // 8 glowing perimeter beacons around octagonal deck
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const rx = Math.cos(a) * 5.65;
    const rz = Math.sin(a) * 5.65;
    gs.push(
      part(tube(0.14, 0.2, 0.85, 6), steel, [rx, 1.25, rz]),
      part(ball(0.22, 6), gemHex, [rx, 1.76, rz]),
    );
  }
  return joinGeos(...gs);
}

/** Rotating Radar Dish mounted atop the Command Citadel bridge tower. */
function buildRadarDishGeo(gemHex: number): T.BufferGeometry {
  return joinGeos(
    part(tube(0.18, 0.24, 0.85, 6), '#94a3b8', [0, 0.42, 0]),
    part(new T.SphereGeometry(1.15, 12, 8, 0, Math.PI * 2, 0, 1.05), '#e2e8f0', [0, 1.15, 0.18], [1.1, 0, 0]),
    part(tube(0.05, 0.05, 0.85, 5), '#334155', [0, 1.25, 0.58], [1.1, 0, 0]),
    part(ball(0.14, 6), gemHex, [0, 1.38, 0.96]),
  );
}

/** 2. Resource Extractor Rig (base T1 + upgrade T2/T3 meshes). */
function buildExtractorBaseGeo(gemHex: number): T.BufferGeometry {
  const steel = '#64748b';
  const bright = '#cbd5e1';
  const dark = '#1e293b';
  return joinGeos(
    // Industrial hexagonal pad
    part(tube(4.2, 4.7, 0.7, 6), dark, [0, 0.35, 0]),
    // 4-leg drill derrick tower
    part(tube(0.16, 0.26, 6.2, 6), steel, [1.1, 3.3, 1.1], [-0.15, 0, 0.15]),
    part(tube(0.16, 0.26, 6.2, 6), steel, [-1.1, 3.3, 1.1], [-0.15, 0, -0.15]),
    part(tube(0.16, 0.26, 6.2, 6), steel, [1.1, 3.3, -1.1], [0.15, 0, 0.15]),
    part(tube(0.16, 0.26, 6.2, 6), steel, [-1.1, 3.3, -1.1], [0.15, 0, -0.15]),
    part(box(2.1, 0.32, 2.1), bright, [0, 4.2, 0]),
    part(box(1.5, 0.36, 1.5), bright, [0, 6.2, 0]),
    // Glowing plasma drill core shaft
    part(tube(0.42, 0.42, 5.6, 8), gemHex, [0, 3.2, 0]),
    // Twin alloy/crystal storage silos + conduit pipes
    part(tube(0.95, 0.95, 3.2, 10), bright, [2.75, 2.1, 0.45]),
    part(ball(0.95, 10), steel, [2.75, 3.7, 0.45], [0, 0, 0], [1, 0.6, 1]),
    part(tube(0.95, 0.95, 3.2, 10), bright, [-2.75, 2.1, -0.45]),
    part(ball(0.95, 10), steel, [-2.75, 3.7, -0.45], [0, 0, 0], [1, 0.6, 1]),
    part(tube(0.22, 0.22, 2.5, 6), steel, [1.45, 2.3, 0.25], [0, 0, HP]),
    part(tube(0.22, 0.22, 2.5, 6), steel, [-1.45, 2.3, -0.25], [0, 0, HP]),
  );
}

function buildExtractorUpgradeGeo(gemHex: number): T.BufferGeometry {
  return joinGeos(
    // Tier 2/3 plasma condenser rings & secondary booster silos
    part(torus(1.45, 0.18, 6, 18), gemHex, [0, 5.1, 0], [HP, 0, 0]),
    part(torus(1.15, 0.16, 6, 18), gemHex, [0, 6.9, 0], [HP, 0, 0]),
    part(tube(0.68, 0.68, 3.8, 8), '#e2e8f0', [0.4, 2.3, -2.8]),
    part(ball(0.68, 8), gemHex, [0.4, 4.2, -2.8]),
    part(tube(0.68, 0.68, 3.8, 8), '#e2e8f0', [-0.4, 2.3, 2.8]),
    part(ball(0.68, 8), gemHex, [-0.4, 4.2, 2.8]),
  );
}

/** 4. Aegis Shield Generator Bastion (hexagonal fortress + 3 angled energy-emitter pylons). */
function buildShieldBastionGeo(atmoHex: number): T.BufferGeometry {
  const armor = '#334155';
  const trim = '#cbd5e1';
  const gs: T.BufferGeometry[] = [
    part(tube(4.0, 4.8, 1.35, 6), armor, [0, 0.68, 0]),
    part(tube(2.8, 3.3, 0.9, 6), trim, [0, 1.65, 0]),
    part(ball(1.45, 10), atmoHex, [0, 2.35, 0]),
  ];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const rx = Math.cos(a) * 3.1;
    const rz = Math.sin(a) * 3.1;
    const rotY = -a;
    gs.push(
      part(box(0.95, 3.6, 0.95), armor, [rx, 2.5, rz], [0, rotY, -0.28]),
      part(ball(0.45, 8), atmoHex, [rx * 0.85, 4.35, rz * 0.85]),
    );
  }
  return joinGeos(...gs);
}

/** 5. Warp Gate Megastructure (reinforced plinth + twin towering monolithic ring-arches). */
function buildWarpGateArchGeo(): T.BufferGeometry {
  const stone = '#1e293b';
  const trim = '#94a3b8';
  const cyan = '#67e8f9';
  return joinGeos(
    // Reinforced tiered octagonal plinth
    part(tube(5.2, 6.0, 0.85, 8), stone, [0, 0.42, 0]),
    part(tube(4.1, 4.6, 0.55, 8), trim, [0, 1.1, 0]),
    // Twin towering monolithic ring-arches
    part(torus(4.2, 0.46, 8, 28), stone, [0, 5.2, 0.55]),
    part(torus(4.2, 0.46, 8, 28), stone, [0, 5.2, -0.55]),
    // Glowing inner cyan energy rail
    part(torus(3.75, 0.16, 6, 28), cyan, [0, 5.2, 0]),
    // Heavy flanking monolith buttresses
    part(box(1.3, 5.4, 2.4), trim, [4.35, 3.6, 0]),
    part(box(1.3, 5.4, 2.4), trim, [-4.35, 3.6, 0]),
    part(ball(0.45, 8), cyan, [4.35, 6.5, 0]),
    part(ball(0.45, 8), cyan, [-4.35, 6.5, 0]),
  );
}

/** 6a. Starport Landing Bay (illuminated landing pad + guidance lights + control tower). */
function buildStarportGeo(atmoHex: number): T.BufferGeometry {
  const pad = '#1e293b';
  const steel = '#cbd5e1';
  const amber = '#fbbf24';
  const gs: T.BufferGeometry[] = [
    // Wide chamfered landing pad
    part(box(6.4, 0.65, 6.4), pad, [0, 0.32, 0]),
    // Bright H landing mark
    part(box(0.35, 0.08, 2.8), amber, [-1.1, 0.68, 0]),
    part(box(0.35, 0.08, 2.8), amber, [1.1, 0.68, 0]),
    part(box(2.2, 0.08, 0.35), amber, [0, 0.68, 0]),
    // Control tower with glowing observation bay
    part(box(1.5, 3.8, 1.5), steel, [3.6, 2.0, -2.0]),
    part(box(2.2, 0.95, 2.1), pad, [3.6, 4.1, -2.0]),
    part(box(2.3, 0.45, 2.2), atmoHex, [3.6, 4.15, -2.0]),
    // Fuel tanks
    part(caps(0.55, 1.6), '#94a3b8', [-3.4, 1.0, -1.6], [0, 0, HP]),
    part(caps(0.55, 1.6), '#94a3b8', [-3.4, 1.0, -0.2], [0, 0, HP]),
  ];
  // 4 corner illuminated guidance lights
  for (const [cx, cz] of [
    [-2.8, -2.8],
    [2.8, -2.8],
    [-2.8, 2.8],
    [2.8, 2.8],
  ]) {
    gs.push(
      part(tube(0.1, 0.14, 0.9, 6), steel, [cx, 0.95, cz]),
      part(ball(0.2, 6), atmoHex, [cx, 1.48, cz]),
    );
  }
  return joinGeos(...gs);
}

/** 6b. Nightside Observatory (stepped foundation + astronomical dome + angled telescope barrel). */
function buildObservatoryGeo(atmoHex: number, gemHex: number): T.BufferGeometry {
  return joinGeos(
    part(tube(3.6, 4.2, 0.9, 12), '#1e293b', [0, 0.45, 0]),
    part(tube(3.1, 3.2, 1.8, 14), '#cbd5e1', [0, 1.75, 0]),
    // Warm glowing lab windows around base
    part(tube(3.18, 3.18, 0.42, 14), '#fbbf24', [0, 1.65, 0]),
    // Domed astronomical roof
    part(new T.SphereGeometry(3.05, 16, 10, 0, Math.PI * 2, 0, HP), '#e2e8f0', [0, 2.6, 0]),
    // Dark slit collar + angled telescope barrel pointing to the stars
    part(box(0.85, 2.2, 3.1), '#334155', [0, 4.0, 0.45]),
    part(tube(0.48, 0.62, 4.4, 10), '#475569', [0, 4.85, 1.65], [0.78, 0, 0]),
    part(tube(0.56, 0.56, 0.25, 10), atmoHex, [0, 6.25, 3.1], [0.78, 0, 0]),
    // Auxiliary beacon
    part(tube(0.1, 0.14, 2.2, 6), '#94a3b8', [-2.8, 2.0, -1.8]),
    part(ball(0.22, 6), gemHex, [-2.8, 3.2, -1.8]),
  );
}

interface SurfacePoi {
  label: string;
  dir: T.Vector3;
  height: number;
}

interface SurfaceBeam {
  a: T.Vector3;
  b: T.Vector3;
  t: number;
  max: number;
  c: T.Color;
}

interface SurfaceSpark {
  p: T.Vector3;
  v: T.Vector3;
  life: number;
  max: number;
  size: number;
  c: T.Color;
}

interface CritterState {
  dir: T.Vector3;
  axis: T.Vector3;
  speed: number;
  phase: number;
  scale: number;
}

const m4 = new T.Matrix4();
const m4b = new T.Matrix4();
const q4 = new T.Quaternion();
const q4b = new T.Quaternion();
const v1 = new T.Vector3();
const v2 = new T.Vector3();
const v3 = new T.Vector3();
const v4 = new T.Vector3();
const v5 = new T.Vector3();
const v6 = new T.Vector3();
const v7 = new T.Vector3();
const v8 = new T.Vector3();
const upY = new T.Vector3(0, 1, 0);
const fwdZ = new T.Vector3(0, 0, 1);
const col = new T.Color();
const cTmpA = new T.Color();
const cTmpB = new T.Color();

/**
 * Dedicated Three.js Scene rendered EXCLUSIVELY when inspecting a planet.
 * Features:
 * - True spherical Day / Twilight / Night sky (opposite side of Sun reveals stars, Milky Way nebula & moons!)
 * - PlasticJungle-inspired articulated Space Troopers with animated walking legs
 * - Biome-matched roaming Alien Wildlife & flapping Sky Flyers
 */
export class PlanetSurfaceScene {
  scene = new T.Scene();
  cam = new T.PerspectiveCamera(56, 1, 0.3, 1400);

  planetId = -1;
  walkNormal = new T.Vector3(0.34, 0.76, 0.55).normalize();
  moveFwd = new T.Vector3(0, 0, -1);
  lookYaw = 0;
  lookPitch = -0.22;
  aerialAlt = 1.18; // [1.10 .. 1.85] * SURFACE_R — near-surface hover above terrain & props

  private baseSunDir = new T.Vector3(0.55, 0.45, -0.7).normalize();
  private sunDir = new T.Vector3(0.55, 0.45, -0.7).normalize();
  private rotSpeed = 0.08;
  private rotAngle = 0;
  private dayFactor = 1;
  private walkVelF = 0;
  private walkVelR = 0;
  private time = 0;
  private battleTimer = 0;
  private shake = 0;

  private worldGroup = new T.Group();
  private celestialGroup = new T.Group();
  private bhDiskMats: T.ShaderMaterial[] = [];
  private glowTex: T.CanvasTexture;
  private dustTex: T.CanvasTexture;
  private disposableGeos: T.BufferGeometry[] = [];
  private disposableMats: T.Material[] = [];

  private skyMat!: T.ShaderMaterial;
  private sunLight!: T.DirectionalLight;
  private hemiLight!: T.HemisphereLight;
  private nightFill!: T.DirectionalLight;
  private camRimLight!: T.DirectionalLight;
  private clouds!: T.InstancedMesh;
  private cloudDirs: { d: T.Vector3; axis: T.Vector3; s: number }[] = [];

  // Procedural sky-matched PMREM environment state
  private envRT: T.WebGLRenderTarget | null = null;
  private envDirty = false;
  private envBaking = false;
  private pendingEnvPal: { skyTop: number; skyHorizon: number; ground: number } | null = null;
  private pendingSysColor = 0xfff1bf;

  // Dynamic biome/sun lighting colors (reused per frame, zero GC)
  private baseSunColor = new T.Color(0xfff3d4);
  private readonly sunsetTintColor = new T.Color(0xff8e47);
  private biomeSkyHor = new T.Color(0x9ce2f8);
  private biomeGround = new T.Color(0x4f9448);
  private readonly nightHemiSky = new T.Color(0x5c86d8);
  private readonly nightHemiGround = new T.Color(0x141b30);

  // Articulated Troops (body + left leg + right leg + luminous visor/rifle accents)
  private troopBodies!: T.InstancedMesh;
  private troopLegsL!: T.InstancedMesh;
  private troopLegsR!: T.InstancedMesh;
  private troopVisors: T.InstancedMesh | null = null;
  private troopMat: T.MeshStandardMaterial | null = null;

  // Per-planet Non-Insect Ground Wildlife (body + articulated leg sets A/B)
  private wildBodies!: T.InstancedMesh;
  private wildLegsA!: T.InstancedMesh;
  private wildLegsB!: T.InstancedMesh;
  private wildMat: T.MeshStandardMaterial | null = null;
  private wildBaseEmissive = 0.14;
  private critters: CritterState[] = [];
  private faunaProfile: FaunaProfile | null = null;

  // Per-planet Sky Fauna (body + animated left/right wings or fins)
  private flyerBodies!: T.InstancedMesh;
  private flyerWingsL!: T.InstancedMesh;
  private flyerWingsR!: T.InstancedMesh;
  private flyerMat: T.MeshStandardMaterial | null = null;
  private flyerBaseEmissive = 0.24;
  private flyers: CritterState[] = [];

  // Animated Ocean / Lava Sea & Citadel Guidance Beacon
  private seaMat: T.MeshStandardMaterial | null = null;
  private seaIsLava = false;
  private seaShaderUniforms: { uTime: { value: number } } | null = null;
  private citadelBeaconMat: T.ShaderMaterial | null = null;
  private citadelBeaconGlow: T.Sprite | null = null;

  private orbitShuttles!: T.InstancedMesh;
  private citadelRadar: T.Group | null = null;
  private extractorGroup: T.Group | null = null;
  private extractorUpgradeMesh: T.Mesh | null = null;
  private extractorMat: T.MeshStandardMaterial | null = null;
  private shieldBastionGroup: T.Group | null = null;
  private shieldBeamMat: T.MeshBasicMaterial | null = null;
  private shieldDome!: T.Mesh;
  private warpGateGroup: T.Group | null = null;
  private warpVortexMat: T.ShaderMaterial | null = null;
  private warpBeam!: T.Mesh;
  private shipyardRing!: T.Group;
  private extractorDir = new T.Vector3(0.66, 0.64, 0.39).normalize();
  private shieldDir = new T.Vector3(-0.64, 0.62, 0.45).normalize();
  private warpDir = new T.Vector3(0.08, 0.84, -0.54).normalize();
  private pois: SurfacePoi[] = [];

  private beams!: T.InstancedMesh;
  private sparks!: T.InstancedMesh;
  private beamList: SurfaceBeam[] = [];
  private sparkList: SurfaceSpark[] = [];

  constructor() {
    this.moveFwd.addScaledVector(this.walkNormal, -this.moveFwd.dot(this.walkNormal)).normalize();
    this.scene.background = new T.Color(0x010207);
    this.glowTex = this.makeRadialTex('rgba(255,255,255,1)', 'rgba(255,220,165,0.68)', 'rgba(90,175,255,0.18)');
    this.dustTex = this.makeRadialTex('rgba(255,255,255,0.5)', 'rgba(180,210,255,0.16)', 'rgba(0,0,0,0)');

    // Lazily enable PCFSoftShadowMap (once) and bake the sky-matched PMREM environment per planet
    this.scene.onBeforeRender = (renderer) => {
      if (!renderer.shadowMap.enabled) {
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = T.PCFSoftShadowMap;
      }
      if (this.envDirty && !this.envBaking && this.pendingEnvPal) {
        this.envDirty = false;
        this.updateEnvironment(renderer, this.pendingEnvPal, this.pendingSysColor);
      }
    };

    // Real Atmospheric Scattering Dome: opaque/lush on Day Side -> golden-amber & rose-violet Terminator
    // -> deep cosmic midnight on Night Side so the Spiral Galaxy, Black Holes, 16 Suns & Sibling Planets pop!
    this.skyMat = new T.ShaderMaterial({
      side: T.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new T.Color(0x164e8f) },
        uHor: { value: new T.Color(0x9ce2f8) },
        uSunDir: { value: this.sunDir.clone() },
        uSunCol: { value: new T.Color(0xfff1bf) },
        uLocalUp: { value: new T.Vector3(0, 1, 0) },
        uDay: { value: 1.0 },
        uSunElev: { value: 0.5 },
        uTime: { value: 0 },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uTop, uHor, uSunDir, uSunCol, uLocalUp;
        uniform float uDay, uSunElev, uTime;

        void main() {
          vec3 d = normalize(vDir);
          vec3 up = normalize(uLocalUp);
          vec3 sDir = normalize(uSunDir);
          float elev = dot(d, up);
          float h = smoothstep(-0.18, 0.58, elev);
          float sd = max(0.0, dot(d, sDir));

          // Day atmospheric Rayleigh gradient + Mie forward-scattering solar aureole
          vec3 daySky = mix(uHor, uTop, h);
          daySky += uSunCol * (pow(sd, 14.0) * 0.28 + pow(sd, 3.5) * 0.09) * uDay;

          // Rich Terminator scattering peak right near sunElev ~= 0:
          // golden-amber horizon blaze toward the Sun transitioning into rose-violet Belt of Venus higher up
          float termBand = exp(-pow((uSunElev - 0.01) / 0.21, 2.0));
          float horMask = exp(-max(0.0, elev + 0.06) * 3.8) * smoothstep(-0.32, -0.02, elev);
          float domeMask = smoothstep(0.68, -0.05, elev) * smoothstep(-0.34, -0.04, elev);
          float sunSide = 0.35 + 0.65 * pow(sd, 1.8);
          vec3 goldenAmber = mix(vec3(1.0, 0.44, 0.14), vec3(1.0, 0.72, 0.32), pow(sd, 3.0));
          vec3 roseViolet = mix(vec3(0.78, 0.24, 0.48), vec3(0.26, 0.14, 0.42), smoothstep(0.06, 0.46, elev));
          vec3 twilightCol = (goldenAmber * horMask * sunSide * 1.15 + roseViolet * domeMask * 0.58) * termBand;

          // Deep cosmic midnight on Night Side (crisp dark void, never washed-out dusk-blue)
          float nightRibbon = exp(-abs(elev + 0.02) * 11.0);
          vec3 nightAirglow = vec3(0.004, 0.008, 0.022) + (uHor * 0.055 + vec3(0.012, 0.022, 0.052)) * nightRibbon;

          vec3 colOut = mix(nightAirglow, daySky, smoothstep(0.06, 0.90, uDay)) + twilightCol;

          // Alpha: lush opaque sky during day, luminous twilight glow at terminator,
          // dropping cleanly to crystal-clear transparent midnight void at night!
          float dayAlpha = mix(0.95, 0.78, h);
          float nightAlpha = mix(0.085, 0.0, smoothstep(-0.04, 0.26, elev));
          float alpha = mix(nightAlpha, dayAlpha, smoothstep(0.04, 0.86, uDay));
          alpha = clamp(alpha + termBand * (horMask * 0.52 + domeMask * 0.22), 0.0, 0.97);

          gl_FragColor = vec4(colOut, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const sky = new T.Mesh(new T.SphereGeometry(700, 36, 24), this.skyMat);
    sky.name = 'surface-sky';
    sky.renderOrder = -10;
    this.scene.add(this.celestialGroup, sky);

    this.hemiLight = new T.HemisphereLight(0xd4ebff, 0x3b3348, 1.08);
    this.sunLight = new T.DirectionalLight(0xfff3d4, 2.45);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(85);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.left = -36;
    this.sunLight.shadow.camera.right = 36;
    this.sunLight.shadow.camera.top = 36;
    this.sunLight.shadow.camera.bottom = -36;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 175;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.06;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    // Cool cosmic moon/starlight rim-fill on the night side (oriented dynamically above local horizon)
    this.nightFill = new T.DirectionalLight(0x6e98eb, 0.45);
    this.nightFill.position.copy(this.sunDir).multiplyScalar(-120);
    // Subtle camera-side cool fill scaled gently on night side so forms never flatten to black silhouettes
    this.camRimLight = new T.DirectionalLight(0x88b8ff, 0.14);
    this.scene.add(
      this.hemiLight,
      this.sunLight,
      this.sunLight.target,
      this.nightFill,
      this.nightFill.target,
      this.camRimLight,
      this.camRimLight.target,
      this.worldGroup,
    );

    // Battle VFX pools (dedicated to Surface Scene)
    this.beams = new T.InstancedMesh(
      new T.CylinderGeometry(0.28, 0.28, 1, 5).translate(0, 0.5, 0),
      new T.MeshBasicMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false, toneMapped: false }),
      96,
    );
    this.beams.frustumCulled = false;
    this.beams.count = 0;
    this.beams.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.beams);

    this.sparks = new T.InstancedMesh(
      new T.OctahedronGeometry(0.75, 0),
      new T.MeshBasicMaterial({ toneMapped: false }),
      420,
    );
    this.sparks.frustumCulled = false;
    this.sparks.count = 0;
    this.sparks.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.sparks);
  }

  getDayPhase(): '☀ Day Side' | '◐ Twilight' | '✦ Night Side' {
    if (this.dayFactor > 0.62) return '☀ Day Side';
    if (this.dayFactor > 0.22) return '◐ Twilight';
    return '✦ Night Side';
  }

  resize(aspect: number): void {
    this.cam.aspect = aspect;
    this.cam.updateProjectionMatrix();
  }

  private makeRadialTex(c0: string, c1: string, c2: string): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, c0);
    g.addColorStop(0.32, c1);
    g.addColorStop(0.68, c2);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  }

  /**
   * Bake a lightweight sky-matched procedural PMREM environment map for metallic buildings,
   * orbital structures, and trooper armor so they reflect real biome sky, ground bounce & sun highlights.
   */
  updateEnvironment(
    renderer: T.WebGLRenderer,
    pal: { skyTop: number; skyHorizon: number; ground: number },
    sysColor: number,
  ): void {
    this.envBaking = true;
    const prevRT = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.enabled;
    const prevTone = renderer.toneMapping;
    const prevExposure = renderer.toneMappingExposure;

    const envScene = new T.Scene();
    const envGeo = new T.SphereGeometry(12, 24, 16);
    const envMat = new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new T.Color(pal.skyTop) },
        uHor: { value: new T.Color(pal.skyHorizon) },
        uGround: { value: new T.Color(pal.ground) },
        uSunCol: { value: new T.Color(sysColor) },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uTop, uHor, uGround, uSunCol;
        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          vec3 skyHem = mix(uHor * 1.05, uTop * 1.18, smoothstep(0.0, 0.72, max(0.0, y)));
          vec3 gndHem = mix(uHor * 0.58, uGround * 0.56 + vec3(0.04, 0.05, 0.08), smoothstep(0.0, 0.65, max(0.0, -y)));
          vec3 c = y >= 0.0 ? skyHem : gndHem;
          // Soft luminous horizon scattering belt
          c += uHor * exp(-abs(y) * 8.5) * 0.12;
          // Calmed solar specular disc + subtle atmospheric corona (no harsh metallic glare)
          vec3 sunP = normalize(vec3(0.55, 0.56, 0.62));
          float sd = max(0.0, dot(d, sunP));
          c += uSunCol * (smoothstep(0.972, 0.996, sd) * 1.35 + pow(sd, 14.0) * 0.40 + pow(sd, 3.0) * 0.12);
          // Cool opposite-hemisphere cosmic rim fill for subtle satin contrast
          vec3 rimP = normalize(vec3(-0.62, 0.34, -0.71));
          float rd = max(0.0, dot(d, rimP));
          c += vec3(0.38, 0.58, 0.96) * (pow(rd, 8.0) * 0.22 + pow(rd, 2.0) * 0.08);
          gl_FragColor = vec4(c, 1.0);
        }
      `,
    });
    envScene.add(new T.Mesh(envGeo, envMat));

    let pmrem: T.PMREMGenerator | null = null;
    try {
      renderer.shadowMap.enabled = false;
      renderer.toneMapping = T.NoToneMapping;
      pmrem = new T.PMREMGenerator(renderer);
      const nextRT = pmrem.fromScene(envScene, 0.04, 0.1, 50, { size: 128 });
      if (this.envRT) this.envRT.dispose();
      this.envRT = nextRT;
      this.scene.environment = nextRT.texture;
    } finally {
      if (pmrem) pmrem.dispose();
      envGeo.dispose();
      envMat.dispose();
      renderer.toneMapping = prevTone;
      renderer.toneMappingExposure = prevExposure;
      renderer.shadowMap.enabled = prevShadow;
      renderer.setRenderTarget(prevRT);
      this.envBaking = false;
    }
  }

  private clearWorld(): void {
    this.worldGroup.clear();
    this.celestialGroup.clear();
    this.bhDiskMats = [];
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    this.disposableGeos = [];
    this.disposableMats = [];
    this.pois = [];
    this.critters = [];
    this.flyers = [];
    this.beamList = [];
    this.sparkList = [];
    this.faunaProfile = null;
    this.citadelRadar = null;
    this.citadelBeaconMat = null;
    this.citadelBeaconGlow = null;
    this.extractorGroup = null;
    this.extractorUpgradeMesh = null;
    this.extractorMat = null;
    this.shieldBastionGroup = null;
    this.shieldBeamMat = null;
    this.warpGateGroup = null;
    this.warpVortexMat = null;
    this.troopVisors = null;
    this.troopMat = null;
    this.wildMat = null;
    this.flyerMat = null;
    this.seaMat = null;
    this.seaShaderUniforms = null;
    this.seaIsLava = false;
  }

  private keepGeo<G extends T.BufferGeometry>(g: G): G {
    this.disposableGeos.push(g);
    return g;
  }

  private keepMat<M extends T.Material>(m: M): M {
    this.disposableMats.push(m);
    return m;
  }

  /**
   * Build the REAL Stellar Conquest Galaxy in the planet's sky:
   * - True 4-arm spiral galaxy starfield & nebula clouds viewed from this planet's live position
   * - True Supermassive Core Black Hole + 3 Rogue Black Holes with swirling accretion disks
   * - True Parent Sun (blazing through day atmosphere) + 15 distant Star Systems in spectral colors
   * - True Sibling Planets rendered as sunlit crescent/gibbous worlds
   */
  private buildRealGalaxySky(
    bp: PlanetBlueprint,
    sys: StarSystemBlueprint,
    sim: Sim,
    galaxyTime: number,
    myPos: T.Vector3,
    galToSkyQuat: T.Quaternion,
  ): void {
    const r = rng(sim.seed + 2026);
    const tmp = new T.Color();
    const rel = new T.Vector3();
    const sysPos = new T.Vector3();
    const otherPos = new T.Vector3();

    // 0. Precompute the 4 Black Holes' sky directions & angular Einstein radii for real gravitational starlight lensing!
    const bhSkyDirs: T.Vector3[] = [];
    const bhSkyRads: number[] = [];
    const bhSkyInfos: { bh: (typeof sim.blackHoles)[number]; dir: T.Vector3; angR: number }[] = [];
    const bhPosTmp = { x: 0, y: 0, z: 0 };
    for (const bh of sim.blackHoles) {
      getBlackHoleOrbitPos(bh, galaxyTime, bhPosTmp);
      rel.set(bhPosTmp.x - myPos.x, bhPosTmp.y - myPos.y, bhPosTmp.z - myPos.z);
      const dist = rel.length();
      if (dist < 1e-3) continue;
      rel.divideScalar(dist).applyQuaternion(galToSkyQuat);
      const dir = rel.clone();
      const angR = T.MathUtils.clamp(
        ((bh.horizonRadius * 760) / Math.max(dist, 65)) * (bh.isSupermassive ? 0.55 : 0.42),
        bh.isSupermassive ? 13 : 6,
        bh.isSupermassive ? 38 : 20,
      );
      bhSkyInfos.push({ bh, dir, angR });
      if (bhSkyDirs.length < 4) {
        bhSkyDirs.push(dir);
        // Angular Einstein radius in radians (amplified slightly so background star arcs read clearly!)
        bhSkyRads.push((angR / 760) * 2.35);
      }
    }
    while (bhSkyDirs.length < 4) {
      bhSkyDirs.push(new T.Vector3(0, 1, 0));
      bhSkyRads.push(0);
    }

    // 1. Real Barred-Spiral Galaxy Starfield (2,600 stars with real GPU Gravitational Lensing around all 4 Black Holes!)
    const starCount = 2600;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    const coreCol = new T.Color(0xffe8b8);
    const midCol = new T.Color(0x70c4ff);
    const outerCol = new T.Color(0xa78bfa);
    const roseCol = new T.Color(0xff6b9d);

    for (let i = 0; i < starCount; i++) {
      const isBulge = i < 560;
      let gx = 0;
      let gy = 0;
      let gz = 0;
      if (isBulge) {
        const rad = 18 + Math.pow(r(), 1.6) * 105;
        const ang = r() * Math.PI * 2;
        gx = Math.cos(ang) * rad * 1.1;
        gz = Math.sin(ang) * rad * 0.95;
        gy = (r() - 0.5) * 32 * (1 - rad / 135);
        tmp.copy(coreCol).lerp(new T.Color(0xffa94d), rad / 130);
      } else {
        const arm = i % 4;
        const t = Math.pow(r(), 0.78);
        const dist = 62 + t * (GALAXY_RADIUS + 110);
        const twist = t * 2.35;
        const spread = (r() + r() - 1) * (0.14 + t * 0.4);
        const angle = (arm / 4) * Math.PI * 2 + twist + spread;
        gx = Math.cos(angle) * dist;
        gz = Math.sin(angle) * dist;
        gy = (r() - 0.5) * (24 * (1 - t * 0.55) + 10);
        if (r() < 0.085 && t > 0.12 && t < 0.85) tmp.copy(roseCol);
        else tmp.copy(coreCol).lerp(midCol, Math.min(1, t * 1.15)).lerp(outerCol, Math.max(0, t - 0.45));
      }
      rel.set(gx - myPos.x, gy - myPos.y, gz - myPos.z);
      const d = rel.length();
      if (d > 1e-3) rel.divideScalar(d);
      else rel.set(0, 1, 0);
      rel.applyQuaternion(galToSkyQuat);

      const skyR = 820;
      starPos[i * 3] = rel.x * skyR;
      starPos[i * 3 + 1] = rel.y * skyR;
      starPos[i * 3 + 2] = rel.z * skyR;

      const bright = T.MathUtils.clamp(1.25 / (0.65 + d / 440), 0.45, 1.35);
      starCol[i * 3] = Math.min(1, tmp.r * bright);
      starCol[i * 3 + 1] = Math.min(1, tmp.g * bright);
      starCol[i * 3 + 2] = Math.min(1, tmp.b * bright);
    }

    const starGeo = this.keepGeo(new T.BufferGeometry());
    starGeo.setAttribute('position', new T.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new T.BufferAttribute(starCol, 3));
    const starMat = this.keepMat(
      new T.ShaderMaterial({
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
        fog: false,
        uniforms: {
          uTex: { value: this.glowTex },
          uBhDirs: { value: bhSkyDirs },
          uBhRad: { value: bhSkyRads },
          uTime: { value: 0 },
          uPixelRatio: { value: Math.min(typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1, 1.75) },
        },
        vertexShader: `
          attribute vec3 color;
          varying vec3 vColor;
          varying float vMag;
          uniform vec3 uBhDirs[4];
          uniform float uBhRad[4];
          uniform float uPixelRatio;

          void main() {
            float skyR = length(position);
            vec3 dir = position / max(skyR, 0.001);
            float mag = 0.0;

            // Real Einstein-ring gravitational lensing deflection around all 4 Black Holes
            for (int i = 0; i < 4; i++) {
              float re = uBhRad[i];
              if (re <= 0.0001) continue;
              vec3 bhDir = uBhDirs[i];
              float cosA = clamp(dot(dir, bhDir), -1.0, 1.0);
              float theta = acos(cosA);
              if (theta < re * 5.2) {
                float safeTheta = max(theta, re * 0.24);
                float deflect = min((re * re) / safeTheta, re * 1.55);
                vec3 tang = dir - bhDir * cosA;
                float tLen = length(tang);
                if (tLen < 0.0001) {
                  tang = normalize(cross(bhDir, abs(bhDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
                } else {
                  tang /= tLen;
                }
                dir = normalize(dir + tang * deflect);
                mag += exp(-pow((theta - re * 0.95) / (re * 0.85), 2.0)) * 1.35;
              }
            }

            vColor = mix(color, vec3(1.0, 0.93, 0.78), clamp(mag * 0.35, 0.0, 0.65));
            vMag = mag;
            vec4 mv = modelViewMatrix * vec4(dir * skyR, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = clamp(6.0 * uPixelRatio * (1.0 + mag * 0.48), 2.2, 20.0);
          }
        `,
        fragmentShader: `
          varying vec3 vColor;
          varying float vMag;
          uniform sampler2D uTex;
          uniform float uTime;

          void main() {
            vec4 tex = texture2D(uTex, gl_PointCoord);
            float alpha = tex.a * 0.96;
            if (alpha < 0.01) discard;
            float shimmer = 1.0 + vMag * (0.55 + 0.12 * sin(uTime * 2.4));
            gl_FragColor = vec4(vColor * tex.rgb * shimmer, alpha);
          }
        `,
      }),
    );
    this.bhDiskMats.push(starMat);
    const starPoints = new T.Points(starGeo, starMat);
    starPoints.renderOrder = -20;
    this.celestialGroup.add(starPoints);

    // 2. Real Spiral Arm & Galactic Bulge Nebula Glow Clouds (true directions from this planet)
    const nebPalette = [0x38bdf8, 0x8b5cf6, 0xec4899, 0xfbbf24];
    for (let arm = 0; arm < 4; arm++) {
      for (let s = 0; s < 11; s++) {
        const t = s / 10;
        const dist = 80 + t * (GALAXY_RADIUS - 35);
        const angle = (arm / 4) * Math.PI * 2 + t * 2.2 + (r() - 0.5) * 0.16;
        rel.set(Math.cos(angle) * dist - myPos.x, (r() - 0.5) * 14 - myPos.y, Math.sin(angle) * dist - myPos.z);
        const d = rel.length();
        if (d < 15) continue;
        rel.divideScalar(d).applyQuaternion(galToSkyQuat);
        const spMat = this.keepMat(
          new T.SpriteMaterial({
            map: this.dustTex,
            color: nebPalette[(arm + (s % 2)) % nebPalette.length],
            transparent: true,
            opacity: 0.11 + (1 - t) * 0.08,
            blending: T.AdditiveBlending,
            depthWrite: false,
            fog: false,
          }),
        );
        const sp = new T.Sprite(spMat);
        sp.position.copy(rel).multiplyScalar(810);
        sp.scale.setScalar(T.MathUtils.clamp((115 * 810) / Math.max(d, 95), 55, 220));
        sp.renderOrder = -19;
        this.celestialGroup.add(sp);
      }
    }
    // Warm golden galactic core bulge haze around (0, 0, 0)
    rel.set(-myPos.x, -myPos.y, -myPos.z);
    const coreDist = rel.length();
    if (coreDist > 10) {
      rel.divideScalar(coreDist).applyQuaternion(galToSkyQuat);
      const bulgeMat = this.keepMat(
        new T.SpriteMaterial({
          map: this.dustTex,
          color: 0xffc978,
          transparent: true,
          opacity: 0.28,
          blending: T.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
      );
      const bulgeSp = new T.Sprite(bulgeMat);
      bulgeSp.position.copy(rel).multiplyScalar(805);
      bulgeSp.scale.setScalar(T.MathUtils.clamp((160 * 805) / Math.max(coreDist, 95), 110, 320));
      bulgeSp.renderOrder = -19;
      this.celestialGroup.add(bulgeSp);
    }

    // 3. Real 16 Star Systems: Blazing Parent Sun + 15 Distant Spectral Suns
    for (const s of sim.systems) {
      getSystemOrbitPos(s, galaxyTime, sysPos, sim.blackHoles);
      rel.copy(sysPos).sub(myPos);
      const dist = rel.length();
      if (dist < 1e-3) continue;
      rel.divideScalar(dist).applyQuaternion(galToSkyQuat);

      if (s.id === sys.id) {
        // Parent Sun (renderOrder = -8 so it shines brilliantly even through daytime blue sky!)
        const sunR = T.MathUtils.clamp(((s.sunRadius * 690) / Math.max(dist, 20)) * 0.24, 22, 44);
        const sunGrp = new T.Group();
        sunGrp.position.copy(rel).multiplyScalar(690);

        const disc = new T.Mesh(
          this.keepGeo(new T.SphereGeometry(sunR, 24, 16)),
          this.keepMat(
            new T.MeshBasicMaterial({
              color: s.color,
              transparent: true,
              opacity: 1,
              depthWrite: false,
              toneMapped: false,
              fog: false,
            }),
          ),
        );
        disc.renderOrder = -8;
        sunGrp.add(disc);

        const innerCorona = new T.Sprite(
          this.keepMat(
            new T.SpriteMaterial({
              map: this.glowTex,
              color: s.color,
              transparent: true,
              opacity: 0.92,
              blending: T.AdditiveBlending,
              depthWrite: false,
              fog: false,
            }),
          ),
        );
        innerCorona.scale.setScalar(sunR * 4.4);
        innerCorona.renderOrder = -8;
        sunGrp.add(innerCorona);

        const outerCorona = new T.Sprite(
          this.keepMat(
            new T.SpriteMaterial({
              map: this.glowTex,
              color: s.coronaColor,
              transparent: true,
              opacity: 0.56,
              blending: T.AdditiveBlending,
              depthWrite: false,
              fog: false,
            }),
          ),
        );
        outerCorona.scale.setScalar(sunR * 8.8);
        outerCorona.renderOrder = -8;
        sunGrp.add(outerCorona);

        this.celestialGroup.add(sunGrp);
      } else {
        // Distant Star System Sun in true galactic direction & spectral color
        const sunR = T.MathUtils.clamp(((s.sunRadius * 790) / Math.max(dist, 80)) * 0.36, 3.2, 11.5);
        const sunGrp = new T.Group();
        sunGrp.position.copy(rel).multiplyScalar(790);

        const core = new T.Mesh(
          this.keepGeo(new T.SphereGeometry(sunR, 12, 8)),
          this.keepMat(
            new T.MeshBasicMaterial({
              color: s.color,
              transparent: true,
              opacity: 1,
              depthWrite: false,
              toneMapped: false,
              fog: false,
            }),
          ),
        );
        core.renderOrder = -18;
        sunGrp.add(core);

        const corona = new T.Sprite(
          this.keepMat(
            new T.SpriteMaterial({
              map: this.glowTex,
              color: s.coronaColor,
              transparent: true,
              opacity: 0.88,
              blending: T.AdditiveBlending,
              depthWrite: false,
              fog: false,
            }),
          ),
        );
        corona.scale.setScalar(sunR * 5.8);
        corona.renderOrder = -18;
        sunGrp.add(corona);

        this.celestialGroup.add(sunGrp);
      }
    }

    // 4. Real Sibling Planets (same parent Sun + closest nearby worlds, rendered with sunlit crescent phase!)
    const visibleOthers = sim.blueprints
      .filter((other) => other.id !== bp.id)
      .map((other) => {
        getPlanetOrbitPos(other, sim.systems[other.systemId], galaxyTime, otherPos, sim.blackHoles);
        return { other, pos: otherPos.clone(), dist: otherPos.distanceTo(myPos), sameSys: other.systemId === bp.systemId };
      })
      .filter((entry) => entry.sameSys || entry.dist < 185)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 6);

    for (const { other, pos, dist, sameSys } of visibleOthers) {
      rel.copy(pos).sub(myPos);
      if (dist < 1e-3) continue;
      rel.divideScalar(dist).applyQuaternion(galToSkyQuat);

      const pR = T.MathUtils.clamp(((other.radius * 770) / Math.max(dist, 12)) * (sameSys ? 0.36 : 0.45), 4.2, 22);
      const pal = BIOMES[other.biome].palette;
      const pGrp = new T.Group();
      pGrp.position.copy(rel).multiplyScalar(770);

      const planetMat = this.keepMat(
        new T.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          fog: false,
          uniforms: {
            uSunDir: { value: this.baseSunDir.clone() },
            uColA: { value: new T.Color(pal.low) },
            uColB: { value: new T.Color(pal.high) },
            uAtmo: { value: new T.Color(pal.atmo) },
          },
          vertexShader: `
            varying vec3 vNorm;
            varying vec3 vViewDir;
            void main() {
              vNorm = normalize(normal);
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              vViewDir = normalize(-mv.xyz);
              gl_Position = projectionMatrix * mv;
            }
          `,
          fragmentShader: `
            varying vec3 vNorm;
            varying vec3 vViewDir;
            uniform vec3 uSunDir, uColA, uColB, uAtmo;
            void main() {
              vec3 n = normalize(vNorm);
              float lit = smoothstep(-0.12, 0.55, dot(n, normalize(uSunDir)));
              float band = 0.5 + 0.5 * sin(n.y * 8.0 + n.x * 3.0);
              vec3 surf = mix(uColA, uColB, band);
              float rim = pow(1.0 - max(0.0, dot(n, normalize(vViewDir))), 2.6);
              vec3 c = surf * (0.08 + 0.92 * lit) + uAtmo * rim * (0.25 + 0.75 * lit);
              gl_FragColor = vec4(c, 1.0);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `,
        }),
      );
      const pMesh = new T.Mesh(this.keepGeo(new T.SphereGeometry(pR, 20, 14)), planetMat);
      pMesh.renderOrder = -17;
      pGrp.add(pMesh);

      if (other.ring) {
        const ringMesh = new T.Mesh(
          this.keepGeo(new T.RingGeometry(pR * 1.38, pR * 2.1, 36).rotateX(HP)),
          this.keepMat(
            new T.MeshBasicMaterial({
              color: pal.atmo,
              transparent: true,
              opacity: 0.48,
              side: T.DoubleSide,
              depthWrite: false,
              fog: false,
            }),
          ),
        );
        ringMesh.rotation.set(0.42, 0.2, other.tilt);
        ringMesh.renderOrder = -17;
        pGrp.add(ringMesh);
      }

      this.celestialGroup.add(pGrp);
    }

    // 5. Real Supermassive Core Black Hole + 3 Rogue Black Holes at their TRUE live galactic directions!
    for (const { bh, dir, angR } of bhSkyInfos) {
      const bhGrp = new T.Group();
      bhGrp.position.copy(dir).multiplyScalar(760);

      // Pitch-black Event Horizon sphere (eclipses spiral galaxy stars behind it!)
      const horizon = new T.Mesh(
        this.keepGeo(new T.SphereGeometry(angR, 24, 16)),
        this.keepMat(
          new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 1, depthWrite: false, fog: false }),
        ),
      );
      horizon.renderOrder = -16;
      bhGrp.add(horizon);

      // Swirling golden-orange relativistic Accretion Disk (aligned with tilted galactic plane)
      const diskMat = this.keepMat(
        new T.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: T.DoubleSide,
          blending: T.AdditiveBlending,
          fog: false,
          uniforms: {
            uTime: { value: 0 },
            uInner: { value: angR * 1.15 },
            uOuter: { value: angR * 3.15 },
          },
          vertexShader: `
            varying vec2 vPos;
            void main() { vPos = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
          `,
          fragmentShader: `
            varying vec2 vPos;
            uniform float uTime, uInner, uOuter;
            void main() {
              float r = length(vPos);
              float t = clamp((r - uInner) / (uOuter - uInner), 0.0, 1.0);
              float ang = atan(vPos.y, vPos.x);
              float swirl = 0.65 + 0.35 * sin(ang * 5.0 - uTime * 3.5 + t * 14.0);
              vec3 hot = vec3(1.0, 0.92, 0.65);
              vec3 mid = vec3(1.0, 0.45, 0.12);
              vec3 outer = vec3(0.55, 0.15, 0.72);
              vec3 c = mix(hot, mid, smoothstep(0.0, 0.45, t));
              c = mix(c, outer, smoothstep(0.45, 1.0, t));
              float alpha = (1.0 - t) * smoothstep(0.0, 0.15, t) * swirl * 0.96;
              gl_FragColor = vec4(c * 1.35, alpha);
            }
          `,
        }),
      );
      this.bhDiskMats.push(diskMat);
      const disk = new T.Mesh(
        this.keepGeo(new T.RingGeometry(angR * 1.15, angR * 3.15, 56).rotateX(-HP)),
        diskMat,
      );
      disk.quaternion.copy(galToSkyQuat);
      disk.rotateX(bh.isSupermassive ? 0.28 : 0.38);
      disk.renderOrder = -15;
      bhGrp.add(disk);

      // Crisp Billboarded Interstellar-Style Gravitational Lensing Shader:
      // black shadow + glowing Einstein photon ring + warped upper/lower bent-light arches + space distortion ring
      const lensMat = this.keepMat(
        new T.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: T.DoubleSide,
          fog: false,
          uniforms: {
            uTime: { value: 0 },
            uSupermassive: { value: bh.isSupermassive ? 1.0 : 0.0 },
          },
          vertexShader: `
            varying vec2 vUv;
            void main() {
              vUv = uv;
              gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
          `,
          fragmentShader: `
            varying vec2 vUv;
            uniform float uTime;
            uniform float uSupermassive;

            void main() {
              vec2 p = (vUv - 0.5) * 7.4;
              float r = length(p);
              if (r > 3.65) discard;

              float ang = atan(p.y, p.x);
              float poleWeight = pow(abs(p.y) / max(r, 0.0001), 1.5);
              float doppler = 0.85 + 0.24 * cos(ang - 0.5);

              // Event horizon shadow
              float shadowMask = smoothstep(1.05, 0.94, r);

              // Incandescent Einstein photon ring + inner sub-ring
              float photonRing = exp(-pow((r - 1.06) / 0.055, 2.0)) * 1.75;
              float subRing = exp(-pow((r - 1.18) / 0.095, 2.0)) * 0.58;

              // Warped upper & lower bent-light accretion arches
              float archCenter = mix(1.08, 1.52, poleWeight);
              float archWidth = mix(0.11, 0.36, poleWeight);
              float archEnv = exp(-pow((r - archCenter) / archWidth, 2.0)) * smoothstep(0.98, 1.10, r);
              float topBoost = p.y >= 0.0 ? 1.2 : 0.8;
              float filaments = 0.64 + 0.36 * sin(ang * 7.0 - uTime * 2.5 + r * 8.0)
                              * (0.76 + 0.24 * sin(ang * 12.0 + uTime * 1.8 - r * 11.0));
              float bentArch = archEnv * poleWeight * topBoost * filaments * (1.08 + 0.24 * uSupermassive);

              // Subtle background spacetime distortion ring & caustic shimmer
              float shimmerWave = 0.72 + 0.28 * sin(ang * 5.0 + uTime * 1.4 - r * 3.2);
              float einsteinDistort = exp(-pow((r - 2.25) / 0.16, 2.0)) * shimmerWave * 0.22;
              float refractHalo = exp(-pow((r - 1.62) / 0.65, 2.0)) * smoothstep(3.6, 1.2, r) * shimmerWave * 0.34;

              vec3 whiteHot = vec3(1.0, 0.96, 0.85);
              vec3 amberGold = vec3(1.0, 0.56, 0.16);
              vec3 blueCaustic = vec3(0.55, 0.78, 1.0);

              vec3 lightCol = vec3(0.0);
              lightCol += whiteHot * photonRing * doppler;
              lightCol += mix(whiteHot, amberGold, 0.55) * subRing * doppler;
              lightCol += mix(amberGold, whiteHot, smoothstep(1.6, 1.08, r)) * bentArch * 1.38 * doppler;
              lightCol += mix(amberGold, blueCaustic, smoothstep(1.4, 2.4, r)) * (refractHalo + einsteinDistort);

              float lightAlpha = clamp(photonRing * 0.95 + subRing * 0.7 + bentArch * 0.9 + refractHalo + einsteinDistort, 0.0, 1.0);
              float outAlpha = max(shadowMask, lightAlpha) * smoothstep(3.65, 2.95, r);
              vec3 outCol = mix(lightCol, vec3(0.0), shadowMask * (1.0 - clamp(photonRing * 0.85, 0.0, 1.0)));

              gl_FragColor = vec4(outCol, outAlpha);
            }
          `,
        }),
      );
      this.bhDiskMats.push(lensMat);
      const halo = new T.Mesh(
        this.keepGeo(new T.PlaneGeometry(angR * 7.4, angR * 7.4)),
        lensMat,
      );
      halo.quaternion.setFromUnitVectors(fwdZ, v1.copy(dir).negate());
      halo.renderOrder = -15;
      bhGrp.add(halo);

      // Soft amber accretion glow
      const bhGlow = new T.Sprite(
        this.keepMat(
          new T.SpriteMaterial({
            map: this.glowTex,
            color: bh.isSupermassive ? 0xffb866 : 0xf97316,
            transparent: true,
            opacity: bh.isSupermassive ? 0.38 : 0.28,
            blending: T.AdditiveBlending,
            depthWrite: false,
            fog: false,
          }),
        ),
      );
      bhGlow.scale.setScalar(angR * 5.2);
      bhGlow.renderOrder = -15;
      bhGrp.add(bhGlow);

      this.celestialGroup.add(bhGrp);
    }
  }

  /** Build the lush full-scale 48-unit world for the selected planet. */
  loadPlanet(bp: PlanetBlueprint, sys: StarSystemBlueprint, sim?: Sim, galaxyTime = 0): void {
    this.clearWorld();
    this.planetId = bp.id;
    this.walkNormal.set(0.34, 0.76, 0.55).normalize();
    this.moveFwd.set(0, 0, -1);
    this.moveFwd.addScaledVector(this.walkNormal, -this.moveFwd.dot(this.walkNormal)).normalize();
    this.lookYaw = 0;
    this.lookPitch = -0.22;
    this.aerialAlt = 1.18;
    this.walkVelF = 0;
    this.walkVelR = 0;
    this.shake = 0;
    const startH = Math.max(
      0,
      samplePlanetTerrain(this.walkNormal.x, this.walkNormal.y, this.walkNormal.z, bp.seed, bp.biome),
    );
    const startR = Math.max(SURFACE_R * this.aerialAlt, SURFACE_R * (1 + startH * 0.72) + 4.8);
    this.cam.position.copy(this.walkNormal).multiplyScalar(startR);

    // Compute live galactic positions for this planet and its parent Sun, plus axial tilt so the
    // galactic plane arches dramatically across the planet's sky while matching sunDir!
    const myPos = new T.Vector3(bp.x, bp.y, bp.z);
    const mySunPos = new T.Vector3(sys.x, sys.y, sys.z);
    if (sim) {
      getPlanetOrbitPos(bp, sys, galaxyTime, myPos, sim.blackHoles);
      getSystemOrbitPos(sys, galaxyTime, mySunPos, sim.blackHoles);
    }
    const rawToSun = v1.copy(mySunPos).sub(myPos);
    if (rawToSun.lengthSq() < 1e-4) rawToSun.set(0.7, 0, -0.7);
    rawToSun.normalize();

    // Realistic planetary obliquity (~10°) so the Sun rises high on the day side and sets deep below the
    // horizon at night, while rolling the galactic plane ~36° so the Spiral Galaxy & Core Black Hole arch overhead!
    const tiltAxis = v2.crossVectors(rawToSun, upY);
    if (tiltAxis.lengthSq() < 1e-4) tiltAxis.set(1, 0, 0);
    else tiltAxis.normalize();
    const galToSkyQuat = new T.Quaternion().setFromAxisAngle(tiltAxis, 0.18);
    galToSkyQuat.multiply(new T.Quaternion().setFromAxisAngle(rawToSun, 0.62 + bp.tilt * 0.5));

    this.baseSunDir.copy(rawToSun).applyQuaternion(galToSkyQuat).normalize();

    // Unique per-planet axial rotation speed from bp.spin (occasional retrograde worlds spin backwards like Venus!)
    const spinSign = bp.seed % 7 === 0 ? -1 : 1;
    this.rotSpeed = (0.045 + Math.abs(bp.spin) * 0.14) * spinSign;

    // Land at a scenic sunlit late-afternoon angle so sunset approaches naturally while hovering in place
    const walkAz = Math.atan2(this.walkNormal.x, this.walkNormal.z);
    const sunAz = Math.atan2(this.baseSunDir.x, this.baseSunDir.z);
    const timeOffset = ((galaxyTime * Math.abs(this.rotSpeed)) % 0.25) * spinSign;
    this.rotAngle = sunAz - walkAz + spinSign * 0.72 + timeOffset;

    this.sunDir.copy(this.baseSunDir).applyAxisAngle(upY, -this.rotAngle).normalize();
    this.sunLight.position.copy(this.sunDir).multiplyScalar(280);
    this.nightFill.position.copy(this.sunDir).multiplyScalar(-220);

    if (sim) {
      this.buildRealGalaxySky(bp, sys, sim, galaxyTime, myPos, galToSkyQuat);
    }
    this.celestialGroup.rotation.set(0, -this.rotAngle, 0);
    this.celestialGroup.position.copy(this.cam.position);

    const pal = BIOMES[bp.biome].palette;
    const rr = rng(bp.seed + 777);

    // Queue sky-matched procedural PMREM environment bake for metallic structures & armor
    this.pendingEnvPal = pal;
    this.pendingSysColor = sys.color;
    this.envDirty = true;
    this.baseSunColor.setHex(sys.color);
    this.biomeSkyHor.setHex(pal.skyHorizon);
    this.biomeGround.setHex(pal.ground);

    // Update sky & sunlight to match the planet's biome & parent Sun spectral class
    const initSunDot = this.walkNormal.dot(this.sunDir);
    this.dayFactor = T.MathUtils.smoothstep(initSunDot, -0.24, 0.30);
    this.skyMat.uniforms.uTop.value.setHex(pal.skyTop);
    this.skyMat.uniforms.uHor.value.setHex(pal.skyHorizon);
    this.skyMat.uniforms.uSunCol.value.setHex(sys.color);
    this.skyMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.skyMat.uniforms.uSunElev.value = initSunDot;
    this.skyMat.uniforms.uDay.value = this.dayFactor;
    this.sunLight.color.setHex(sys.color);

    // 1. High-detail sculpted 3D globe terrain (48-unit radius)
    const raw = new T.IcosahedronGeometry(1, 20);
    const geo = this.keepGeo(raw.index ? raw.toNonIndexed() : raw);
    const pos = geo.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const cA = new T.Color();
    const cB = new T.Color();

    for (let i = 0; i < pos.count; i += 3) {
      let avgH = 0;
      for (let j = 0; j < 3; j++) {
        v1.fromBufferAttribute(pos, i + j).normalize();
        const h = samplePlanetTerrain(v1.x, v1.y, v1.z, bp.seed, bp.biome);
        avgH += h / 3;
        const rad = SURFACE_R * (1 + h * 0.72);
        pos.setXYZ(i + j, v1.x * rad, v1.y * rad, v1.z * rad);
      }
      cA.setHex(pal.low)
        .lerp(cB.setHex(pal.mid), T.MathUtils.smoothstep(avgH, -0.04, 0.06))
        .lerp(cB.setHex(pal.high), T.MathUtils.smoothstep(avgH, 0.06, 0.14))
        .lerp(cB.setHex(pal.peak), T.MathUtils.smoothstep(avgH, 0.14, 0.21));
      for (let j = 0; j < 3; j++) {
        cols[(i + j) * 3] = cA.r;
        cols[(i + j) * 3 + 1] = cA.g;
        cols[(i + j) * 3 + 2] = cA.b;
      }
    }
    geo.setAttribute('color', new T.BufferAttribute(cols, 3));
    geo.computeVertexNormals();

    const groundMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: bp.biome === 2 || bp.biome === 3 ? 0.48 : 0.82,
        metalness: bp.biome === 4 ? 0.22 : 0.04,
        flatShading: true,
      }),
    );
    const groundMesh = new T.Mesh(geo, groundMat);
    groundMesh.receiveShadow = true;
    this.worldGroup.add(groundMesh);

    // 2. Animated Shimmering Ocean / Pulsing Molten Lava Sea shell
    const isLava = bp.biome === 1;
    this.seaIsLava = isLava;
    const seaGeo = this.keepGeo(new T.IcosahedronGeometry(SURFACE_R * 0.996, 16));
    const seaUniforms = { uTime: { value: 0 } };
    this.seaShaderUniforms = seaUniforms;
    const seaMat = this.keepMat(
      new T.MeshStandardMaterial({
        color: pal.water,
        emissive: isLava ? 0xd93800 : 0x000000,
        emissiveIntensity: isLava ? 0.85 : 0,
        roughness: isLava ? 0.34 : 0.12,
        metalness: isLava ? 0.14 : 0.28,
        transparent: !isLava,
        opacity: isLava ? 1 : 0.86,
        flatShading: false,
      }),
    );
    seaMat.customProgramCacheKey = () => (isLava ? 'surface-lava-sea-v1' : 'surface-water-sea-v1');
    seaMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = seaUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uTime;
          varying vec3 vSeaDir;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vSeaDir = normalize(position);
          float swell = sin(vSeaDir.x * 16.0 + uTime * ${isLava ? '0.65' : '1.45'})
                      * cos(vSeaDir.z * 17.5 - uTime * ${isLava ? '0.52' : '1.18'}) * ${isLava ? '0.045' : '0.075'}
                      + sin(vSeaDir.y * 21.0 + uTime * ${isLava ? '0.78' : '1.85'}) * ${isLava ? '0.03' : '0.045'};
          transformed += vSeaDir * swell;`,
        );

      if (isLava) {
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform float uTime;
            varying vec3 vSeaDir;`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
            vec3 lp = vSeaDir * 13.5;
            float lf1 = sin(lp.x + sin(lp.z * 0.82 + uTime * 0.34) * 1.4 + uTime * 0.22)
                      * cos(lp.y * 1.12 - sin(lp.x * 0.74 - uTime * 0.28) * 1.25);
            float lf2 = sin(lp.z * 1.65 - lp.y * 1.28 + uTime * 0.40)
                      * cos(lp.x * 1.48 + lp.y * 0.92 - uTime * 0.26);
            float lRidge = 1.0 - abs(lf1 * 0.65 + lf2 * 0.35);
            float lVein = pow(clamp(lRidge, 0.0, 1.0), 4.0);
            float lCore = pow(clamp(lRidge, 0.0, 1.0), 9.5);
            diffuseColor.rgb *= mix(0.32, 1.05, lVein);
            totalEmissiveRadiance = totalEmissiveRadiance * mix(0.22, 1.68, lVein)
                                  + vec3(1.0, 0.78, 0.24) * lCore * 0.82;`,
          );
      } else {
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform float uTime;
            varying vec3 vSeaDir;`,
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
            vec3 wp = vSeaDir * 24.0;
            float w1 = sin(wp.x * 1.15 + uTime * 1.65) * cos(wp.z * 1.32 - uTime * 1.25);
            float w2 = sin(wp.y * 1.55 - wp.x * 0.85 + uTime * 2.05) * cos(wp.z * 1.1 + uTime * 1.4);
            float wRipple = w1 * 0.55 + w2 * 0.45;
            roughnessFactor = clamp(roughnessFactor + wRipple * 0.055, 0.06, 0.22);
            diffuseColor.rgb += vec3(0.05, 0.11, 0.16) * max(0.0, wRipple);`,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `#include <normal_fragment_maps>
            vec3 wGrad = vec3(
              cos(wp.x * 1.15 + uTime * 1.65) * sin(wp.z * 1.32 - uTime * 1.25),
              cos(wp.y * 1.55 + uTime * 2.05) * 0.85,
              sin(wp.x * 1.15 - uTime * 1.45) * cos(wp.z * 1.32 + uTime * 1.25)
            ) * 0.075;
            normal = normalize(normal + (viewMatrix * vec4(wGrad, 0.0)).xyz);`,
          );
      }
    };
    this.seaMat = seaMat;
    const seaMesh = new T.Mesh(seaGeo, seaMat);
    seaMesh.receiveShadow = true;
    this.worldGroup.add(seaMesh);

    // 3. Biome Flora / Crystal / Monolith Landmarks scattered across land continents
    const propGeo = this.keepGeo(
      bp.biome === 0
        ? new T.ConeGeometry(0.9, 3.2, 5).translate(0, 1.5, 0)
        : bp.biome === 2
          ? new T.OctahedronGeometry(0.85, 0).scale(0.8, 2.3, 0.8).translate(0, 1.6, 0)
          : bp.biome === 4
            ? new T.BoxGeometry(0.8, 3.6, 0.8).translate(0, 1.8, 0)
            : new T.DodecahedronGeometry(1.1, 0).scale(1.0, 1.35, 1.0).translate(0, 0.9, 0),
    );
    const propMat = this.keepMat(
      new T.MeshStandardMaterial({
        color: bp.biome === 0 ? 0x2f944e : bp.biome === 2 ? pal.gem : bp.biome === 4 ? 0xffd166 : pal.high,
        emissive: bp.biome === 2 || bp.biome === 4 ? pal.gem : 0x000000,
        emissiveIntensity: bp.biome === 2 || bp.biome === 4 ? 0.5 : 0,
        roughness: bp.biome === 2 ? 0.24 : 0.76,
        flatShading: true,
      }),
    );
    const propCount = 220;
    const props = new T.InstancedMesh(propGeo, propMat, propCount);
    props.castShadow = true;
    props.receiveShadow = true;
    let placed = 0;
    for (let i = 0; i < propCount * 4 && placed < propCount; i++) {
      const th = rr() * Math.PI * 2;
      const ph = Math.acos(rr() * 2 - 1);
      const nx = Math.sin(ph) * Math.cos(th);
      const ny = Math.cos(ph);
      const nz = Math.sin(ph) * Math.sin(th);
      const h = samplePlanetTerrain(nx, ny, nz, bp.seed, bp.biome);
      if (h < 0.005) continue;
      if (ny > 0.96) continue;
      const rad = SURFACE_R * (1 + h * 0.72);
      v1.set(nx * rad, ny * rad, nz * rad);
      q4.setFromUnitVectors(upY, v2.set(nx, ny, nz));
      const s = 0.65 + rr() * 0.95;
      m4.compose(v1, q4, v3.set(s, s * (0.85 + rr() * 0.45), s));
      props.setMatrixAt(placed++, m4);
    }
    props.count = placed;
    props.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(props);

    // Shared building vertex-colored standard material (grounded satin metallic reflections + crisp shadows)
    const bldgMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.36,
        roughness: 0.56,
        envMapIntensity: 0.35,
        emissive: pal.atmo,
        emissiveIntensity: 0.10,
        flatShading: true,
      }),
    );

    const placeOnSurface = (obj: T.Object3D, dir: T.Vector3, yOffset = -0.15) => {
      const h = Math.max(0, samplePlanetTerrain(dir.x, dir.y, dir.z, bp.seed, bp.biome));
      obj.position.copy(dir).multiplyScalar(SURFACE_R * (1 + h * 0.72) + yOffset);
      obj.quaternion.setFromUnitVectors(upY, dir);
      this.worldGroup.add(obj);
    };

    // 4. Command Citadel at the North Pole (octagonal deck, ribbed geodesic dome, bridge tower, rotating radar dish + guidance beacon)
    const citadel = new T.Group();
    const citadelMesh = new T.Mesh(this.keepGeo(buildCommandCitadelGeo(pal.atmo, pal.gem)), bldgMat);
    citadelMesh.castShadow = true;
    citadelMesh.receiveShadow = true;
    citadel.add(citadelMesh);
    this.citadelRadar = new T.Group();
    const radarMesh = new T.Mesh(this.keepGeo(buildRadarDishGeo(pal.gem)), bldgMat);
    radarMesh.castShadow = true;
    radarMesh.receiveShadow = true;
    this.citadelRadar.add(radarMesh);
    this.citadelRadar.position.set(3.5, 5.6, 0);
    citadel.add(this.citadelRadar);

    // Subtle vertical golden/cyan colony guidance beacon rising gently above the Command Citadel spire
    this.citadelBeaconMat = this.keepMat(
      new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: T.AdditiveBlending,
        side: T.DoubleSide,
        fog: false,
        uniforms: {
          uTime: { value: 0 },
          uColA: { value: new T.Color(0xffd670) },
          uColB: { value: new T.Color(pal.atmo).lerp(new T.Color(0x5ce6ff), 0.55) },
          uIntensity: { value: 0.22 },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vNormalV = normalize(normalMatrix * normal);
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vViewDir = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          uniform float uTime, uIntensity;
          uniform vec3 uColA, uColB;
          void main() {
            float baseIn = smoothstep(0.0, 0.08, vUv.y);
            float topOut = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.15);
            float fresnel = pow(abs(dot(normalize(vNormalV), normalize(vViewDir))), 1.45);
            float pulse = 0.78 + 0.22 * sin(vUv.y * 9.0 - uTime * 2.2);
            vec3 colMix = mix(uColA, uColB, smoothstep(0.04, 0.72, vUv.y));
            float alpha = baseIn * topOut * fresnel * pulse * uIntensity;
            gl_FragColor = vec4(colMix * (1.15 + 0.35 * (1.0 - vUv.y)), alpha);
          }
        `,
      }),
    );
    const citadelBeacon = new T.Mesh(
      this.keepGeo(new T.CylinderGeometry(0.18, 1.32, 48, 14, 1, true).translate(0, 8.2 + 24, 0)),
      this.citadelBeaconMat,
    );
    citadel.add(citadelBeacon);
    this.citadelBeaconGlow = new T.Sprite(
      this.keepMat(
        new T.SpriteMaterial({
          map: this.glowTex,
          color: 0xffe49e,
          transparent: true,
          opacity: 0.36,
          blending: T.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
      ),
    );
    this.citadelBeaconGlow.position.set(0, 8.45, 0);
    this.citadelBeaconGlow.scale.setScalar(3.4);
    citadel.add(this.citadelBeaconGlow);

    placeOnSurface(citadel, new T.Vector3(0, 1, 0), -0.2);
    this.pois.push({ label: 'Command Citadel', dir: new T.Vector3(0, 1, 0), height: SURFACE_R + 9.2 });

    // 5a. Starport Landing Bay (day/mid hemisphere — always active)
    const starportDir = new T.Vector3(0.42, 0.56, 0.71).normalize();
    const starport = new T.Mesh(this.keepGeo(buildStarportGeo(pal.atmo)), bldgMat);
    starport.castShadow = true;
    starport.receiveShadow = true;
    placeOnSurface(starport, starportDir, -0.15);
    this.pois.push({ label: 'Starport Landing Bay', dir: starportDir, height: SURFACE_R + 5.4 });

    // 5b. Nightside Observatory (night/southern hemisphere — domed observatory + angled telescope barrel)
    const obsDir = new T.Vector3(0.16, -0.45, -0.88).normalize();
    const observatory = new T.Mesh(this.keepGeo(buildObservatoryGeo(pal.atmo, pal.gem)), bldgMat);
    observatory.castShadow = true;
    observatory.receiveShadow = true;
    placeOnSurface(observatory, obsDir, -0.15);
    this.pois.push({ label: 'Nightside Observatory', dir: obsDir, height: SURFACE_R + 6.4 });

    // 5c. Resource Extractor Rig (ps.extractor >= 1; scales & glows stronger at Tier 2-3!)
    this.extractorMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.40,
        roughness: 0.52,
        envMapIntensity: 0.35,
        emissive: pal.gem,
        emissiveIntensity: 0.14,
        flatShading: true,
      }),
    );
    this.extractorGroup = new T.Group();
    const extractorBaseMesh = new T.Mesh(this.keepGeo(buildExtractorBaseGeo(pal.gem)), this.extractorMat);
    extractorBaseMesh.castShadow = true;
    extractorBaseMesh.receiveShadow = true;
    this.extractorGroup.add(extractorBaseMesh);
    this.extractorUpgradeMesh = new T.Mesh(this.keepGeo(buildExtractorUpgradeGeo(pal.gem)), this.extractorMat);
    this.extractorUpgradeMesh.castShadow = true;
    this.extractorUpgradeMesh.receiveShadow = true;
    this.extractorUpgradeMesh.visible = false;
    this.extractorGroup.add(this.extractorUpgradeMesh);
    this.extractorGroup.visible = false;
    placeOnSurface(this.extractorGroup, this.extractorDir, -0.15);

    // 5d. Aegis Shield Generator Bastion (ps.shield >= 1; hexagonal fortress + 3 angled energy-emitter beams)
    this.shieldBastionGroup = new T.Group();
    const shieldBastionMesh = new T.Mesh(this.keepGeo(buildShieldBastionGeo(pal.atmo)), bldgMat);
    shieldBastionMesh.castShadow = true;
    shieldBastionMesh.receiveShadow = true;
    this.shieldBastionGroup.add(shieldBastionMesh);
    this.shieldBeamMat = this.keepMat(
      new T.MeshBasicMaterial({
        color: 0x67e8f9,
        transparent: true,
        opacity: 0.45,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    );
    const beamGeo = this.keepGeo(new T.CylinderGeometry(0.18, 0.34, 14, 6).translate(0, 7, 0));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const bm = new T.Mesh(beamGeo, this.shieldBeamMat);
      bm.position.set(Math.cos(a) * 2.6, 4.1, Math.sin(a) * 2.6);
      bm.rotation.set(0, -a, -0.22);
      this.shieldBastionGroup.add(bm);
    }
    this.shieldBastionGroup.visible = false;
    placeOnSurface(this.shieldBastionGroup, this.shieldDir, -0.15);

    // 5e. Warp Gate Megastructure (ps.warpGate >= 1; twin monolithic arches + swirling cyan vortex + vertical beam)
    this.warpGateGroup = new T.Group();
    const warpGateArchMesh = new T.Mesh(this.keepGeo(buildWarpGateArchGeo()), bldgMat);
    warpGateArchMesh.castShadow = true;
    warpGateArchMesh.receiveShadow = true;
    this.warpGateGroup.add(warpGateArchMesh);
    this.warpVortexMat = this.keepMat(
      new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
        uniforms: { uTime: { value: 0 } },
        vertexShader: `
          varying vec2 vUv;
          void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: `
          varying vec2 vUv;
          uniform float uTime;
          void main() {
            float r = length(vUv);
            if (r > 1.0) discard;
            float a = atan(vUv.y, vUv.x);
            float swirl = 0.55 + 0.45 * sin(a * 5.0 - uTime * 4.2 + r * 10.0);
            float core = smoothstep(1.0, 0.15, r);
            vec3 c = mix(vec3(0.08, 0.55, 0.95), vec3(0.75, 0.98, 1.0), core * swirl);
            gl_FragColor = vec4(c * 1.4, core * (0.45 + 0.55 * swirl) * 0.88);
          }
        `,
      }),
    );
    const vortexDisc = new T.Mesh(this.keepGeo(new T.CircleGeometry(3.68, 28)), this.warpVortexMat);
    vortexDisc.position.set(0, 5.2, 0);
    this.warpGateGroup.add(vortexDisc);

    this.warpBeam = new T.Mesh(
      this.keepGeo(new T.CylinderGeometry(0.65, 1.9, 170, 10, 1, true).translate(0, 85, 0)),
      this.keepMat(
        new T.MeshBasicMaterial({
          color: 0x7df0ff,
          transparent: true,
          opacity: 0.32,
          blending: T.AdditiveBlending,
          depthWrite: false,
          side: T.DoubleSide,
        }),
      ),
    );
    this.warpBeam.position.y = 5.2;
    this.warpGateGroup.add(this.warpBeam);
    this.warpGateGroup.visible = false;
    placeOnSurface(this.warpGateGroup, this.warpDir, -0.15);

    // 6. Soft drifting 3D cloud puffs
    const cloudGeo = this.keepGeo(new T.IcosahedronGeometry(3.4, 1));
    const cloudMat = this.keepMat(
      new T.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.58, flatShading: true }),
    );
    this.clouds = new T.InstancedMesh(cloudGeo, cloudMat, 22);
    this.cloudDirs = Array.from({ length: 22 }, () => {
      const d = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      const axis = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      return { d, axis, s: 0.8 + rr() * 1.1 };
    });
    this.worldGroup.add(this.clouds);

    // 7. Upgradeable Orbital Structures (Planetary Shield Dome & Detailed Orbital Shipyard Complex)
    this.shieldDome = new T.Mesh(
      this.keepGeo(new T.IcosahedronGeometry(SURFACE_R * 1.16, 3)),
      this.keepMat(
        new T.MeshBasicMaterial({
          color: 0x67e8f9,
          wireframe: true,
          transparent: true,
          opacity: 0.22,
          blending: T.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    this.shieldDome.visible = false;
    this.worldGroup.add(this.shieldDome);

    // Orbital Shipyard Complex: gantry ring + 4 illuminated dock arms + vertical drydock pylons + suspended frigate hull!
    this.shipyardRing = new T.Group();
    const ringR = SURFACE_R * 1.52;
    const dockParts: T.BufferGeometry[] = [
      part(torus(ringR, 0.72, 8, 56), '#cbd5e1', [0, 0, 0], [HP, 0, 0]),
      part(torus(ringR * 0.975, 0.24, 6, 48), pal.atmo, [0, 0.65, 0], [HP, 0, 0]),
    ];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const cx = Math.cos(a) * ringR;
      const cz = Math.sin(a) * ringR;
      dockParts.push(
        // Illuminated dock arm + vertical drydock pylons
        part(box(5.4, 1.4, 3.2), '#334155', [cx, 0, cz], [0, -a, 0]),
        part(box(0.85, 6.2, 0.85), '#94a3b8', [cx + Math.cos(a) * 2.1, 0, cz + Math.sin(a) * 2.1], [0, -a, 0]),
        part(box(0.85, 6.2, 0.85), '#94a3b8', [cx - Math.cos(a) * 2.1, 0, cz - Math.sin(a) * 2.1], [0, -a, 0]),
        part(ball(0.55, 6), pal.gem, [cx + Math.cos(a) * 2.1, 3.3, cz + Math.sin(a) * 2.1]),
        part(ball(0.55, 6), pal.gem, [cx - Math.cos(a) * 2.1, 3.3, cz - Math.sin(a) * 2.1]),
      );
    }
    this.shipyardRing.add(new T.Mesh(this.keepGeo(joinGeos(...dockParts)), bldgMat));
    // Suspended frigate hull inside the primary drydock bay!
    const frigateGeo = this.keepGeo(buildShipGeometry().scale(3.6, 3.6, 3.6));
    const frigateMesh = new T.Mesh(
      frigateGeo,
      this.keepMat(
        new T.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.28,
          metalness: 0.45,
          emissive: pal.atmo,
          emissiveIntensity: 0.2,
          flatShading: true,
        }),
      ),
    );
    frigateMesh.position.set(ringR, 0, 0);
    frigateMesh.rotation.y = 0;
    this.shipyardRing.add(frigateMesh);
    this.shipyardRing.visible = false;
    this.worldGroup.add(this.shipyardRing);

    // 8. Articulated Space Troopers (Body + Left Leg + Right Leg + Emissive Visor/Rifle Accents)
    const troopMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.54,
        metalness: 0.28,
        envMapIntensity: 0.35,
        emissive: 0x1e3a5f,
        emissiveIntensity: 0.12,
      }),
    );
    this.troopMat = troopMat;
    const tBodyGeo = this.keepGeo(buildTrooperBodyGeo());
    const tLegGeo = this.keepGeo(buildTrooperLegGeo());
    const tAccentGeo = this.keepGeo(buildTrooperAccentsGeo());
    const tAccentMat = this.keepMat(new T.MeshBasicMaterial({ vertexColors: true }));
    this.troopBodies = new T.InstancedMesh(tBodyGeo, troopMat, 28);
    this.troopLegsL = new T.InstancedMesh(tLegGeo, troopMat, 28);
    this.troopLegsR = new T.InstancedMesh(tLegGeo, troopMat, 28);
    this.troopVisors = new T.InstancedMesh(tAccentGeo, tAccentMat, 28);
    for (const im of [this.troopBodies, this.troopLegsL, this.troopLegsR]) {
      im.frustumCulled = false;
      im.castShadow = true;
      im.receiveShadow = true;
      im.setColorAt(0, col.setHex(0x38bdf8));
      this.worldGroup.add(im);
    }
    this.troopVisors.frustumCulled = false;
    this.worldGroup.add(this.troopVisors);

    // 9. Per-Planet Non-Insect Vertebrate & Alien Wildlife (deterministic traits per `bp.seed`!)
    const fauna = getPlanetFaunaProfile(bp);
    this.faunaProfile = fauna;

    this.wildBaseEmissive = bp.biome === 3 ? 0.26 : bp.biome === 0 ? 0.14 : 0.18;
    const wildMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: bp.biome === 4 ? 0.38 : 0.1,
        emissive: bp.biome === 0 ? pal.atmo : bp.biome === 3 || bp.biome === 4 ? fauna.glow : pal.gem,
        emissiveIntensity: this.wildBaseEmissive,
      }),
    );
    this.wildMat = wildMat;
    const wBodyGeo = this.keepGeo(buildWildlifeBodyGeo(bp.biome, fauna));
    const wLegAGeo = this.keepGeo(buildWildlifeLegsGeo(bp.biome, fauna, 0));
    const wLegBGeo = this.keepGeo(buildWildlifeLegsGeo(bp.biome, fauna, 1));
    const wildCount = 18;
    this.wildBodies = new T.InstancedMesh(wBodyGeo, wildMat, wildCount);
    this.wildLegsA = new T.InstancedMesh(wLegAGeo, wildMat, wildCount);
    this.wildLegsB = new T.InstancedMesh(wLegBGeo, wildMat, wildCount);
    for (const im of [this.wildBodies, this.wildLegsA, this.wildLegsB]) {
      im.frustumCulled = false;
      im.castShadow = true;
      im.receiveShadow = true;
      this.worldGroup.add(im);
    }
    for (let i = 0; i < wildCount; i++) {
      const dir = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      const axis = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).cross(dir).normalize();
      this.critters.push({
        dir,
        axis: axis.lengthSq() > 0.01 ? axis : new T.Vector3(0, 1, 0),
        speed: (fauna.isBiped ? 0.042 : 0.028) + rr() * 0.028,
        phase: rr() * Math.PI * 2,
        scale: fauna.bodyScale * (0.88 + rr() * 0.38),
      });
    }

    // Per-Planet Sky Fauna (Eagles, Wyverns, Sky-Mantas, Sky-Whales, Solar Phoenixes)
    this.flyerBaseEmissive = bp.biome === 0 ? 0.16 : 0.32;
    const flyerMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.34,
        metalness: bp.biome === 4 ? 0.28 : 0.08,
        transparent: bp.biome === 3,
        opacity: bp.biome === 3 ? 0.86 : 1.0,
        emissive: bp.biome === 2 || bp.biome === 3 || bp.biome === 4 ? fauna.flyerWing : pal.atmo,
        emissiveIntensity: this.flyerBaseEmissive,
      }),
    );
    this.flyerMat = flyerMat;
    const fBodyGeo = this.keepGeo(buildFlyerBodyGeo(bp.biome, fauna));
    const fWingLGeo = this.keepGeo(buildFlyerWingGeo(bp.biome, fauna, -1));
    const fWingRGeo = this.keepGeo(buildFlyerWingGeo(bp.biome, fauna, 1));
    const flyerCount = 14;
    this.flyerBodies = new T.InstancedMesh(fBodyGeo, flyerMat, flyerCount);
    this.flyerWingsL = new T.InstancedMesh(fWingLGeo, flyerMat, flyerCount);
    this.flyerWingsR = new T.InstancedMesh(fWingRGeo, flyerMat, flyerCount);
    for (const im of [this.flyerBodies, this.flyerWingsL, this.flyerWingsR]) {
      im.frustumCulled = false;
      im.castShadow = true;
      im.receiveShadow = true;
      this.worldGroup.add(im);
    }
    for (let i = 0; i < flyerCount; i++) {
      const dir = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      const axis = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).cross(dir).normalize();
      this.flyers.push({
        dir,
        axis: axis.lengthSq() > 0.01 ? axis : new T.Vector3(0, 1, 0),
        speed: (bp.biome === 3 ? 0.055 : 0.085) + rr() * 0.045,
        phase: rr() * Math.PI * 2,
        scale: (bp.biome === 3 ? 1.35 : 1.0) * fauna.bodyScale * (0.85 + rr() * 0.45),
      });
    }

    // 10. Orbiting Defense Starfighters
    const shuttleGeo = this.keepGeo(buildShipGeometry().scale(0.85, 0.85, 0.85));
    const shuttleMat = this.keepMat(
      new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.32, envMapIntensity: 0.35, flatShading: true }),
    );
    this.orbitShuttles = new T.InstancedMesh(shuttleGeo, shuttleMat, 14);
    this.orbitShuttles.frustumCulled = false;
    this.orbitShuttles.setColorAt(0, col.setHex(0x38bdf8));
    this.worldGroup.add(this.orbitShuttles);
  }

  look(dx: number, dy: number): void {
    this.lookYaw -= dx * 0.0055;
    this.lookPitch = T.MathUtils.clamp(this.lookPitch - dy * 0.005, -1.35, 1.35);
  }

  fly(fwd: number, right: number, dt: number): void {
    const damp = 1 - Math.exp(-dt * 7.5);
    this.walkVelF += (fwd - this.walkVelF) * damp;
    this.walkVelR += (right - this.walkVelR) * damp;
    if (Math.abs(this.walkVelF) < 0.004 && Math.abs(this.walkVelR) < 0.004) return;

    const oldNormal = v1.copy(this.walkNormal);
    const baseRight = v2.crossVectors(this.moveFwd, this.walkNormal).normalize();
    // 100% look-relative horizontal forward & right on the tangent plane (independent of lookPitch!)
    const lookHoriz = v3
      .copy(this.moveFwd)
      .multiplyScalar(Math.cos(this.lookYaw))
      .addScaledVector(baseRight, Math.sin(this.lookYaw))
      .normalize();
    const lookRight = v4.crossVectors(lookHoriz, this.walkNormal).normalize();

    const spd = 0.56 * dt;
    const newNormal = v5
      .copy(this.walkNormal)
      .addScaledVector(lookHoriz, this.walkVelF * spd)
      .addScaledVector(lookRight, this.walkVelR * spd)
      .normalize();

    q4.setFromUnitVectors(oldNormal, newNormal);
    this.walkNormal.copy(newNormal);
    // Parallel-transport moveFwd along the sphere so movement & look stay gimbal-free across the poles
    this.moveFwd.applyQuaternion(q4);
    this.moveFwd.addScaledVector(this.walkNormal, -this.moveFwd.dot(this.walkNormal)).normalize();
  }

  /** Adjust altitude; returns true when scrolling out past max altitude to exit back to galaxy. */
  zoom(delta: number): boolean {
    if (delta > 0 && this.aerialAlt >= 1.82) return true;
    this.aerialAlt = T.MathUtils.clamp(this.aerialAlt + Math.sign(delta) * 0.08, 1.10, 1.85);
    return false;
  }

  update(sim: Sim, ps: PlanetSim, dt: number, calm: boolean): void {
    this.time += dt;
    this.skyMat.uniforms.uTime.value = this.time;

    // Continuous per-planet axial rotation: Sun, sibling planets, Black Holes & 4-arm Spiral Galaxy revolve in lockstep
    this.rotAngle += this.rotSpeed * dt;
    this.sunDir.copy(this.baseSunDir).applyAxisAngle(upY, -this.rotAngle).normalize();
    this.skyMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.celestialGroup.rotation.y = -this.rotAngle;

    // Real spherical Day / Twilight / Night lighting based on where you are relative to the live rotated Sun!
    const sunDot = this.walkNormal.dot(this.sunDir);
    this.dayFactor = T.MathUtils.smoothstep(sunDot, -0.24, 0.30);
    const nightFactor = 1 - this.dayFactor;
    const twilightGlow = Math.exp(-Math.pow((sunDot - 0.04) / 0.22, 2));

    this.skyMat.uniforms.uLocalUp.value.copy(this.walkNormal);
    this.skyMat.uniforms.uSunElev.value = sunDot;
    this.skyMat.uniforms.uDay.value = this.dayFactor;

    // Smooth day -> golden-amber twilight -> cosmic midnight light & calm PMREM modulation
    this.sunLight.color.copy(this.baseSunColor).lerp(this.sunsetTintColor, twilightGlow * 0.58);
    this.sunLight.intensity = T.MathUtils.smoothstep(sunDot, -0.12, 0.25) * 1.95;
    this.sunLight.castShadow = sunDot > -0.1;

    this.hemiLight.color.copy(this.nightHemiSky).lerp(this.biomeSkyHor, this.dayFactor);
    this.hemiLight.groundColor.copy(this.nightHemiGround).lerp(this.biomeGround, this.dayFactor * 0.72);
    this.hemiLight.intensity = 0.32 + this.dayFactor * 0.58;
    this.scene.environmentIntensity = 0.28 + this.dayFactor * 0.22;

    // Animate ocean wave shimmer & pulsing molten volcanic lava veins ([0.55 .. 0.80])
    if (this.seaShaderUniforms) this.seaShaderUniforms.uTime.value = this.time;
    if (this.seaIsLava && this.seaMat) {
      this.seaMat.emissiveIntensity = 0.65 + Math.sin(this.time * 1.8) * 0.14;
    }

    // Animate Command Citadel colony guidance beacon glow (soft, comfortable intensity)
    if (this.citadelBeaconMat) {
      this.citadelBeaconMat.uniforms.uTime.value = this.time;
      this.citadelBeaconMat.uniforms.uIntensity.value = 0.18 + nightFactor * 0.10;
    }
    if (this.citadelBeaconGlow) {
      const gp = 2.6 + Math.sin(this.time * 2.4) * 0.25;
      this.citadelBeaconGlow.scale.setScalar(gp);
    }

    // Subtle night-side accent readability boost on Troopers & Wildlife (never flat black silhouettes)
    if (this.troopMat) this.troopMat.emissiveIntensity = 0.10 + nightFactor * 0.12;
    if (this.wildMat) this.wildMat.emissiveIntensity = this.wildBaseEmissive + nightFactor * 0.16;
    if (this.flyerMat) this.flyerMat.emissiveIntensity = this.flyerBaseEmissive + nightFactor * 0.14;

    // Update planetary & orbital structures to match planet's live on-chain state
    const fHex = FACTIONS[ps.faction].hex;
    if (this.citadelRadar) this.citadelRadar.rotation.y += dt * 0.65;

    if (this.extractorGroup) {
      this.extractorGroup.visible = ps.extractor >= 1;
      if (this.extractorGroup.visible) {
        const tierScale = 0.9 + ps.extractor * 0.14;
        this.extractorGroup.scale.setScalar(tierScale);
        if (this.extractorUpgradeMesh) this.extractorUpgradeMesh.visible = ps.extractor >= 2;
        if (this.extractorMat) {
          this.extractorMat.emissiveIntensity =
            0.22 + ps.extractor * 0.16 + Math.sin(this.time * 3.5) * (ps.extractor >= 3 ? 0.18 : 0.06);
        }
      }
    }

    this.shieldDome.visible = ps.shield > 0;
    if (this.shieldBastionGroup) this.shieldBastionGroup.visible = ps.shield > 0;
    if (this.shieldDome.visible) {
      this.shieldDome.rotation.y += dt * 0.12;
      (this.shieldDome.material as T.MeshBasicMaterial).color.setHex(fHex);
      if (this.shieldBeamMat) this.shieldBeamMat.color.setHex(fHex);
    }

    this.shipyardRing.visible = ps.shipyard > 0;
    if (this.shipyardRing.visible) this.shipyardRing.rotation.y -= dt * 0.18;

    if (this.warpGateGroup) {
      this.warpGateGroup.visible = ps.warpGate > 0;
      if (this.warpGateGroup.visible && this.warpVortexMat) {
        this.warpVortexMat.uniforms.uTime.value = this.time;
      }
    }
    this.warpBeam.visible = ps.warpGate > 0;

    // Drift 3D clouds smoothly above the atmosphere
    for (let i = 0; i < this.cloudDirs.length; i++) {
      const cd = this.cloudDirs[i];
      cd.d.applyAxisAngle(cd.axis, dt * 0.018);
      v1.copy(cd.d).multiplyScalar(SURFACE_R * 1.12);
      q4.setFromUnitVectors(upY, cd.d);
      m4.compose(v1, q4, v2.set(cd.s * 1.6, cd.s * 0.45, cd.s * 1.2));
      this.clouds.setMatrixAt(i, m4);
    }
    this.clouds.instanceMatrix.needsUpdate = true;

    // Animate Articulated Space Troopers with real walking leg strides!
    const troopCount = Math.min(28, Math.max(ps.ships > 0 ? 6 : 0, Math.round(ps.ships / 2)));
    this.troopBodies.count = troopCount;
    this.troopLegsL.count = troopCount;
    this.troopLegsR.count = troopCount;
    if (this.troopVisors) this.troopVisors.count = troopCount;
    const troopScale = 1.05;
    for (let i = 0; i < troopCount; i++) {
      const ring = i % 2 === 0 ? 0.56 : 0.34;
      const dirSign = i % 2 === 0 ? 1 : -1;
      const ang = (i / Math.max(1, troopCount)) * Math.PI * 2 + this.time * (0.16 * dirSign);
      v1.set(Math.cos(ang) * ring, 1 - ring * 0.38, Math.sin(ang) * ring).normalize();
      const h = Math.max(0, samplePlanetTerrain(v1.x, v1.y, v1.z, ps.def.seed, ps.def.biome));
      const basePos = v2.copy(v1).multiplyScalar(SURFACE_R * (1 + h * 0.72));

      // Tangent heading along patrol circle
      const tangent = v3.set(-Math.sin(ang) * dirSign, 0, Math.cos(ang) * dirSign);
      tangent.addScaledVector(v1, -tangent.dot(v1)).normalize();
      const right = v4.crossVectors(v1, tangent).normalize();
      m4.makeBasis(right, v1, tangent);
      q4.setFromRotationMatrix(m4);

      const stride = Math.sin(this.time * 7.5 + i * 1.7);
      const bob = Math.abs(stride) * 0.1;

      // Body + glowing visor/rifle accents
      m4.compose(
        basePos.clone().addScaledVector(v1, bob),
        q4,
        v3.setScalar(troopScale),
      );
      this.troopBodies.setMatrixAt(i, m4);
      this.troopBodies.setColorAt(i, col.setHex(fHex));
      if (this.troopVisors) this.troopVisors.setMatrixAt(i, m4);

      // Left leg (swings +stride)
      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), stride * 0.55));
      m4b.compose(
        basePos.clone().addScaledVector(v1, 0.92 * troopScale).addScaledVector(right, 0.18 * troopScale),
        q4b,
        v3.setScalar(troopScale),
      );
      this.troopLegsL.setMatrixAt(i, m4b);
      this.troopLegsL.setColorAt(i, col.setHex(fHex));

      // Right leg (swings -stride)
      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -stride * 0.55));
      m4b.compose(
        basePos.clone().addScaledVector(v1, 0.92 * troopScale).addScaledVector(right, -0.18 * troopScale),
        q4b,
        v3.setScalar(troopScale),
      );
      this.troopLegsR.setMatrixAt(i, m4b);
      this.troopLegsR.setColorAt(i, col.setHex(fHex));
    }
    for (const im of [this.troopBodies, this.troopLegsL, this.troopLegsR]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    if (this.troopVisors) this.troopVisors.instanceMatrix.needsUpdate = true;

    // Animate Per-Planet Non-Insect Ground Wildlife (quadruped diagonal trot / biped stride)
    const hipY = this.faunaProfile?.hipY ?? 0.82;
    const isBiped = this.faunaProfile?.isBiped ?? false;
    const legSwingAmp = isBiped ? 0.48 : 0.28;
    const gaitSpeed = isBiped ? 7.2 : 6.4;
    for (let i = 0; i < this.critters.length; i++) {
      const cr = this.critters[i];
      cr.dir.applyAxisAngle(cr.axis, dt * cr.speed).normalize();
      const h = Math.max(0, samplePlanetTerrain(cr.dir.x, cr.dir.y, cr.dir.z, ps.def.seed, ps.def.biome));
      const basePos = v2.copy(cr.dir).multiplyScalar(SURFACE_R * (1 + h * 0.72));
      const fwd = v3.crossVectors(cr.axis, cr.dir).normalize();
      const right = v4.crossVectors(cr.dir, fwd).normalize();
      m4.makeBasis(right, cr.dir, fwd);
      q4.setFromRotationMatrix(m4);

      const stride = Math.sin(this.time * gaitSpeed + cr.phase);
      const bob = Math.abs(stride) * 0.08 * cr.scale;
      m4.compose(basePos.clone().addScaledVector(cr.dir, bob), q4, v1.setScalar(cr.scale));
      this.wildBodies.setMatrixAt(i, m4);

      // Articulated legs pivot at hip height along local X axis
      const hipPos = basePos.clone().addScaledVector(cr.dir, hipY * cr.scale + bob * 0.5);
      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), stride * legSwingAmp));
      m4b.compose(hipPos, q4b, v1.setScalar(cr.scale));
      this.wildLegsA.setMatrixAt(i, m4b);

      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -stride * legSwingAmp));
      m4b.compose(hipPos, q4b, v1.setScalar(cr.scale));
      this.wildLegsB.setMatrixAt(i, m4b);
    }
    this.wildBodies.instanceMatrix.needsUpdate = true;
    this.wildLegsA.instanceMatrix.needsUpdate = true;
    this.wildLegsB.instanceMatrix.needsUpdate = true;

    // Animate Per-Planet Sky Fauna (eagles, wyverns, sky-mantas, sky-whales, solar phoenixes)
    const flapSpeed = this.faunaProfile?.flapSpeed ?? 8.0;
    const flapAmp = this.faunaProfile?.flapAmp ?? 0.55;
    for (let i = 0; i < this.flyers.length; i++) {
      const fl = this.flyers[i];
      fl.dir.applyAxisAngle(fl.axis, dt * fl.speed).normalize();
      const alt = SURFACE_R * (1.13 + Math.sin(this.time * 1.4 + fl.phase) * 0.025);
      const pos = v2.copy(fl.dir).multiplyScalar(alt);
      const fwd = v3.crossVectors(fl.axis, fl.dir).normalize();
      const right = v4.crossVectors(fl.dir, fwd).normalize();
      m4.makeBasis(right, fl.dir, fwd);
      q4.setFromRotationMatrix(m4);

      const flap = Math.sin(this.time * flapSpeed + fl.phase) * flapAmp;
      m4.compose(pos, q4, v1.setScalar(fl.scale));
      this.flyerBodies.setMatrixAt(i, m4);

      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), flap));
      m4b.compose(pos, q4b, v1.setScalar(fl.scale));
      this.flyerWingsL.setMatrixAt(i, m4b);

      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -flap));
      m4b.compose(pos, q4b, v1.setScalar(fl.scale));
      this.flyerWingsR.setMatrixAt(i, m4b);
    }
    this.flyerBodies.instanceMatrix.needsUpdate = true;
    this.flyerWingsL.instanceMatrix.needsUpdate = true;
    this.flyerWingsR.instanceMatrix.needsUpdate = true;

    // Animate orbiting defense fighters
    const shuttleCount = Math.min(12, Math.max(ps.ships > 0 ? 3 : 0, Math.ceil(ps.ships / 6)));
    this.orbitShuttles.count = shuttleCount;
    for (let i = 0; i < shuttleCount; i++) {
      const ang = (i / Math.max(1, shuttleCount)) * Math.PI * 2 - this.time * 0.42;
      const rad = SURFACE_R * (1.26 + (i % 2) * 0.1);
      const tilt = ((i % 3) - 1) * 0.22;
      v1.set(Math.cos(ang) * rad, SURFACE_R * 0.38 + Math.sin(ang) * rad * tilt, Math.sin(ang) * rad);
      v2.set(-Math.sin(ang), Math.cos(ang) * tilt, Math.cos(ang)).normalize();
      q4.setFromUnitVectors(fwdZ, v2);
      m4.compose(v1, q4, v3.set(1, 1, 1));
      this.orbitShuttles.setMatrixAt(i, m4);
      this.orbitShuttles.setColorAt(i, col.setHex(fHex));
    }
    this.orbitShuttles.instanceMatrix.needsUpdate = true;
    if (this.orbitShuttles.instanceColor) this.orbitShuttles.instanceColor.needsUpdate = true;

    // Update smooth Near-Surface Hover Camera with 100% decoupled 360° free-look
    const moveRight = v3.crossVectors(this.moveFwd, this.walkNormal).normalize();
    const lookHoriz = v4
      .copy(this.moveFwd)
      .multiplyScalar(Math.cos(this.lookYaw))
      .addScaledVector(moveRight, Math.sin(this.lookYaw))
      .normalize();
    const lookDir = v1
      .copy(lookHoriz)
      .multiplyScalar(Math.cos(this.lookPitch))
      .addScaledVector(this.walkNormal, Math.sin(this.lookPitch))
      .normalize();

    const terrainH = Math.max(
      0,
      samplePlanetTerrain(this.walkNormal.x, this.walkNormal.y, this.walkNormal.z, ps.def.seed, ps.def.biome),
    );
    const terrainR = SURFACE_R * (1 + terrainH * 0.72);
    const targetR = Math.max(SURFACE_R * this.aerialAlt, terrainR + 4.8);

    const eye = v2.copy(this.walkNormal).multiplyScalar(targetR);
    this.cam.position.lerp(eye, 1 - Math.exp(-dt * 10));
    const lookTarget = v2.copy(this.cam.position).addScaledVector(lookDir, 45);
    this.cam.up.copy(this.walkNormal);
    this.cam.lookAt(lookTarget);
    this.scene.getObjectByName('surface-sky')?.position.copy(this.cam.position);
    this.celestialGroup.position.copy(this.cam.position);
    for (const dm of this.bhDiskMats) dm.uniforms.uTime.value = this.time;

    // Texel-snapped directional sun shadow frustum centered on the aerial camera's surface anchor
    const camSurfaceAnchor = v5.copy(this.walkNormal).multiplyScalar(terrainR);
    const refUp = Math.abs(this.sunDir.y) > 0.92 ? v7.set(1, 0, 0) : v7.set(0, 1, 0);
    const lightRight = v8.crossVectors(refUp, this.sunDir).normalize();
    const lightUp = v7.crossVectors(this.sunDir, lightRight).normalize();
    const texelWorldSize = (36 * 2) / 1024;
    const snapX = Math.round(camSurfaceAnchor.dot(lightRight) / texelWorldSize) * texelWorldSize;
    const snapY = Math.round(camSurfaceAnchor.dot(lightUp) / texelWorldSize) * texelWorldSize;
    const snapZ = camSurfaceAnchor.dot(this.sunDir);
    const snappedAnchor = v6
      .copy(lightRight)
      .multiplyScalar(snapX)
      .addScaledVector(lightUp, snapY)
      .addScaledVector(this.sunDir, snapZ);

    this.sunLight.target.position.copy(snappedAnchor);
    this.sunLight.position.copy(snappedAnchor).addScaledVector(this.sunDir, 85);
    this.sunLight.target.updateMatrixWorld();

    // High cool cosmic moon/starlight rim-fill & subtle camera-side fill for night-side 3D readability
    const nightDir = v6
      .copy(this.walkNormal)
      .multiplyScalar(0.68)
      .addScaledVector(this.sunDir, -0.52)
      .addScaledVector(moveRight, -0.38)
      .normalize();
    this.nightFill.target.position.copy(camSurfaceAnchor);
    this.nightFill.position.copy(camSurfaceAnchor).addScaledVector(nightDir, 120);
    this.nightFill.intensity = 0.16 + nightFactor * 0.72;
    this.nightFill.target.updateMatrixWorld();

    this.camRimLight.target.position.copy(camSurfaceAnchor);
    this.camRimLight.position
      .copy(this.cam.position)
      .addScaledVector(this.walkNormal, 22)
      .addScaledVector(moveRight, 34);
    this.camRimLight.intensity = 0.08 + nightFactor * 0.34;
    this.camRimLight.target.updateMatrixWorld();

    // Live Orbital Battle VFX overhead & on the terrain whenever planet is contested or under revealed attack!
    // Unrevealed stealth fleets waiting at arriveLedger must NOT trigger bombardment beams / explosions.
    const underAttack =
      ps.contestedLedger >= sim.ledger - 1 ||
      sim.fleets.some(
        (f) =>
          f.toPlanet === ps.id &&
          f.owner !== ps.owner &&
          f.mission === 0 &&
          (!f.isStealth || f.revealed) &&
          sim.fleetProgress(f) > 0.55,
      );
    if (underAttack) {
      this.battleTimer -= dt;
      if (this.battleTimer <= 0) {
        this.battleTimer = 0.2 + Math.random() * 0.25;
        const strikeDir = new T.Vector3()
          .copy(this.walkNormal)
          .addScaledVector(lookHoriz, 0.45 + (Math.random() - 0.5) * 0.5)
          .addScaledVector(moveRight, (Math.random() - 0.5) * 0.6)
          .normalize();
        const impact = strikeDir.clone().multiplyScalar(SURFACE_R * 1.02);
        const skyOrigin = strikeDir.clone().multiplyScalar(SURFACE_R * 2.6).addScaledVector(lookHoriz, 24);
        if (this.beamList.length < 90) {
          this.beamList.push({
            a: skyOrigin,
            b: impact,
            t: 0,
            max: 0.35,
            c: new T.Color(Math.random() > 0.45 ? 0xfb7185 : 0x38bdf8),
          });
        }
        for (let k = 0; k < 10 && this.sparkList.length < 400; k++) {
          const sp = new T.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
            .normalize()
            .multiplyScalar(14 + Math.random() * 18);
          this.sparkList.push({
            p: impact.clone(),
            v: sp,
            life: 0.4 + Math.random() * 0.4,
            max: 0.8,
            size: 0.8 + Math.random() * 0.9,
            c: new T.Color(0xffa94d),
          });
        }
        if (!calm) this.shake = Math.min(0.6, this.shake + 0.16);
      }
      if (this.shake > 0.005 && !calm) {
        this.cam.position.addScaledVector(this.walkNormal, (Math.random() - 0.5) * this.shake * 0.7);
        this.shake *= Math.exp(-dt * 8);
      }
    }

    // Step battle beams & sparks
    let bIdx = 0;
    this.beamList = this.beamList.filter((bm) => {
      bm.t += dt;
      if (bm.t >= bm.max) return false;
      const d = bm.a.distanceTo(bm.b);
      if (d > 0.1 && bIdx < 94) {
        v1.copy(bm.b).sub(bm.a).divideScalar(d);
        q4.setFromUnitVectors(upY, v1);
        const w = 1 - bm.t / bm.max;
        m4.compose(bm.a, q4, v2.set(w, d, w));
        this.beams.setMatrixAt(bIdx, m4);
        this.beams.setColorAt(bIdx++, bm.c);
      }
      return true;
    });
    this.beams.count = bIdx;
    this.beams.instanceMatrix.needsUpdate = true;
    if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true;

    let sIdx = 0;
    this.sparkList = this.sparkList.filter((sp) => {
      sp.life -= dt;
      if (sp.life <= 0) return false;
      sp.p.addScaledVector(sp.v, dt);
      sp.v.multiplyScalar(1 - dt * 2.2);
      if (sIdx < 418) {
        m4.compose(sp.p, q4.identity(), v1.setScalar(Math.max(0.1, sp.size * (sp.life / sp.max))));
        this.sparks.setMatrixAt(sIdx, m4);
        this.sparks.setColorAt(sIdx++, sp.c);
      }
      return true;
    });
    this.sparks.count = sIdx;
    this.sparks.instanceMatrix.needsUpdate = true;
    if (this.sparks.instanceColor) this.sparks.instanceColor.needsUpdate = true;
  }

  /** Project live scanner labels for colony buildings, patrolling troopers, alien wildlife, and defense fighters. */
  getObjectLabels(ps: PlanetSim): { label: string; kind: 'poi' | 'troop' | 'ship' | 'wild'; x: number; y: number }[] {
    const out: { label: string; kind: 'poi' | 'troop' | 'ship' | 'wild'; x: number; y: number }[] = [];
    const proj = (pt: T.Vector3) => {
      v1.copy(pt).project(this.cam);
      return {
        x: (v1.x * 0.5 + 0.5) * innerWidth,
        y: (0.5 - v1.y * 0.5) * innerHeight,
        ok: v1.z > -1 && v1.z < 1,
      };
    };

    const pushLabel = (label: string, kind: 'poi' | 'troop' | 'ship' | 'wild', pt: T.Vector3) => {
      const p = proj(pt);
      if (p.ok && p.x > 20 && p.x < innerWidth - 20 && p.y > 40 && p.y < innerHeight - 105) {
        out.push({ label, kind, x: p.x, y: p.y });
      }
    };

    for (const poi of this.pois) {
      pushLabel(poi.label, 'poi', v2.copy(poi.dir).multiplyScalar(poi.height));
    }

    // Dynamically tag active upgrade buildings
    if (ps.extractor >= 1) {
      pushLabel(`Resource Extractor T${ps.extractor}`, 'poi', v2.copy(this.extractorDir).multiplyScalar(SURFACE_R + 7.5));
    }
    if (ps.shield >= 1) {
      pushLabel(`Aegis Shield Generator T${ps.shield}`, 'poi', v2.copy(this.shieldDir).multiplyScalar(SURFACE_R + 6.5));
    }
    if (ps.warpGate >= 1) {
      pushLabel('Warp Gate Megastructure', 'poi', v2.copy(this.warpDir).multiplyScalar(SURFACE_R + 9.2));
    }
    if (ps.shipyard >= 1) {
      const a = this.shipyardRing.rotation.y;
      const r = SURFACE_R * 1.52;
      pushLabel(`Orbital Shipyard T${ps.shipyard}`, 'poi', v2.set(Math.cos(-a) * r, 4.5, Math.sin(-a) * r));
    }

    if (ps.ships > 0) {
      const a = this.time * 0.16;
      pushLabel(
        `Trooper Patrol (${ps.ships})`,
        'troop',
        v2.set(Math.cos(a) * 0.56, 0.78, Math.sin(a) * 0.56).normalize().multiplyScalar(SURFACE_R + 3.8),
      );
      const sa = -this.time * 0.42;
      pushLabel(
        'Orbital Defense Wing',
        'ship',
        v2.set(Math.cos(sa) * SURFACE_R * 1.26, SURFACE_R * 0.38, Math.sin(sa) * SURFACE_R * 1.26),
      );
    }

    // Tag nearest visible per-planet ground & sky wildlife with their unique species names
    if (this.critters.length > 0 && this.faunaProfile) {
      const c0 = this.critters[0];
      pushLabel(`Fauna: ${this.faunaProfile.groundName}`, 'wild', v2.copy(c0.dir).multiplyScalar(SURFACE_R + 3.5));
    }
    if (this.flyers.length > 0 && this.faunaProfile) {
      const f0 = this.flyers[0];
      pushLabel(`Sky Fauna: ${this.faunaProfile.flyerName}`, 'wild', v2.copy(f0.dir).multiplyScalar(SURFACE_R * 1.16));
    }
    return out;
  }
}
