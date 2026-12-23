/**
 * Generates and funds a fresh Stellar Testnet Keeper keypair for the
 * Cloud 24/7 On-Chain Neural Admiral (`api/admiral-keeper.ts`).
 *
 * Usage:
 *   pnpm keeper:setup
 */
import { Keypair } from '@stellar/stellar-sdk';

async function main() {
  const kp = Keypair.random();
  const pub = kp.publicKey();
  const sec = kp.secret();

  console.log('\nGenerated fresh Stellar Testnet Keeper keypair!');
  console.log('Funding via Stellar Testnet Friendbot...');

  try {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pub)}`);
    if (res.ok) {
      console.log('Funded with 10,000 Testnet XLM via Friendbot!');
    } else {
      console.log(`Friendbot returned HTTP ${res.status} (the Vercel keeper will auto-fund on first run).`);
    }
  } catch {
    console.log('Could not reach Friendbot offline (the Vercel keeper will auto-fund on first run).');
  }

  console.log('\nAdd these Environment Variables in Vercel Project Settings (or local .env):\n');
  console.log(`VITE_KEEPER_PUBLIC_KEY=${pub}`);
  console.log(`KEEPER_SECRET=${sec}`);
  console.log('\nExplorer: https://stellar.expert/explorer/testnet/account/' + pub + '\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
