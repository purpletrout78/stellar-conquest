// Initializes the deployed Stellar Conquest Soroban contract with all 42 orbiting planets across 16 suns.
import { execFileSync } from 'node:child_process';
import { buildGalaxyLayout } from '../src/galaxy';

const [contractId, identity = 'conquest-deployer', network = 'testnet'] = process.argv.slice(2);
if (!contractId) {
  console.error('Usage: vite-node scripts/init-galaxy.ts <CONTRACT_ID> [IDENTITY] [NETWORK]');
  process.exit(1);
}

const stellarBin = '/home/henrique/.cargo/bin/stellar';
const admin = execFileSync(stellarBin, ['keys', 'address', identity], { encoding: 'utf8' }).trim();
const layout = buildGalaxyLayout(2026);
const planets = layout.planets.map((p) => ({
  id: p.id,
  x: Math.round(p.x),
  z: Math.round(p.z),
  biome: p.biome,
  neutral_ships: p.neutralShips,
  richness: p.richness,
}));

console.log(`Calling init_galaxy on ${contractId} with ${planets.length} planets across ${layout.systems.length} star systems...`);
execFileSync(
  stellarBin,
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
