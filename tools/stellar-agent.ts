/**
 * On-Chain Soroban Neural Admiral CLI (`pnpm agent`).
 *
 * Cranks the On-Chain Soroban Integer Neural Network Admiral (`8->8->4` fixed-point MLP)
 * via `preview_neural_admiral(owner)` and `execute_neural_admiral_turn(agent, owner)`.
 * Zero external LLM API keys are needed — all inference and guardrails execute
 * deterministically inside Soroban WASM.
 *
 * Usage:
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent              # Single evaluation
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --watch   # Continuous autonomous loop (every 12s)
 */
import {
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

const RPC_URL = process.env.VITE_STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = process.env.VITE_STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';
const CONTRACT_ID =
  process.env.STELLAR_CONTRACT_ID ||
  process.env.VITE_STELLAR_CONTRACT_ID ||
  'CCXF36D34EXDTCH5GAZZTCKEVS2XXRPENVGSEP5Q7IRHR6LBJB4X5S3R';

const WATCH_MODE = process.argv.includes('--watch');
const POLL_MS = 12_000;
const POSTURES = ['Defensive', 'Expansionist', 'Relic Hunter', 'Aggressive Raider'];

function formatPreview(val: unknown): string {
  if (val === null || val === undefined) return 'unavailable';
  if (typeof val === 'number' || typeof val === 'bigint') return String(val);
  try {
    return JSON.stringify(val, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return String(val);
  }
}

function extractNeuralCode(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'bigint') return Number(val);
  if (Array.isArray(val) && val.length > 0) return extractNeuralCode(val[0]);
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    for (const key of ['action', 'action_kind', 'choice', 'result', 'decision']) {
      if (key in obj) return extractNeuralCode(obj[key]);
    }
  }
  return null;
}

async function readContract(server: rpc.Server, account: any, contract: Contract, fn: string, args: any[] = []) {
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(fn, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim) && sim.result?.retval) {
    return scValToNative(sim.result.retval);
  }
  return null;
}

async function submitNeuralAdmiralTurn(
  server: rpc.Server,
  kp: Keypair,
  contract: Contract,
  owner: string,
): Promise<{ hash: string; ledger: number; result: number } | { hold: true; result: number }> {
  const acct = await server.getAccount(kp.publicKey());
  const built = new TransactionBuilder(acct, {
    fee: '10000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        'execute_neural_admiral_turn',
        new Address(kp.publicKey()).toScVal(),
        new Address(owner).toScVal(),
      ),
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(built);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Simulation rejected: ${(sim as any).error || 'unknown error'}`);
  }

  const simResult = sim.result?.retval ? Number(scValToNative(sim.result.retval)) : 0;
  if (!Number.isFinite(simResult) || simResult <= 0) {
    return { hold: true, result: 0 };
  }

  const assembled = rpc.assembleTransaction(built, sim).build();
  assembled.sign(kp);
  const sent = await server.sendTransaction(assembled);
  if (sent.status === 'ERROR') throw new Error('Soroban RPC rejected transaction');

  for (let i = 0; i < 16; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    const check = await server.getTransaction(sent.hash);
    if (check.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: check.ledger, result: simResult };
    }
    if (check.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed on ledger: ${sent.hash}`);
    }
  }
  return { hash: sent.hash, ledger: 0, result: simResult };
}

async function evaluateOnce(server: rpc.Server, kp: Keypair, contract: Contract, owner: string): Promise<void> {
  const latest = await server.getLatestLedger();
  const acct = await server.getAccount(kp.publicKey());

  const doc = await readContract(server, acct, contract, 'get_admiral_doctrine', [
    new Address(owner).toScVal(),
  ]);
  if (!doc) {
    console.log(`[L#${latest.sequence}] No on-chain doctrine set yet for ${owner}.`);
    console.log(`  Open the game -> click "AI Admiral" -> paste Agent Key ${kp.publicKey()} -> Sign & Arm!`);
    return;
  }

  const posture = Number(doc.posture || 0);
  const postureName = POSTURES[posture] || 'Defensive';
  const ratio = Math.max(25, Math.min(75, Number(doc.auto_defend_ratio || 50)));
  const rawMaxShips = doc.max_ships_spend ?? doc.max_ship_spend ?? doc.max_ships_dispatch;
  const rawSpentShips = doc.ships_spent ?? doc.ship_spent ?? doc.ships_dispatched ?? 0;
  const shipsCapStr =
    rawMaxShips !== undefined && rawMaxShips !== null ? ` · Ships ${rawSpentShips}/${rawMaxShips}` : '';

  console.log(
    `[L#${latest.sequence}] Doctrine: ${doc.active ? 'ACTIVE' : 'STANDBY'} · ${postureName} · Cap ${ratio}% · Alloy ${doc.alloy_spent}/${doc.max_alloy_spend} · $ASTRAL ${doc.astral_spent}/${doc.max_astral_spend}${shipsCapStr} · Exp L#${doc.expires_ledger}`,
  );

  if (!doc.active) {
    console.log('[On-Chain Soroban Neural Admiral] Doctrine is paused. Standing down.');
    return;
  }
  if (doc.delegate_agent !== kp.publicKey()) {
    console.log(
      `[On-Chain Soroban Neural Admiral] Delegated agent is ${doc.delegate_agent}, not this key. Pass matching AGENT_SECRET.`,
    );
    return;
  }
  if (Number(doc.expires_ledger) > 0 && latest.sequence > Number(doc.expires_ledger)) {
    console.log('[On-Chain Soroban Neural Admiral] Doctrine expired on-chain. Re-arm from UI.');
    return;
  }

  const preview = await readContract(server, acct, contract, 'preview_neural_admiral', [
    new Address(owner).toScVal(),
  ]).catch(() => null);
  console.log(`[On-Chain Soroban Neural Admiral] Neural Score / Preview (${postureName}): ${formatPreview(preview)}`);

  const previewCode = extractNeuralCode(preview);
  if (previewCode !== null && previewCode <= 0) {
    console.log(`[On-Chain Soroban Neural Admiral] Decision: HOLD (score=${previewCode}) — no TX submitted.`);
    return;
  }

  const res = await submitNeuralAdmiralTurn(server, kp, contract, owner);
  if ('hold' in res) {
    console.log('[On-Chain Soroban Neural Admiral] Decision: HOLD (result=0) — no TX submitted.');
    return;
  }

  console.log(
    `[On-Chain Soroban Neural Admiral] CONFIRMED Turn TX (result=${res.result}): https://stellar.expert/explorer/testnet/tx/${res.hash}`,
  );
}

async function main() {
  const kp = process.env.AGENT_SECRET ? Keypair.fromSecret(process.env.AGENT_SECRET) : Keypair.random();

  console.log(`[On-Chain Soroban Neural Admiral] Agent Public Key : ${kp.publicKey()}`);
  console.log(`[On-Chain Soroban Neural Admiral] Target Contract  : ${CONTRACT_ID}`);
  console.log(`[On-Chain Soroban Neural Admiral] Brain            : 8->8->4 Integer MLP inside Soroban WASM (0 external API keys)`);
  console.log(`[On-Chain Soroban Neural Admiral] Mode             : ${WATCH_MODE ? 'CONTINUOUS WATCH (--watch)' : 'SINGLE-SHOT'}`);

  const server = new rpc.Server(RPC_URL);
  const horizon = new Horizon.Server(HORIZON_URL);

  try {
    await horizon.loadAccount(kp.publicKey());
  } catch {
    console.log('[On-Chain Soroban Neural Admiral] Funding agent key via Stellar Testnet Friendbot...');
    const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(kp.publicKey())}`);
    if (!resp.ok) throw new Error(`Friendbot failed: ${resp.status}`);
  }

  const owner = process.env.OWNER_ADDRESS || kp.publicKey();
  const contract = new Contract(CONTRACT_ID);

  if (WATCH_MODE) {
    console.log(`[On-Chain Soroban Neural Admiral] Polling Stellar Testnet every ${POLL_MS / 1000}s for ${owner} (Ctrl+C to stop)...`);
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        await evaluateOnce(server, kp, contract, owner);
      } catch (err: any) {
        console.error(`[On-Chain Soroban Neural Admiral] Cycle error: ${err?.message || err}`);
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } else {
    await evaluateOnce(server, kp, contract, owner);
  }
}

main().catch((err) => {
  console.error('[On-Chain Soroban Neural Admiral] Error:', err.message);
  process.exit(1);
});
