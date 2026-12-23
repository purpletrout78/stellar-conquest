/** Shared game constants, biome rates, faction definitions, and upgrade costs. */

export type BiomeId = 0 | 1 | 2 | 3 | 4;
export type FactionId = 0 | 1 | 2 | 3 | 4; // 0 = Neutral Frontier, 1..4 = Empires
export type UpgradeKind = 0 | 1 | 2 | 3 | 4 | 5;

export interface BiomeDef {
  id: BiomeId;
  name: string;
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
    css: string;
  };
}

export const BIOMES: BiomeDef[] = [
  {
    id: 0,
    name: 'Terran Garden',
    tag: 'Balanced Colony',
    alloy: 6,
    crystal: 5,
    flux: 1,
    shipsPer2L: 2,
    defenseBonus: 0,
    palette: {
      low: 0x4d9a5a,
      mid: 0x7bc255,
      high: 0xc2d684,
      peak: 0xf1f5f9,
      water: 0x1d82b8,
      atmo: 0x64d2ff,
      gem: 0x7df0ff,
      css: '#6ee7b7',
    },
  },
  {
    id: 1,
    name: 'Forge World',
    tag: 'Heavy Alloy & Fleet Output',
    alloy: 10,
    crystal: 3,
    flux: 1,
    shipsPer2L: 3,
    defenseBonus: 0,
    palette: {
      low: 0x7a2b1e,
      mid: 0xb84e2d,
      high: 0xe68a45,
      peak: 0xffd27d,
      water: 0xff541f,
      atmo: 0xff8a4c,
      gem: 0xffb74d,
      css: '#fb923c',
    },
  },
  {
    id: 2,
    name: 'Aether Crystal',
    tag: 'Rich Energy Crystals',
    alloy: 4,
    crystal: 10,
    flux: 2,
    shipsPer2L: 1,
    defenseBonus: 0,
    palette: {
      low: 0x4c358f,
      mid: 0x7956c7,
      high: 0xb896f7,
      peak: 0xf3e8ff,
      water: 0x2c4fb8,
      atmo: 0xc084fc,
      gem: 0x67e8f9,
      css: '#c084fc',
    },
  },
  {
    id: 3,
    name: 'Cryo Bastion',
    tag: '+15% Natural Armor & Flux',
    alloy: 5,
    crystal: 7,
    flux: 3,
    shipsPer2L: 2,
    defenseBonus: 15,
    palette: {
      low: 0x5c8ead,
      mid: 0x97c5de,
      high: 0xd9eff7,
      peak: 0xffffff,
      water: 0x1e568f,
      atmo: 0x7dd3fc,
      gem: 0xf472b6,
      css: '#7dd3fc',
    },
  },
  {
    id: 4,
    name: 'Pulsar Relic',
    tag: 'Precursor Core · Victory Node',
    alloy: 12,
    crystal: 12,
    flux: 6,
    shipsPer2L: 4,
    defenseBonus: 10,
    palette: {
      low: 0x29524a,
      mid: 0x3ea38b,
      high: 0xe6c465,
      peak: 0xfff6cc,
      water: 0x14b8a6,
      atmo: 0xffd166,
      gem: 0xffe066,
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
  maxLvl: number; // 0 = repeatable action
}

export const ACTIONS: ActionDef[] = [
  { kind: 0, key: '1', name: 'Extractor', desc: '+45% Alloy & Crystal, +25% Flux/ledger', maxLvl: 3 },
  { kind: 1, key: '2', name: 'Shipyard', desc: '+1 Ship/ledger & +45 Garrison cap', maxLvl: 3 },
  { kind: 2, key: '3', name: 'Aegis Shield', desc: '+28% Defense & Orbital Laser battery', maxLvl: 3 },
  { kind: 3, key: '4', name: 'Warp Gate', desc: '-35% Fleet travel ledgers from here', maxLvl: 1 },
  { kind: 4, key: '5', name: 'Fleet Surge', desc: 'Commission +12 Ships immediately', maxLvl: 0 },
  { kind: 5, key: '6', name: 'Astral Overdrive', desc: 'Spend Flux for +20 Elite Ships', maxLvl: 0 },
];

export function upgradeCost(
  kind: UpgradeKind,
  currentLvl: number,
): { alloy: number; crystal: number; flux: number } {
  const next = currentLvl + 1;
  switch (kind) {
    case 0:
      return { alloy: 35 * next, crystal: 20 * next, flux: 0 };
    case 1:
      return { alloy: 45 * next, crystal: 25 * next, flux: 0 };
    case 2:
      return { alloy: 30 * next, crystal: 45 * next, flux: 0 };
    case 3:
      return { alloy: 60, crystal: 70, flux: 15 };
    case 4:
      return { alloy: 40, crystal: 25, flux: 0 };
    case 5:
      return { alloy: 20, crystal: 20, flux: 30 };
  }
}

export const DEFAULT_LEDGER_SECONDS = 4.0; // Stellar ~4s ledger cadence
export const RELIC_HOLD_LEDGERS = 12; // Hold all 3 central Pulsar Relics for 12 ledgers to win
export const SUPREMACY_RATIO = 0.67; // Control >= 12 of 18 planets to win by supremacy

export const DIFFICULTIES = [
  { id: 0, name: 'Cadet', aiInterval: 3, aggression: 0.72, startBonus: 0 },
  { id: 1, name: 'Commander', aiInterval: 2, aggression: 1.0, startBonus: 4 },
  { id: 2, name: 'Admiral', aiInterval: 1, aggression: 1.25, startBonus: 10 },
] as const;
