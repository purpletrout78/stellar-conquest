/**
 * Autonomous AI Admiral Agent CLI (`pnpm agent`) — 2026 Mixtape "Agents got wallets".
 *
 * Reads the live persistent galaxy & a commander's On-Chain AdmiralDoctrine from Soroban Testnet,
 * detects threatened worlds (or runs a safe policy-capped upgrade in `--demo` mode), and submits
 * real `execute_doctrine_order` transactions on Stellar Testnet strictly within contract-enforced caps!
 *
 * Usage:
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --demo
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
  'CDSHKWIN4ESQ4I2VEK2Z23NIC3FTKKV46HZ5QHEVWJKC3CYFKPCPZHA3';

const DEMO_MODE = process.argv.includes('--demo');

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

async function submitOrder(
  server: rpc.Server,
  kp: Keypair,
  contract: Contract,
  owner: string,
  actionKind: number,
  fromPlanet: number,
  toPlanet: number,
  ships: number,
) {
  const acct = await server.getAccount(kp.publicKey());
  const built = new TransactionBuilder(acct, {
    fee: '10000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        'execute_doctrine_order',
        new Address(kp.publicKey()).toScVal(),
        new Address(owner).toScVal(),
        nativeToScVal(actionKind, { type: 'u32' }),
        nativeToScVal(fromPlanet, { type: 'u32' }),
        nativeToScVal(toPlanet, { type: 'u32' }),
        nativeToScVal(ships, { type: 'u32' }),
      ),
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(built);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Simulation rejected: ${(sim as any).error || 'unknown error'}`);
  }
  const assembled = rpc.assembleTransaction(built, sim).build();
  assembled.sign(kp);
  const sent = await server.sendTransaction(assembled);
  if (sent.status === 'ERROR') throw new Error('Soroban RPC rejected transaction');

  for (let i = 0; i < 16; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    const check = await server.getTransaction(sent.hash);
    if (check.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: check.ledger };
    }
    if (check.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed on ledger: ${sent.hash}`);
    }
  }
  return { hash: sent.hash, ledger: 0 };
}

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

  const doc = await readContract(server, acct, contract, 'get_admiral_doctrine', [
    new Address(owner).toScVal(),
  ]);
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

  if (!doc.active) {
    console.log('[AI Admiral Agent] Doctrine is paused. Standing down.');
    return;
  }
  if (doc.delegate_agent !== kp.publicKey()) {
    console.log(`[AI Admiral Agent] Delegated agent is ${doc.delegate_agent}, not this key. Pass matching AGENT_SECRET.`);
    return;
  }
  if (Number(doc.expires_ledger) > 0 && latest.sequence > Number(doc.expires_ledger)) {
    console.log('[AI Admiral Agent] Doctrine expired on-chain. Re-arm from UI.');
    return;
  }

  const galaxy = await readContract(server, acct, contract, 'get_galaxy');
  if (!galaxy || !Array.isArray(galaxy.planets)) {
    console.log('[AI Admiral Agent] Could not read galaxy snapshot.');
    return;
  }

  const owned = galaxy.planets.filter((p: any) => p.owner === owner);
  if (owned.length === 0) {
    console.log(`[AI Admiral Agent] Commander ${owner} controls 0 planets.`);
    return;
  }

  // 1. Look for incoming hostile fleets targeting an owned world
  const incomingHostile = (galaxy.fleets || []).find(
    (f: any) => f.owner !== owner && owned.some((p: any) => Number(p.id) === Number(f.to_planet)),
  );

  if (incomingHostile) {
    const targetId = Number(incomingHostile.to_planet);
    const helper = owned
      .filter((p: any) => Number(p.id) !== targetId && Number(p.ships) >= 8)
      .sort((a: any, b: any) => Number(b.ships) - Number(a.ships))[0];

    if (helper) {
      const ratio = Math.max(10, Math.min(80, Number(doc.auto_defend_ratio || 40)));
      const sendShips = Math.max(1, Math.min(Number(helper.ships) - 1, Math.floor((Number(helper.ships) * ratio) / 100)));
      console.log(
        `[AI Admiral Agent] THREAT on Planet #${targetId}! Scrambling ${sendShips} ships from Planet #${helper.id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(helper.id), targetId, sendShips);
      console.log(`[AI Admiral Agent] CONFIRMED Scramble TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
      return;
    }

    if (Number(doc.astral_spent) + 25 <= Number(doc.max_astral_spend)) {
      console.log(`[AI Admiral Agent] THREAT on Planet #${targetId}! Triggering 25 $ASTRAL Vanguard drop...`);
      const res = await submitOrder(server, kp, contract, owner, 1, targetId, targetId, 0);
      console.log(`[AI Admiral Agent] CONFIRMED $ASTRAL Drop TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
      return;
    }
  }

  // 2. If --demo flag is passed (or Defensive posture with Alloy cap remaining), upgrade Aegis Shield on homeworld
  const upgradeable = owned.find((p: any) => Number(p.shield) < 3);
  if (DEMO_MODE && upgradeable && Number(doc.alloy_spent) + 70 <= Number(doc.max_alloy_spend)) {
    console.log(`[AI Admiral Agent] Demo order: Upgrading Aegis Shield on Planet #${upgradeable.id} within Alloy cap...`);
    const res = await submitOrder(server, kp, contract, owner, 2, Number(upgradeable.id), Number(upgradeable.id), 0);
    console.log(`[AI Admiral Agent] CONFIRMED Shield Upgrade TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
    return;
  }

  console.log(`[AI Admiral Agent] All ${owned.length} owned worlds are secure. Pass --demo to test a capped Shield upgrade.`);
}

main().catch((err) => {
  console.error('[AI Admiral Agent] Error:', err.message);
  process.exit(1);
});
