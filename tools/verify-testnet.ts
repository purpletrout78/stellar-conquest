// CLI check verifying live Stellar Testnet Soroban RPC & deployed Stellar Conquest contract (`pnpm testnet:verify`).
import assert from 'node:assert/strict';
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

const RPC_URL = process.env.VITE_STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const CONTRACT_ID =
  process.env.VITE_STELLAR_CONTRACT_ID ||
  process.env.STELLAR_CONTRACT_ID ||
  'CAER37GSHOQSLGTX6KVJG24IFRUYWYW7N5I6W52ADRGNQDRQ72FMYQOD';
const DEPLOYER =
  process.env.STELLAR_DEPLOYER_ADDRESS ||
  'GBCJN7HMJDDAUABNSOVJDRKDK7MYR5XZM7EKI7JJG66THGHZTYRVB2RO';
const NETWORK_PASSPHRASE = process.env.VITE_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;

const server = new rpc.Server(RPC_URL);
const contract = new Contract(CONTRACT_ID);

async function simulateCall(source: Account, method: string, ...args: any[]): Promise<any> {
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const simRes = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(simRes)) {
    const errMsg = 'error' in simRes ? String(simRes.error) : 'Unknown Soroban simulation error';
    throw new Error(`Simulation of ${method}() failed: ${errMsg}`);
  }
  return simRes.result?.retval ? scValToNative(simRes.result.retval) : null;
}

async function main(): Promise<void> {
  // 1. Verify RPC is live and protocol version >= 22
  const latest = await server.getLatestLedger();
  const protocolVersion = Number(latest.protocolVersion);
  assert.ok(latest.sequence > 0, `Expected positive ledger sequence, got ${latest.sequence}`);
  assert.ok(
    Number.isFinite(protocolVersion) && protocolVersion >= 22,
    `Expected protocolVersion >= 22, got ${latest.protocolVersion}`,
  );
  console.log(`PASS Stellar Testnet RPC OK (${RPC_URL})`);
  console.log(`  Latest Ledger   : #${latest.sequence}`);
  console.log(`  Protocol Version: ${protocolVersion}`);
  console.log(`  Ledger ID       : ${latest.id}`);

  // 2. Load funded Testnet source account (gracefully falling back to synthetic sequence 0 for read-only simulation)
  let sourceAccount: Account;
  try {
    sourceAccount = await server.getAccount(DEPLOYER);
  } catch {
    console.warn(`  Note: Could not load account ${DEPLOYER} from RPC; using fallback simulation account.`);
    sourceAccount = new Account(DEPLOYER, '0');
  }

  // 3. Simulate get_galaxy() and assert 42 planets
  const galaxy = await simulateCall(sourceAccount, 'get_galaxy');
  assert.ok(galaxy && Array.isArray(galaxy.planets), 'get_galaxy() did not return a planets array');
  assert.equal(
    galaxy.planets.length,
    42,
    `Expected 42 planets from get_galaxy(), got ${galaxy.planets.length}`,
  );
  const fleets = Array.isArray(galaxy.fleets) ? galaxy.fleets : [];
  console.log(`PASS Contract get_galaxy() verified (${CONTRACT_ID})`);
  console.log(`  ledger          : ${Number(galaxy.ledger ?? latest.sequence)}`);
  console.log(`  total_battles   : ${Number(galaxy.total_battles ?? 0)}`);
  console.log(`  planets.length  : ${galaxy.planets.length}`);
  console.log(`  fleets.length   : ${fleets.length}`);
  console.log(`  protocol_version: ${protocolVersion}`);

  // 4. Verify AI Admiral Doctrine & $ASTRAL contract interfaces are live and callable
  const doctrine = await simulateCall(
    sourceAccount,
    'get_admiral_doctrine',
    new Address(DEPLOYER).toScVal(),
  );
  console.log(
    `PASS Contract get_admiral_doctrine() callable (active=${Boolean(doctrine?.active)})`,
  );

  const totalSupply = await simulateCall(sourceAccount, 'astral_total_supply');
  assert.ok(
    totalSupply !== null && totalSupply !== undefined,
    'astral_total_supply() returned empty result',
  );
  console.log(`PASS Contract astral_total_supply() callable (supply=${String(totalSupply)})`);

  console.log('ALL STELLAR TESTNET CONTRACT VERIFICATION CHECKS PASSED');
}

main().catch((err) => {
  console.error('FAIL Stellar Testnet verification failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
