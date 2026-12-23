#!/usr/bin/env node
// Generates the exact 48-planet spiral galaxy initial payload and invokes `init_galaxy` via Stellar CLI.
import { execFileSync } from 'node:child_process';
import { buildGalaxy } from '../src/galaxy.ts';

const [contractId, identity = 'conquest-deployer', network = 'testnet'] = process.argv.slice(2);
if (!contractId) {
  console.error('Usage: node scripts/init-galaxy.mjs <CONTRACT_ID> [IDENTITY] [NETWORK]');
  process.exit(1);
}

const admin = execFileSync('stellar', ['keys', 'address', identity], { encoding: 'utf8' }).trim();
const planets = buildGalaxy(2026).map((p) => ({
  id: p.id,
  x: p.x,
  z: p.z,
  biome: p.biome,
  neutral_ships: p.neutralShips,
  richness: p.richness,
}));

console.log(`Invoking init_galaxy on ${contractId} with ${planets.length} spiral-galaxy worlds...`);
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
