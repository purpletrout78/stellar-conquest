/** Shared game constants, biome rates, faction definitions, and upgrade costs. */

export type BiomeId = 0 | 1 | 2 | 3 | 4;
export type FactionId = 0 | 1 | 2 | 3 | 4; // 0 = Neutral Frontier, 1..4 = Empires
export type UpgradeKind = 0 | 1 | 2 | 3 | 4 | 5;
export type FleetMission = 0 | 1; // 0 = Conquer / Reinforce, 1 = Explore / Scout

export interface BiomeDef {
  id: BiomeId;
  name: string;
  short: string;
  tag: string;
  alloy: number;
  crystal: number;
  flux: number;
  shipsPer2L: number;
  defenseBonus: number;
  palette: {
    low: number;
    mid: number;
    high: number;
    peak: number;
    water: number;
    atmo: number;
    gem: number;
    skyTop: number;
    skyHorizon: number;
    ground: number;
    css: string;
  };
}

export const BIOMES: BiomeDef[] = [
  {
    id: 0,
    name: 'Terran Garden',
    short: 'Terran',
    tag: 'Balanced Colony',
    alloy: 6,
    crystal: 5,
    flux: 1,
    shipsPer2L: 2,
    defenseBonus: 0,
    palette: {
      low: 0x3b8f50,
      mid: 0x6ec458,
      high: 0xc2d684,
      peak: 0xf4f7fb,
      water: 0x187bb5,
      atmo: 0x5ccdff,
      gem: 0x7df0ff,
      skyTop: 0x1b5fa8,
      skyHorizon: 0x9ce2f8,
      ground: 0x4f9448,
      css: '#6ee7b7',
    },
  },
  {
    id: 1,
    name: 'Forge World',
    short: 'Forge',
    tag: 'Heavy Alloy & Fleet Output',
    alloy: 10,
    crystal: 3,
    flux: 1,
    shipsPer2L: 3,
    defenseBonus: 0,
    palette: {
      low: 0x6e2418,
      mid: 0xb84e2d,
      high: 0xe68a45,
      peak: 0xffd27d,
      water: 0xff4c1a,
      atmo: 0xff8a4c,
      gem: 0xffb74d,
      skyTop: 0x38110c,
      skyHorizon: 0xd95f2b,
      ground: 0x593126,
      css: '#fb923c',
    },
  },
  {
    id: 2,
    name: 'Aether Crystal',
    short: 'Crystal',
    tag: 'Rich Energy Crystals',
    alloy: 4,
    crystal: 10,
    flux: 2,
    shipsPer2L: 1,
    defenseBonus: 0,
    palette: {
      low: 0x432b85,
      mid: 0x7956c7,
      high: 0xb896f7,
      peak: 0xf3e8ff,
      water: 0x2648b0,
      atmo: 0xc084fc,
      gem: 0x67e8f9,
      skyTop: 0x1e0e47,
      skyHorizon: 0x8f66e0,
      ground: 0x463473,
      css: '#c084fc',
    },
  },
  {
    id: 3,
    name: 'Cryo Bastion',
    short: 'Cryo',
    tag: '+15% Armor & Flux',
    alloy: 5,
    crystal: 7,
    flux: 3,
    shipsPer2L: 2,
    defenseBonus: 15,
    palette: {
      low: 0x5283a3,
      mid: 0x97c5de,
      high: 0xd9eff7,
      peak: 0xffffff,
      water: 0x184f87,
      atmo: 0x7dd3fc,
      gem: 0xf472b6,
      skyTop: 0x102d4f,
      skyHorizon: 0xbce6fc,
      ground: 0xaad0e3,
      css: '#7dd3fc',
    },
  },
  {
    id: 4,
    name: 'Pulsar Relic',
    short: 'Relic',
    tag: 'Precursor Core · Victory Node',
    alloy: 14,
    crystal: 14,
    flux: 7,
    shipsPer2L: 4,
    defenseBonus: 10,
    palette: {
      low: 0x1f4f47,
      mid: 0x3ea38b,
      high: 0xe6c465,
      peak: 0xfff6cc,
      water: 0x14b8a6,
      atmo: 0xffd166,
      gem: 0xffe066,
      skyTop: 0x1c1438,
      skyHorizon: 0xe8b84f,
      ground: 0x326e62,
      css: '#ffd166',
    },
  },
];

export interface FactionDef {
  id: FactionId;
  name: string;
  short: string;
  color: string;
  hex: number;
  accent: number;
}

export const FACTIONS: FactionDef[] = [
  { id: 0, name: 'Unclaimed Frontier', short: 'Neutral', color: '#94a3b8', hex: 0x94a3b8, accent: 0xcbd5e1 },
  { id: 1, name: 'Solar Vanguard', short: 'Vanguard', color: '#38bdf8', hex: 0x38bdf8, accent: 0x7dd3fc },
  { id: 2, name: 'Aurelian Syndicate', short: 'Syndicate', color: '#fbbf24', hex: 0xfbbf24, accent: 0xfde68a },
  { id: 3, name: 'Crimson Corsairs', short: 'Corsairs', color: '#fb7185', hex: 0xfb7185, accent: 0xfda4af },
  { id: 4, name: 'Nebula Collective', short: 'Collective', color: '#a78bfa', hex: 0xa78bfa, accent: 0xc4b5fd },
];

export interface ActionDef {
  kind: UpgradeKind;
  key: string;
  name: string;
  desc: string;
  maxLvl: number;
}

export const ACTIONS: ActionDef[] = [
  { kind: 0, key: '1', name: 'Extractor', desc: '+45% Alloy & Crystal, +25% Flux/ledger', maxLvl: 3 },
  { kind: 1, key: '2', name: 'Shipyard', desc: '+1 Ship/ledger & +50 Garrison cap', maxLvl: 3 },
  { kind: 2, key: '3', name: 'Aegis Shield', desc: '+28% Defense & Orbital Laser battery', maxLvl: 3 },
  { kind: 3, key: '4', name: 'Warp Gate', desc: '-35% Fleet travel ledgers from here', maxLvl: 1 },
  { kind: 4, key: '5', name: 'Fleet Surge', desc: 'Commission +12 Ships immediately', maxLvl: 0 },
  { kind: 5, key: '6', name: 'Overdrive', desc: 'Spend Flux for +20 Elite Ships', maxLvl: 0 },
];

export const STATION_MAX_RANGE = 135;
export const STATION_COST = { alloy: 240, crystal: 180, flux: 55 } as const;

export function maxStationsForPlanets(ownedPlanets: number): number {
  return ownedPlanets <= 0 ? 0 : Math.min(6, Math.floor((ownedPlanets + 1) / 2));
}

export function upgradeCost(
  kind: UpgradeKind,
  currentLvl: number,
): { alloy: number; crystal: number; flux: number } {
  switch (kind) {
    case 0:
      if (currentLvl <= 0) return { alloy: 80, crystal: 50, flux: 0 };
      if (currentLvl === 1) return { alloy: 180, crystal: 115, flux: 15 };
      return { alloy: 340, crystal: 220, flux: 40 };
    case 1:
      if (currentLvl <= 0) return { alloy: 100, crystal: 65, flux: 0 };
      if (currentLvl === 1) return { alloy: 220, crystal: 145, flux: 20 };
      return { alloy: 420, crystal: 280, flux: 50 };
    case 2:
      if (currentLvl <= 0) return { alloy: 75, crystal: 105, flux: 0 };
      if (currentLvl === 1) return { alloy: 170, crystal: 230, flux: 15 };
      return { alloy: 320, crystal: 420, flux: 45 };
    case 3:
      return { alloy: 180, crystal: 210, flux: 55 };
    case 4:
      return { alloy: 110, crystal: 75, flux: 10 };
    case 5:
      return { alloy: 80, crystal: 80, flux: 70 };
  }
}

export const DEFAULT_LEDGER_SECONDS = 4.2;
export const DEFAULT_LEDGER_MS = 4_200;
export const RELIC_HOLD_LEDGERS = 12;
export const SUPREMACY_RATIO = 0.55; // Control >= 55% of worlds in the spiral galaxy

export const DIFFICULTIES = [
  { id: 0, name: 'Cadet', aiInterval: 4, aggression: 0.72, startBonus: 0 },
  { id: 1, name: 'Commander', aiInterval: 3, aggression: 1.0, startBonus: 4 },
  { id: 2, name: 'Admiral', aiInterval: 2, aggression: 1.25, startBonus: 10 },
] as const;
