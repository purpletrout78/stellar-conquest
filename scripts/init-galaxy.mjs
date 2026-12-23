#!/usr/bin/env node
// Generates the deterministic 18-planet galaxy initial payload and invokes `init_galaxy` via Stellar CLI.
import { execFileSync } from 'node:child_process';

const [contractId, identity = 'conquest-deployer', network = 'testnet'] = process.argv.slice(2);
if (!contractId) {
  console.error('Usage: node scripts/init-galaxy.mjs <CONTRACT_ID> [IDENTITY] [NETWORK]');
  process.exit(1);
}

const admin = execFileSync('stellar', ['keys', 'address', identity], { encoding: 'utf8' }).trim();

// 18 balanced planets in 3 concentric orbital rings (matching src/galaxy.ts layout for seed 2026)
const planets = [
  // Inner Pulsar Relic Ring (3 high-value worlds)
  { id: 0, biome: 4, neutral_ships: 24, x: 42, z: 0 },
  { id: 1, biome: 4, neutral_ships: 24, x: -21, z: 36 },
  { id: 2, biome: 4, neutral_ships: 24, x: -21, z: -36 },
  // Mid Resource Ring (7 worlds)
  { id: 3, biome: 1, neutral_ships: 14, x: 96, z: 18 },
  { id: 4, biome: 2, neutral_ships: 14, x: 52, z: 84 },
  { id: 5, biome: 3, neutral_ships: 15, x: -28, z: 95 },
  { id: 6, biome: 1, neutral_ships: 14, x: -92, z: 40 },
  { id: 7, biome: 2, neutral_ships: 14, x: -88, z: -48 },
  { id: 8, biome: 0, neutral_ships: 12, x: -18, z: -98 },
  { id: 9, biome: 3, neutral_ships: 15, x: 64, z: -76 },
  // Outer Homeworld & Frontier Ring (8 worlds)
  { id: 10, biome: 0, neutral_ships: 10, x: 162, z: 0 },
  { id: 11, biome: 1, neutral_ships: 12, x: 114, z: 114 },
  { id: 12, biome: 0, neutral_ships: 10, x: 0, z: 162 },
  { id: 13, biome: 2, neutral_ships: 12, x: -114, z: 114 },
  { id: 14, biome: 0, neutral_ships: 10, x: -162, z: 0 },
  { id: 15, biome: 3, neutral_ships: 12, x: -114, z: -114 },
  { id: 16, biome: 0, neutral_ships: 10, x: 0, z: -162 },
  { id: 17, biome: 2, neutral_ships: 12, x: 114, z: -114 },
];

console.log(`Invoking init_galaxy on ${contractId} with ${planets.length} worlds...`);
execFileSync(
  'stellar',
  [
    'contract',
    'invoke',
    '--id',
    contractId,
    '--source',
    identity,
    '--network',
    network,
    '--',
    'init_galaxy',
    '--admin',
    admin,
    '--seed',
    '2026',
    '--inits',
    JSON.stringify(planets),
  ],
  { stdio: 'inherit' },
);
