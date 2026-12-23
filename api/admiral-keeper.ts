/**
 * Vercel Serverless Cloud 24/7 AI Admiral Keeper (`/api/admiral-keeper`).
 *
 * Evaluates active on-chain `AdmiralDoctrine` policies delegated to this keeper's
 * Stellar Testnet keypair (`KEEPER_SECRET` / `VITE_KEEPER_PUBLIC_KEY`) across all
 * planet-holding commanders in the persistent galaxy, optionally consults Gemini
 * (`GEMINI_API_KEY`) for tactical decisions, and submits at most 1 Soroban-enforced
 * `execute_doctrine_order` transaction per commander per cycle.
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
  nativeToScVal,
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
  'CDMNQBZ6QN22TRG3A5G7MCZMJ2V3TNFMAJYL64WTWXVI6XEBU2X26MHE';
const NETWORK_PASSPHRASE =
  process.env.VITE_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;

const MAX_COMMANDERS_PER_CYCLE = 12;
const CYCLE_BUDGET_MS = 45_000;
const POSTURES = ['Defensive', 'Expansionist', 'Relic Hunter', 'Aggressive Raider'];
const POSTURE_RULES: Record<number, string> = {
  0: 'Defensive: Only defend/reinforce owned planets, emergency $ASTRAL drop, or upgrade Aegis Shield. Attacking neutral or rival planets is forbidden on-chain.',
  1: 'Expansionist: May defend owned planets and dispatch fleets to capture unclaimed neutral planets. Attacking rival player-owned planets is forbidden on-chain.',
  2: 'Relic Hunter: May defend owned planets and strike Core or Inner Relic worlds (orbitRing <= 1). Outer ring offensive raids are forbidden on-chain.',
  3: 'Aggressive Raider: May defend owned planets, colonize neutral worlds, and raid any rival planet within garrison and spending caps.',
};

interface CandidateOrder {
  actionKind: 0 | 1 | 2;
  fromPlanet: number;
  toPlanet: number;
  ships: number;
  description: string;
}

interface ExecutedOrderSummary {
  owner: string;
  action: string;
  txHash: string;
  url: string;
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

function orbitRing(p: any): number {
  if (Number(p.biome) === 4) return 0;
  const dist = Math.floor(Math.hypot(Number(p.x || 0), Number(p.z || 0)));
  if (dist <= 165) return 0;
  if (dist <= 275) return 1;
  return 2;
}

function effectiveDefense(p: any): number {
  const ships = Number(p.ships || 0);
  const shield = Number(p.shield || 0);
  const cryoBonus = Number(p.biome) === 3 ? 15 : 0;
  const shieldPct = 100 + shield * 28 + cryoBonus;
  return Math.floor((ships * shieldPct + 99) / 100);
}

function estimateAccruedAlloy(p: any, nowLedger: number): number {
  const lastLedger = Number(p.last_ledger || nowLedger);
  if (!p.owner || nowLedger <= lastLedger) return 0;
  const elapsed = nowLedger - lastLedger;
  const richness = Number(p.richness || 1);
  const mult = richness === 3 ? 150 : richness === 2 ? 125 : 100;
  const biome = Number(p.biome || 0);
  const rawBaseA = biome === 0 ? 6 : biome === 1 ? 10 : biome === 2 ? 4 : biome === 3 ? 5 : 14;
  const baseA = Math.floor((rawBaseA * mult) / 100);
  const extBonus = 100 + Number(p.extractor || 0) * 45;
  return Math.floor((baseA * extBonus * elapsed) / 100);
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

async function submitDoctrineOrder(
  server: rpc.Server,
  kp: Keypair,
  contract: Contract,
  owner: string,
  order: CandidateOrder,
): Promise<{ hash: string; ledger: number }> {
  const acct = await server.getAccount(kp.publicKey());
  const built = new TransactionBuilder(acct, {
    fee: '10000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      contract.call(
        'execute_doctrine_order',
        new Address(kp.publicKey()).toScVal(),
        new Address(owner).toScVal(),
        nativeToScVal(order.actionKind, { type: 'u32' }),
        nativeToScVal(order.fromPlanet, { type: 'u32' }),
        nativeToScVal(order.toPlanet, { type: 'u32' }),
        nativeToScVal(order.ships, { type: 'u32' }),
      ),
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(built);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Simulation rejected: ${(sim as any).error || 'guardrail rejected order'}`);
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
      return { hash: sent.hash, ledger: check.ledger };
    }
    if (check.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed on ledger: ${sent.hash}`);
    }
  }
  return { hash: sent.hash, ledger: 0 };
}

function calcMaxDispatchShips(origin: any, ratio: number, shipsCapRemaining: number): number {
  const ships = Number(origin.ships || 0);
  const availAboveFloor = Math.max(0, ships - 10);
  const ratioCap = Math.floor((Math.max(0, ships - 1) * ratio) / 100);
  return Math.max(0, Math.min(availAboveFloor, ratioCap, shipsCapRemaining));
}

async function askGeminiOrder(opts: {
  ledger: number;
  owner: string;
  posture: number;
  postureName: string;
  ratio: number;
  shipsCapRemaining: number;
  alloyRemaining: number;
  astralRemaining: number;
  commanderAlloy: number;
  commanderAstral: number;
  owned: any[];
  planets: any[];
  fleets: any[];
}): Promise<CandidateOrder | 'hold' | null> {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (!geminiKey) return null;

  const ownedIds = new Set(opts.owned.map((p: any) => Number(p.id)));
  const briefing = {
    ledger: opts.ledger,
    posture: {
      id: opts.posture,
      name: opts.postureName,
      rules: POSTURE_RULES[opts.posture] || POSTURE_RULES[0],
    },
    guardrails: {
      autoDefendRatioPct: opts.ratio,
      garrisonFloorShips: 10,
      shipsCapRemaining: opts.shipsCapRemaining,
      alloyCapRemaining: opts.alloyRemaining,
      astralCapRemaining: opts.astralRemaining,
      commanderAlloyAvailable: opts.commanderAlloy,
      commanderAstralAvailable: opts.commanderAstral,
    },
    ownedPlanets: opts.owned.map((p: any) => ({
      id: Number(p.id),
      ships: Number(p.ships || 0),
      maxDispatchableShips: calcMaxDispatchShips(p, opts.ratio, opts.shipsCapRemaining),
      shield: Number(p.shield || 0),
      orbitRing: orbitRing(p),
    })),
    incomingHostileFleets: opts.fleets
      .filter((f: any) => f.owner !== opts.owner && ownedIds.has(Number(f.to_planet)))
      .map((f: any) => ({
        fromPlanet: Number(f.from_planet),
        toPlanet: Number(f.to_planet),
        ships: Number(f.ships || 0),
        arriveLedger: Number(f.arrive_ledger || 0),
      })),
    candidateTargets: opts.planets
      .filter((p: any) => p.owner !== opts.owner)
      .map((p: any) => {
        let minDist = Infinity;
        for (const o of opts.owned) {
          const d = Math.hypot(Number(p.x || 0) - Number(o.x || 0), Number(p.z || 0) - Number(o.z || 0));
          if (d < minDist) minDist = d;
        }
        return {
          id: Number(p.id),
          owner: p.owner ? 'rival' : 'neutral',
          ships: Number(p.ships || 0),
          effectiveDefense: effectiveDefense(p),
          orbitRing: orbitRing(p),
          distance: Math.round(minDist),
        };
      })
      .sort((a, b) => a.distance - b.distance || a.effectiveDefense - b.effectiveDefense)
      .slice(0, 8),
  };

  const systemPrompt = [
    'You are the Cloud 24/7 AI Admiral for Stellar Conquest running on Stellar Soroban.',
    'Choose ONE action strictly respecting the commander posture and Soroban guardrails:',
    '- "dispatch": send `ships` (1..maxDispatchableShips) from owned `fromPlanet` to `toPlanet`.',
    '- "astral_drop": spend 25 $ASTRAL (requires astralCapRemaining >= 25 and commanderAstralAvailable >= 25) for +15 ships on owned `fromPlanet`.',
    '- "upgrade_shield": spend 30*(shield+1) Alloy (requires shield < 3, within alloyCapRemaining and commanderAlloyAvailable) on owned `fromPlanet`.',
    '- "hold": take no action this cycle.',
    'Return ONLY JSON: { "action": "dispatch" | "astral_drop" | "upgrade_shield" | "hold", "fromPlanet": 0, "toPlanet": 0, "ships": 0, "reason": "short phrase" }',
  ].join('\n');

  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(5500),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(briefing) }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    }),
  });
  if (!resp.ok) return null;

  const data: any = await resp.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof rawText !== 'string' || !rawText.trim()) return null;

  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned);
  const act = parsed?.action;
  if (act === 'hold') return 'hold';

  const fromPlanet = Math.max(0, Math.floor(Number(parsed?.fromPlanet) || 0));
  const toPlanet = Math.max(0, Math.floor(Number(parsed?.toPlanet) || 0));
  const origin = opts.owned.find((p: any) => Number(p.id) === fromPlanet);
  if (!origin) return null;

  if (act === 'dispatch') {
    const maxSend = calcMaxDispatchShips(origin, opts.ratio, opts.shipsCapRemaining);
    const ships = Math.min(maxSend, Math.max(1, Math.floor(Number(parsed?.ships) || 0)));
    if (ships < 1 || fromPlanet === toPlanet) return null;
    return {
      actionKind: 0,
      fromPlanet,
      toPlanet,
      ships,
      description: `[Gemini · ${opts.postureName}] Dispatched ${ships} ships (P#${fromPlanet} → P#${toPlanet})`,
    };
  }
  if (act === 'astral_drop') {
    return {
      actionKind: 1,
      fromPlanet,
      toPlanet: fromPlanet,
      ships: 0,
      description: `[Gemini · ${opts.postureName}] +15 Vanguard drop on P#${fromPlanet} (-25 $ASTRAL)`,
    };
  }
  if (act === 'upgrade_shield') {
    const costA = 30 * (Number(origin.shield || 0) + 1);
    return {
      actionKind: 2,
      fromPlanet,
      toPlanet: fromPlanet,
      ships: 0,
      description: `[Gemini · ${opts.postureName}] Upgraded Aegis Shield T${Number(origin.shield || 0) + 1} on P#${fromPlanet} (-${costA}A)`,
    };
  }
  return null;
}

function buildDeterministicOrder(opts: {
  latestLedger: number;
  owner: string;
  posture: number;
  postureName: string;
  ratio: number;
  shipsCapRemaining: number;
  alloyRemaining: number;
  astralRemaining: number;
  commanderAlloy: number;
  commanderAstral: number;
  owned: any[];
  planets: any[];
  fleets: any[];
}): CandidateOrder | null {
  const {
    latestLedger,
    owner,
    posture,
    postureName,
    ratio,
    shipsCapRemaining,
    alloyRemaining,
    astralRemaining,
    commanderAlloy,
    commanderAstral,
    owned,
    planets,
    fleets,
  } = opts;

  const canUpgradeShieldOn = (p: any): number => {
    const curShield = Number(p.shield || 0);
    if (curShield >= 3) return 0;
    const costA = 30 * (curShield + 1);
    if (costA > alloyRemaining) return 0;
    const availableAlloy = commanderAlloy + estimateAccruedAlloy(p, latestLedger);
    return availableAlloy >= costA ? costA : 0;
  };

  // PRIORITY 1 (ALL POSTURES): Defend any owned planet with incoming hostile fleet(s)
  const ownedIds = new Set(owned.map((p: any) => Number(p.id)));
  const incomingHostile = fleets.find(
    (f: any) => f.owner !== owner && Number(f.mission || 0) === 0 && ownedIds.has(Number(f.to_planet)),
  );
  if (incomingHostile) {
    const targetId = Number(incomingHostile.to_planet);
    const targetPlanet = owned.find((p: any) => Number(p.id) === targetId);
    const alreadyReinforcing = fleets.some(
      (f: any) => f.owner === owner && Number(f.to_planet) === targetId,
    );

    if (astralRemaining >= 25 && commanderAstral >= 25 && targetPlanet) {
      return {
        actionKind: 1,
        fromPlanet: targetId,
        toPlanet: targetId,
        ships: 0,
        description: `[${postureName}] Emergency +15 Vanguard drop on P#${targetId} (-25 $ASTRAL)`,
      };
    }

    if (!alreadyReinforcing && shipsCapRemaining >= 1) {
      const helper = owned
        .filter((p: any) => Number(p.id) !== targetId && calcMaxDispatchShips(p, ratio, shipsCapRemaining) >= 2)
        .sort((a: any, b: any) => Number(b.ships) - Number(a.ships))[0];
      if (helper) {
        const sendShips = calcMaxDispatchShips(helper, ratio, shipsCapRemaining);
        return {
          actionKind: 0,
          fromPlanet: Number(helper.id),
          toPlanet: targetId,
          ships: sendShips,
          description: `[${postureName}] Scrambled ${sendShips} ships (P#${helper.id} → P#${targetId})`,
        };
      }
    }

    if (targetPlanet) {
      const costA = canUpgradeShieldOn(targetPlanet);
      if (costA > 0) {
        return {
          actionKind: 2,
          fromPlanet: targetId,
          toPlanet: targetId,
          ships: 0,
          description: `[${postureName}] Emergency Aegis Shield T${Number(targetPlanet.shield || 0) + 1} on P#${targetId} (-${costA}A)`,
        };
      }
    }
  }

  // PRIORITY 2: Contract-enforced posture strategy
  const byShips = [...owned].sort((a: any, b: any) => Number(b.ships) - Number(a.ships));
  const byCoreProx = [...owned].sort(
    (a: any, b: any) =>
      Math.hypot(Number(a.x || 0), Number(a.z || 0)) - Math.hypot(Number(b.x || 0), Number(b.z || 0)),
  );
  const strongOrigin = byShips.find((p: any) => calcMaxDispatchShips(p, ratio, shipsCapRemaining) >= 4);

  if (posture === 0) {
    // Defensive: upgrade Aegis Shields within Alloy cap, or balance border garrisons
    for (const p of byCoreProx) {
      const costA = canUpgradeShieldOn(p);
      if (costA > 0) {
        return {
          actionKind: 2,
          fromPlanet: Number(p.id),
          toPlanet: Number(p.id),
          ships: 0,
          description: `[Defensive] Upgraded Aegis Shield T${Number(p.shield || 0) + 1} on P#${p.id} (-${costA}A)`,
        };
      }
    }
    if (owned.length >= 2 && strongOrigin) {
      const maxSend = Math.min(14, calcMaxDispatchShips(strongOrigin, ratio, shipsCapRemaining));
      const weak = [...owned]
        .filter(
          (p: any) =>
            Number(p.id) !== Number(strongOrigin.id) &&
            Number(p.ships) < 22 &&
            !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
        )
        .sort((a: any, b: any) => Number(a.ships) - Number(b.ships))[0];
      if (weak && maxSend >= 4) {
        return {
          actionKind: 0,
          fromPlanet: Number(strongOrigin.id),
          toPlanet: Number(weak.id),
          ships: maxSend,
          description: `[Defensive] Reinforced P#${weak.id} with ${maxSend} ships from P#${strongOrigin.id}`,
        };
      }
    }
  } else if (posture === 1 && strongOrigin) {
    // Expansionist: colonize nearest unclaimed neutral planet
    const sendShips = calcMaxDispatchShips(strongOrigin, ratio, shipsCapRemaining);
    const neutrals = planets
      .filter(
        (p: any) =>
          !p.owner &&
          effectiveDefense(p) < sendShips &&
          !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
      )
      .sort(
        (a: any, b: any) =>
          Math.hypot(Number(a.x) - Number(strongOrigin.x), Number(a.z) - Number(strongOrigin.z)) -
          Math.hypot(Number(b.x) - Number(strongOrigin.x), Number(b.z) - Number(strongOrigin.z)),
      );
    if (neutrals[0]) {
      return {
        actionKind: 0,
        fromPlanet: Number(strongOrigin.id),
        toPlanet: Number(neutrals[0].id),
        ships: sendShips,
        description: `[Expansionist] Dispatched ${sendShips} ships (P#${strongOrigin.id} → Neutral P#${neutrals[0].id})`,
      };
    }
  } else if (posture === 2 && strongOrigin) {
    // Relic Hunter: strike Core or Inner Relic worlds (orbitRing <= 1)
    const sendShips = calcMaxDispatchShips(strongOrigin, ratio, shipsCapRemaining);
    const relics = planets
      .filter(
        (p: any) =>
          p.owner !== owner &&
          orbitRing(p) <= 1 &&
          effectiveDefense(p) < sendShips &&
          !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
      )
      .sort((a: any, b: any) => orbitRing(a) - orbitRing(b) || effectiveDefense(a) - effectiveDefense(b));
    if (relics[0]) {
      return {
        actionKind: 0,
        fromPlanet: Number(strongOrigin.id),
        toPlanet: Number(relics[0].id),
        ships: sendShips,
        description: `[Relic Hunter] Dispatched ${sendShips} ships (P#${strongOrigin.id} → Relic P#${relics[0].id})`,
      };
    }
  } else if (posture === 3 && strongOrigin) {
    // Aggressive Raider: raid weakest rival or neutral world
    const sendShips = calcMaxDispatchShips(strongOrigin, ratio, shipsCapRemaining);
    const targets = planets
      .filter(
        (p: any) =>
          p.owner !== owner &&
          effectiveDefense(p) < sendShips &&
          !fleets.some((f: any) => f.owner === owner && Number(f.to_planet) === Number(p.id)),
      )
      .sort(
        (a: any, b: any) =>
          (a.owner ? 0 : 1) - (b.owner ? 0 : 1) || effectiveDefense(a) - effectiveDefense(b),
      );
    if (targets[0]) {
      return {
        actionKind: 0,
        fromPlanet: Number(strongOrigin.id),
        toPlanet: Number(targets[0].id),
        ships: sendShips,
        description: `[Aggressive Raider] Raided P#${targets[0].id} with ${sendShips} ships from P#${strongOrigin.id}`,
      };
    }
  }

  // PRIORITY 3: Fallback Aegis Shield fortification within Alloy cap if no fleet launched
  for (const p of byCoreProx) {
    const costA = canUpgradeShieldOn(p);
    if (costA > 0) {
      return {
        actionKind: 2,
        fromPlanet: Number(p.id),
        toPlanet: Number(p.id),
        ships: 0,
        description: `[${postureName}] Upgraded Aegis Shield T${Number(p.shield || 0) + 1} on P#${p.id} (-${costA}A)`,
      };
    }
  }

  return null;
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
    const fleets: any[] = Array.isArray(galaxy?.fleets) ? galaxy.fleets : [];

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

      const owned = planets.filter((p: any) => p.owner === owner);
      if (owned.length === 0) continue;

      const posture = Math.max(0, Math.min(3, Number(doc.posture || 0)));
      const postureName = POSTURES[posture] || 'Defensive';
      const ratio = Math.max(25, Math.min(75, Number(doc.auto_defend_ratio || 50)));
      const epochShipCap = ratio * 2;
      const shipsDispatched = Number(doc.ships_dispatched || 0);
      const shipsCapRemaining = Math.max(0, epochShipCap - shipsDispatched);
      const alloyRemaining = Math.max(0, Number(doc.max_alloy_spend || 0) - Number(doc.alloy_spent || 0));
      const astralRemaining = Math.max(0, Number(doc.max_astral_spend || 0) - Number(doc.astral_spent || 0));

      const [cmdInfo, astralBalRaw] = await Promise.all([
        readContract(server, keeperAccount, contract, 'get_commander', [new Address(owner).toScVal()]).catch(
          () => null,
        ),
        readContract(server, keeperAccount, contract, 'astral_balance', [new Address(owner).toScVal()]).catch(
          () => 0,
        ),
      ]);

      const commanderAlloy = Number(cmdInfo?.alloy || 0);
      const commanderAstral = Number(astralBalRaw || 0);

      const ctx = {
        latestLedger,
        ledger: latestLedger,
        owner,
        posture,
        postureName,
        ratio,
        shipsCapRemaining,
        alloyRemaining,
        astralRemaining,
        commanderAlloy,
        commanderAstral,
        owned,
        planets,
        fleets,
      };

      let submitted = false;

      // Optional Gemini LLM consultation (falls back cleanly to deterministic engine if rejected/unavailable)
      if (process.env.GEMINI_API_KEY?.trim()) {
        try {
          const llmOrder = await askGeminiOrder(ctx);
          if (llmOrder === 'hold') {
            submitted = true;
          } else if (llmOrder) {
            const tx = await submitDoctrineOrder(server, kp, contract, owner, llmOrder);
            executed.push({
              owner,
              action: llmOrder.description,
              txHash: tx.hash,
              url: explorerTxUrl(tx.hash),
            });
            submitted = true;
          }
        } catch {
          // Fall through to deterministic guardrail strategy
        }
      }

      if (submitted) continue;

      const detOrder = buildDeterministicOrder(ctx);
      if (!detOrder) continue;

      try {
        const tx = await submitDoctrineOrder(server, kp, contract, owner, detOrder);
        executed.push({
          owner,
          action: detOrder.description,
          txHash: tx.hash,
          url: explorerTxUrl(tx.hash),
        });
      } catch {
        // Ignore individual commander guardrail rejection so remaining commanders are still served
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
