/**
 * Vercel Serverless Cloud 24/7 AI Admiral Keeper (`/api/admiral-keeper`).
 *
 * Cranks the On-Chain Soroban Integer Neural Network Admiral (`8->8->4` fixed-point MLP)
 * for active `AdmiralDoctrine` policies delegated to this keeper's Stellar Testnet keypair
 * (`KEEPER_SECRET` / `VITE_KEEPER_PUBLIC_KEY`). Zero external LLM API keys are needed:
 * all tactical inference runs deterministically inside Soroban WASM via
 * `preview_neural_admiral(owner)` and `execute_neural_admiral_turn(keeper, owner)`.
 */
import {
  Account,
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

export const maxDuration = 60;

const RPC_URL =
  process.env.VITE_STELLAR_RPC_URL ||
  process.env.STELLAR_RPC_URL ||
  'https://soroban-testnet.stellar.org';
const HORIZON_URL =
  process.env.VITE_STELLAR_HORIZON_URL ||
  process.env.STELLAR_HORIZON_URL ||
  'https://horizon-testnet.stellar.org';
const CONTRACT_ID =
  process.env.VITE_STELLAR_CONTRACT_ID ||
  process.env.STELLAR_CONTRACT_ID ||
  'CCXF36D34EXDTCH5GAZZTCKEVS2XXRPENVGSEP5Q7IRHR6LBJB4X5S3R';
const NETWORK_PASSPHRASE =
  process.env.VITE_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;

const MAX_COMMANDERS_PER_CYCLE = 12;
const CYCLE_BUDGET_MS = 45_000;

interface ExecutedOrderSummary {
  owner: string;
  txHash: string;
  url: string;
  result: number;
  action: string;
}

function sendJson(res: any, statusCode: number, payload: Record<string, unknown>): void {
  if (typeof res?.setHeader === 'function') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
  }
  if (typeof res?.status === 'function') {
    res.status(statusCode).json(payload);
    return;
  }
  if (res) {
    res.statusCode = statusCode;
    if (typeof res.end === 'function') {
      res.end(JSON.stringify(payload));
    }
  }
}

function explorerTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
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

async function readContract(
  server: rpc.Server,
  baseAccount: Account,
  contract: Contract,
  fn: string,
  args: any[] = [],
): Promise<any> {
  const simAccount = new Account(baseAccount.accountId(), baseAccount.sequenceNumber());
  const tx = new TransactionBuilder(simAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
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

async function simulateAndSubmitNeuralTurn(
  server: rpc.Server,
  kp: Keypair,
  contract: Contract,
  owner: string,
): Promise<{ hash: string; ledger: number; result: number } | null> {
  const acct = await server.getAccount(kp.publicKey());
  const built = new TransactionBuilder(acct, {
    fee: '10000',
    networkPassphrase: NETWORK_PASSPHRASE,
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
    return null;
  }

  const simResult = sim.result?.retval ? Number(scValToNative(sim.result.retval)) : 0;
  if (!Number.isFinite(simResult) || simResult <= 0) {
    return null;
  }

  const assembled = rpc.assembleTransaction(built, sim).build();
  assembled.sign(kp);
  const sent = await server.sendTransaction(assembled);
  if (sent.status === 'ERROR') {
    throw new Error('Soroban RPC rejected transaction');
  }

  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 900));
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

export default async function handler(req: any, res: any): Promise<void> {
  if (req?.method && req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const keeperSecret = (process.env.KEEPER_SECRET || '').trim();
  if (!keeperSecret) {
    sendJson(res, 200, {
      ok: false,
      configured: false,
      message: 'Set KEEPER_SECRET in Vercel env vars to enable Cloud 24/7 AI Admiral.',
    });
    return;
  }

  let kp: Keypair;
  try {
    kp = Keypair.fromSecret(keeperSecret);
  } catch {
    sendJson(res, 200, {
      ok: false,
      configured: false,
      message: 'Set KEEPER_SECRET in Vercel env vars to enable Cloud 24/7 AI Admiral.',
    });
    return;
  }

  const startedAt = Date.now();
  const keeperPub = kp.publicKey();

  try {
    const server = new rpc.Server(RPC_URL);
    const horizon = new Horizon.Server(HORIZON_URL);

    // Ensure keeper account exists & is funded on Stellar Testnet
    let keeperAccount = await server.getAccount(keeperPub).catch(() => null);
    if (!keeperAccount) {
      const existsOnHorizon = await horizon
        .loadAccount(keeperPub)
        .then(() => true)
        .catch(() => false);
      if (!existsOnHorizon) {
        const fb = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(keeperPub)}`);
        if (!fb.ok) {
          throw new Error(`Friendbot auto-funding failed (HTTP ${fb.status})`);
        }
      }
      keeperAccount = await server.getAccount(keeperPub);
    }

    const latest = await server.getLatestLedger();
    const latestLedger = latest.sequence;
    const contract = new Contract(CONTRACT_ID);

    const galaxy = await readContract(server, keeperAccount, contract, 'get_galaxy');
    const planets: any[] = Array.isArray(galaxy?.planets) ? galaxy.planets : [];

    // Collect up to 12 unique planet-owning commanders per invocation
    const commanders: string[] = [];
    const seen = new Set<string>();
    for (const p of planets) {
      const owner = typeof p?.owner === 'string' ? p.owner : '';
      if (owner.startsWith('G') && !seen.has(owner)) {
        seen.add(owner);
        commanders.push(owner);
        if (commanders.length >= MAX_COMMANDERS_PER_CYCLE) break;
      }
    }

    const doctrines = await Promise.all(
      commanders.map((owner) =>
        readContract(server, keeperAccount!, contract, 'get_admiral_doctrine', [
          new Address(owner).toScVal(),
        ]).catch(() => null),
      ),
    );

    const executed: ExecutedOrderSummary[] = [];
    let evaluated = 0;

    for (let i = 0; i < commanders.length; i++) {
      if (Date.now() - startedAt > CYCLE_BUDGET_MS) break;

      const owner = commanders[i];
      const doc = doctrines[i];
      evaluated++;

      if (
        !doc ||
        !doc.active ||
        doc.delegate_agent !== keeperPub ||
        latestLedger > Number(doc.expires_ledger || 0)
      ) {
        continue;
      }

      try {
        // Preview on-chain neural decision first; skip if it explicitly returns Hold (0)
        const preview = await readContract(server, keeperAccount, contract, 'preview_neural_admiral', [
          new Address(owner).toScVal(),
        ]).catch(() => null);
        const previewCode = extractNeuralCode(preview);
        if (previewCode !== null && previewCode <= 0) {
          continue;
        }

        const tx = await simulateAndSubmitNeuralTurn(server, kp, contract, owner);
        if (tx) {
          executed.push({
            owner,
            txHash: tx.hash,
            url: explorerTxUrl(tx.hash),
            result: tx.result,
            action: `On-Chain Neural Admiral Turn (#${tx.result})`,
          });
        }
      } catch {
        // Ignore individual commander failure so remaining commanders are still served
      }
    }

    sendJson(res, 200, {
      ok: true,
      keeper: keeperPub,
      ledger: latestLedger,
      evaluated,
      executed,
    });
  } catch (err: any) {
    sendJson(res, 200, {
      ok: false,
      keeper: keeperPub,
      error: err?.message || 'Cloud keeper evaluation error',
    });
  }
}
