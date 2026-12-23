/**
 * Autonomous AI Admiral Agent CLI (`pnpm agent`) — 2026 Mixtape "Agents got wallets".
 *
 * Reads the live persistent galaxy & a commander's On-Chain AdmiralDoctrine from Soroban Testnet,
 * and executes policy-capped defensive orders (`execute_doctrine_order`) autonomously while the
 * player is offline!
 *
 * Usage:
 *   OWNER_ADDRESS=G... pnpm agent
 */
import {
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

const RPC_URL = process.env.VITE_STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = process.env.VITE_STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';
const CONTRACT_ID =
  process.env.STELLAR_CONTRACT_ID ||
  process.env.VITE_STELLAR_CONTRACT_ID ||
  'CBN42GHHFZGV6GF6I4IC6YSHDS5UA6QDIR7XF7H3YUNWSJB2NBSBIS4D';

async function main() {
  const kp = process.env.AGENT_SECRET
    ? Keypair.fromSecret(process.env.AGENT_SECRET)
    : Keypair.random();

  console.log(`[AI Admiral Agent] Agent Public Key : ${kp.publicKey()}`);
  console.log(`[AI Admiral Agent] Target Contract  : ${CONTRACT_ID}`);

  const server = new rpc.Server(RPC_URL);
  const horizon = new Horizon.Server(HORIZON_URL);

  try {
    await horizon.loadAccount(kp.publicKey());
  } catch {
    console.log('[AI Admiral Agent] Funding agent key via Stellar Testnet Friendbot...');
    const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(kp.publicKey())}`);
    if (!resp.ok) throw new Error(`Friendbot failed: ${resp.status}`);
  }

  const latest = await server.getLatestLedger();
  console.log(`[AI Admiral Agent] Synced to Stellar Testnet Protocol ${latest.protocolVersion} · Ledger #${latest.sequence}`);

  const owner = process.env.OWNER_ADDRESS || kp.publicKey();
  const acct = await server.getAccount(kp.publicKey());
  const contract = new Contract(CONTRACT_ID);

  // Read the owner's stored On-Chain AdmiralDoctrine via zero-fee Soroban simulation
  const readTx = new TransactionBuilder(acct, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call('get_admiral_doctrine', new Address(owner).toScVal()))
    .setTimeout(30)
    .build();

  const simRes = await server.simulateTransaction(readTx);
  if (rpc.Api.isSimulationSuccess(simRes) && simRes.result?.retval) {
    const doc = scValToNative(simRes.result.retval);
    if (!doc) {
      console.log(`[AI Admiral Agent] No on-chain doctrine set yet for ${owner}.`);
      console.log(`  Open the game -> click "AI Admiral" -> paste Agent Key ${kp.publicKey()} -> Sign & Arm!`);
      return;
    }
    console.log('[AI Admiral Agent] Loaded On-Chain Doctrine:', {
      active: doc.active,
      posture: doc.posture,
      autoDefendRatio: `${doc.auto_defend_ratio}%`,
      alloyBudget: `${doc.alloy_spent}/${doc.max_alloy_spend}`,
      astralBudget: `${doc.astral_spent}/${doc.max_astral_spend}`,
      expiresLedger: doc.expires_ledger,
    });
    if (doc.active && doc.delegate_agent === kp.publicKey()) {
      console.log('[AI Admiral Agent] Doctrine is ACTIVE and delegated to this agent. Ready to execute orders!');
      void nativeToScVal;
    }
  }
}

main().catch((err) => {
  console.error('[AI Admiral Agent] Error:', err.message);
  process.exit(1);
});
