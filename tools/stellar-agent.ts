/**
 * Autonomous AI Agent Commander CLI (`pnpm agent`) — 2026 Mixtape "Agents got wallets".
 *
 * Generates or loads a Stellar Testnet Keypair, funds it via Friendbot, polls live Stellar
 * Testnet ledgers via Soroban RPC, and dispatches tactical fleet orders on-chain.
 *
 * Usage:
 *   STELLAR_CONTRACT_ID=C... pnpm agent
 */
import {
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from '@stellar/stellar-sdk';

const RPC_URL = process.env.VITE_STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = process.env.VITE_STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';
const CONTRACT_ID = process.env.STELLAR_CONTRACT_ID || process.env.VITE_STELLAR_CONTRACT_ID || '';

async function main() {
  const kp = process.env.AGENT_SECRET
    ? Keypair.fromSecret(process.env.AGENT_SECRET)
    : Keypair.random();

  console.log(`[Stellar Agent] Commander Public Key: ${kp.publicKey()}`);
  const server = new rpc.Server(RPC_URL);
  const horizon = new Horizon.Server(HORIZON_URL);

  // Ensure Testnet funding via Friendbot
  try {
    await horizon.loadAccount(kp.publicKey());
    console.log('[Stellar Agent] Account already funded on Testnet.');
  } catch {
    console.log('[Stellar Agent] Funding autonomous agent via Stellar Testnet Friendbot...');
    const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(kp.publicKey())}`);
    if (!resp.ok) throw new Error(`Friendbot failed: ${resp.status}`);
    console.log('[Stellar Agent] Funded 10,000 Testnet XLM!');
  }

  const latest = await server.getLatestLedger();
  console.log(`[Stellar Agent] Synced to Stellar Testnet Ledger #${latest.sequence}`);

  if (CONTRACT_ID) {
    console.log(`[Stellar Agent] Joining Soroban contract ${CONTRACT_ID} as Faction #4...`);
    const acct = await server.getAccount(kp.publicKey());
    const contract = new Contract(CONTRACT_ID);
    const tx = new TransactionBuilder(acct, {
      fee: '10000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        contract.call(
          'join_galaxy',
          new Address(kp.publicKey()).toScVal(),
          new Address(kp.publicKey()).toScVal(),
          nativeToScVal(4, { type: 'u32' }),
          nativeToScVal(16, { type: 'u32' }),
        ),
      )
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) {
      throw new Error(`Simulation failed: ${JSON.stringify(sim)}`);
    }
    const assembled = rpc.assembleTransaction(tx, sim).build();
    assembled.sign(kp);
    const sent = await server.sendTransaction(assembled);
    console.log(`[Stellar Agent] Submitted on-chain join_galaxy tx: https://stellar.expert/explorer/testnet/tx/${sent.hash}`);
  } else {
    console.log('[Stellar Agent] No STELLAR_CONTRACT_ID set — anchoring autonomous heartbeat on Stellar Testnet...');
    const acct = await horizon.loadAccount(kp.publicKey());
    const tx = new TransactionBuilder(acct, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.manageData({
          name: 'sc_agent_ready',
          value: `L${latest.sequence}:F4`,
        }),
      )
      .addMemo(Memo.text(`SC:AGENT:L${latest.sequence}`))
      .setTimeout(30)
      .build();
    tx.sign(kp);
    const res = await horizon.submitTransaction(tx);
    console.log(`[Stellar Agent] Verified Testnet TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
  }
}

main().catch((err) => {
  console.error('[Stellar Agent] Error:', err.message);
  process.exit(1);
});
