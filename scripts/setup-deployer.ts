// Generates a fresh Stellar Testnet deployer keypair, funds it via Friendbot,
// and writes credentials to gitignored `.stellar-deployer.env` + public address to `scripts/deployer-public.txt`.
import { Keypair, Horizon } from '@stellar/stellar-sdk';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(process.cwd(), '.stellar-deployer.env');
const pubPath = resolve(process.cwd(), 'scripts/deployer-public.txt');

let kp: Keypair;
if (existsSync(envPath)) {
  const txt = readFileSync(envPath, 'utf8');
  const m = txt.match(/DEPLOYER_SECRET=(S[A-Z0-9]{55})/);
  if (m) {
    kp = Keypair.fromSecret(m[1]);
    console.log(`Reusing existing deployer key: ${kp.publicKey()}`);
  } else {
    kp = Keypair.random();
  }
} else {
  kp = Keypair.random();
}

if (!existsSync(envPath)) {
  writeFileSync(
    envPath,
    `# GITIGNORED — Stellar Testnet deployer secret (NEVER commit this file!)\nDEPLOYER_PUBLIC=${kp.publicKey()}\nDEPLOYER_SECRET=${kp.secret()}\n`,
    { mode: 0o600 },
  );
}
writeFileSync(pubPath, kp.publicKey() + '\n');

const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
try {
  const acct = await horizon.loadAccount(kp.publicKey());
  const xlm = acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0';
  console.log(`Deployer already funded on Testnet: ${kp.publicKey()} (${xlm} XLM)`);
} catch {
  console.log(`Funding ${kp.publicKey()} via Stellar Testnet Friendbot...`);
  const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!resp.ok) throw new Error(`Friendbot returned HTTP ${resp.status}`);
  const acct = await horizon.loadAccount(kp.publicKey());
  const xlm = acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0';
  console.log(`Funded OK! Deployer: ${kp.publicKey()} (${xlm} XLM)`);
  console.log(`Explorer: https://stellar.expert/explorer/testnet/account/${kp.publicKey()}`);
}
