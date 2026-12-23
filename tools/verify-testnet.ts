// Quick CLI check verifying live Stellar Testnet Soroban RPC connectivity (`pnpm testnet:verify`).
import { rpc } from '@stellar/stellar-sdk';

const url = process.env.VITE_STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const server = new rpc.Server(url);

const ledger = await server.getLatestLedger();
console.log(`Stellar Testnet RPC OK (${url})`);
console.log(`  Latest Ledger   : #${ledger.sequence}`);
console.log(`  Protocol Version: ${ledger.protocolVersion}`);
console.log(`  Ledger ID       : ${ledger.id}`);
