/**
 * Autonomous AI Admiral Agent CLI (`pnpm agent`) — 2026 Mixtape "Agents got wallets".
 *
 * Reads the live persistent galaxy & a commander's On-Chain AdmiralDoctrine from Soroban Testnet,
 * evaluates all 4 contract-enforced postures (`Defensive`, `Expansionist`, `Relic Hunter`,
 * `Aggressive Raider`), and submits real `execute_doctrine_order` transactions strictly inside
 * on-chain spending & destination caps.
 *
 * Usage:
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent              # Single evaluation cycle
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --watch   # Continuous autonomous loop (every 12s)
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --demo    # Trigger a safe capped Shield upgrade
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
  'CBGB5NRE4QFTQCVJLDT3SMJFUZTKPU66O3DJMV25QRRA2SRXVPRNVWDM';

const DEMO_MODE = process.argv.includes('--demo');
const WATCH_MODE = process.argv.includes('--watch');
const POLL_MS = 12_000;
const POSTURES = ['Defensive', 'Expansionist', 'Relic Hunter', 'Aggressive Raider'];

function orbitRing(p: any): number {
  if (Number(p.biome) === 4) return 0;
  const dist = Math.hypot(Number(p.x || 0), Number(p.z || 0));
  if (dist <= 165) return 0;
  if (dist <= 275) return 1;
  return 2;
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

  console.log(
    `[L#${latest.sequence}] Doctrine: ${doc.active ? 'ACTIVE' : 'STANDBY'} · ${postureName} · Cap ${ratio}% · Alloy ${doc.alloy_spent}/${doc.max_alloy_spend} · $ASTRAL ${doc.astral_spent}/${doc.max_astral_spend} · Exp L#${doc.expires_ledger}`,
  );

  if (!doc.active) {
    console.log('[AI Admiral] Doctrine is paused. Standing down.');
    return;
  }
  if (doc.delegate_agent !== kp.publicKey()) {
    console.log(`[AI Admiral] Delegated agent is ${doc.delegate_agent}, not this key. Pass matching AGENT_SECRET.`);
    return;
  }
  if (Number(doc.expires_ledger) > 0 && latest.sequence > Number(doc.expires_ledger)) {
    console.log('[AI Admiral] Doctrine expired on-chain. Re-arm from UI.');
    return;
  }

  const galaxy = await readContract(server, acct, contract, 'get_galaxy');
  if (!galaxy || !Array.isArray(galaxy.planets)) {
    console.log('[AI Admiral] Could not read galaxy snapshot.');
    return;
  }

  const owned = galaxy.planets.filter((p: any) => p.owner === owner);
  if (owned.length === 0) {
    console.log(`[AI Admiral] Commander ${owner} controls 0 planets.`);
    return;
  }

  const fleets: any[] = galaxy.fleets || [];

  // PRIORITY 1 (ALL POSTURES): Defend any owned planet facing an incoming hostile fleet
  const incomingHostile = fleets.find(
    (f: any) => f.owner !== owner && owned.some((p: any) => Number(p.id) === Number(f.to_planet)),
  );
  if (incomingHostile) {
    const targetId = Number(incomingHostile.to_planet);
    const alreadyReinforcing = fleets.some(
      (f: any) => f.owner === owner && Number(f.to_planet) === targetId,
    );
    if (!alreadyReinforcing) {
      const helper = owned
        .filter((p: any) => Number(p.id) !== targetId && Number(p.ships) >= 8)
        .sort((a: any, b: any) => Number(b.ships) - Number(a.ships))[0];
      if (helper) {
        const sendShips = Math.max(1, Math.floor(((Number(helper.ships) - 1) * ratio) / 100));
        console.log(`[AI Admiral] THREAT on P#${targetId}! Scrambling ${sendShips} ships from P#${helper.id}...`);
        const res = await submitOrder(server, kp, contract, owner, 0, Number(helper.id), targetId, sendShips);
        console.log(`[AI Admiral] CONFIRMED Scramble TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
        return;
      }
      if (Number(doc.astral_spent) + 25 <= Number(doc.max_astral_spend)) {
        console.log(`[AI Admiral] THREAT on P#${targetId}! Dropping +15 Vanguard ships (-25 $ASTRAL)...`);
        const res = await submitOrder(server, kp, contract, owner, 1, targetId, targetId, 0);
        console.log(`[AI Admiral] CONFIRMED $ASTRAL Drop TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
        return;
      }
    }
  }

  // PRIORITY 2 (POSTURE-SPECIFIC ON-CHAIN STRATEGY)
  const strongOrigin = owned
    .filter((p: any) => Number(p.ships) >= 18)
    .sort((a: any, b: any) => Number(b.ships) - Number(a.ships))[0];

  if (posture === 1 && strongOrigin) {
    // Expansionist: colonize nearest unclaimed neutral planet!
    const sendShips = Math.max(1, Math.floor(((Number(strongOrigin.ships) - 1) * ratio) / 100));
    const neutrals = galaxy.planets
      .filter(
        (p: any) =>
          !p.owner &&
          Number(p.ships) < sendShips &&
          !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
      )
      .sort(
        (a: any, b: any) =>
          Math.hypot(Number(a.x) - Number(strongOrigin.x), Number(a.z) - Number(strongOrigin.z)) -
          Math.hypot(Number(b.x) - Number(strongOrigin.x), Number(b.z) - Number(strongOrigin.z)),
      );
    if (neutrals[0]) {
      console.log(
        `[AI Admiral · Expansionist] Dispatching ${sendShips} ships P#${strongOrigin.id} -> Neutral P#${neutrals[0].id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(strongOrigin.id), Number(neutrals[0].id), sendShips);
      console.log(`[AI Admiral] CONFIRMED Expansion TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
      return;
    }
  } else if (posture === 2 && strongOrigin) {
    // Relic Hunter: strike unclaimed/weak Core or Inner Relic worlds (orbit_ring <= 1)
    const sendShips = Math.max(1, Math.floor(((Number(strongOrigin.ships) - 1) * ratio) / 100));
    const relics = galaxy.planets
      .filter(
        (p: any) =>
          p.owner !== owner &&
          orbitRing(p) <= 1 &&
          Number(p.ships) < sendShips &&
          !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
      )
      .sort((a: any, b: any) => orbitRing(a) - orbitRing(b) || Number(a.ships) - Number(b.ships));
    if (relics[0]) {
      console.log(
        `[AI Admiral · Relic Hunter] Dispatching ${sendShips} ships P#${strongOrigin.id} -> Relic P#${relics[0].id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(strongOrigin.id), Number(relics[0].id), sendShips);
      console.log(`[AI Admiral] CONFIRMED Relic Strike TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
      return;
    }
  } else if (posture === 3 && strongOrigin) {
    // Aggressive Raider: raid weakest rival or neutral world
    const sendShips = Math.max(1, Math.floor(((Number(strongOrigin.ships) - 1) * ratio) / 100));
    const targets = galaxy.planets
      .filter(
        (p: any) =>
          p.owner !== owner &&
          Number(p.ships) < sendShips &&
          !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
      )
      .sort((a: any, b: any) => (a.owner ? 0 : 1) - (b.owner ? 0 : 1) || Number(a.ships) - Number(b.ships));
    if (targets[0]) {
      console.log(
        `[AI Admiral · Aggressive Raider] Raiding P#${targets[0].id} with ${sendShips} ships from P#${strongOrigin.id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(strongOrigin.id), Number(targets[0].id), sendShips);
      console.log(`[AI Admiral] CONFIRMED Raid TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
      return;
    }
  }

  // PRIORITY 3: Defensive Shield Upgrade (Defensive posture or --demo mode) within Alloy cap
  const upgradeable = owned.find((p: any) => Number(p.shield) < 3);
  if ((posture === 0 || DEMO_MODE) && upgradeable) {
    const nextCost = 30 * (Number(upgradeable.shield) + 1);
    if (Number(doc.alloy_spent) + nextCost <= Number(doc.max_alloy_spend)) {
      console.log(
        `[AI Admiral · ${postureName}] Upgrading Aegis Shield on P#${upgradeable.id} (-${nextCost} Alloy within cap)...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 2, Number(upgradeable.id), Number(upgradeable.id), 0);
      console.log(`[AI Admiral] CONFIRMED Shield Upgrade TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`);
      return;
    }
  }

  console.log(`[AI Admiral] ${owned.length} owned world(s) evaluated (${postureName}) — standing by.`);
}

async function main() {
  const kp = process.env.AGENT_SECRET
    ? Keypair.fromSecret(process.env.AGENT_SECRET)
    : Keypair.random();

  console.log(`[AI Admiral Agent] Agent Public Key : ${kp.publicKey()}`);
  console.log(`[AI Admiral Agent] Target Contract  : ${CONTRACT_ID}`);
  console.log(`[AI Admiral Agent] Mode             : ${WATCH_MODE ? 'CONTINUOUS WATCH (--watch)' : DEMO_MODE ? 'DEMO' : 'SINGLE-SHOT'}`);

  const server = new rpc.Server(RPC_URL);
  const horizon = new Horizon.Server(HORIZON_URL);

  try {
    await horizon.loadAccount(kp.publicKey());
  } catch {
    console.log('[AI Admiral Agent] Funding agent key via Stellar Testnet Friendbot...');
    const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(kp.publicKey())}`);
    if (!resp.ok) throw new Error(`Friendbot failed: ${resp.status}`);
  }

  const owner = process.env.OWNER_ADDRESS || kp.publicKey();
  const contract = new Contract(CONTRACT_ID);

  if (WATCH_MODE) {
    console.log(`[AI Admiral Agent] Polling Stellar Testnet every ${POLL_MS / 1000}s for ${owner} (Ctrl+C to stop)...`);
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        await evaluateOnce(server, kp, contract, owner);
      } catch (err: any) {
        console.error(`[AI Admiral Agent] Cycle error: ${err?.message || err}`);
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } else {
    await evaluateOnce(server, kp, contract, owner);
  }
}

main().catch((err) => {
  console.error('[AI Admiral Agent] Error:', err.message);
  process.exit(1);
});
