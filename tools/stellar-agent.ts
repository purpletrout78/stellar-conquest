/**
 * Autonomous AI Admiral Agent CLI (`pnpm agent`) — 2026 Mixtape "Agents got wallets".
 *
 * Reads the live persistent galaxy & a commander's On-Chain AdmiralDoctrine from Soroban Testnet,
 * supports an optional real LLM Strategic Brain (Gemini via `GEMINI_API_KEY` or OpenAI via
 * `OPENAI_API_KEY`) with a zero-config deterministic fallback, and submits real
 * `execute_doctrine_order` transactions strictly inside Soroban-enforced guardrails
 * (posture permissions, 10-ship garrison floor, cumulative ship cap, and Alloy / $ASTRAL caps).
 *
 * Usage:
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent                            # Single evaluation (Deterministic)
 *   GEMINI_API_KEY=... OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent         # Single evaluation (Gemini LLM Brain)
 *   OPENAI_API_KEY=... OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent         # Single evaluation (OpenAI LLM Brain)
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --watch                 # Continuous autonomous loop (every 12s)
 *   OWNER_ADDRESS=G... AGENT_SECRET=S... pnpm agent -- --demo                  # Trigger a safe capped Shield upgrade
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
  'CDMNQBZ6QN22TRG3A5G7MCZMJ2V3TNFMAJYL64WTWXVI6XEBU2X26MHE';

const DEMO_MODE = process.argv.includes('--demo');
const WATCH_MODE = process.argv.includes('--watch');
const POLL_MS = 12_000;
const POSTURES = ['Defensive', 'Expansionist', 'Relic Hunter', 'Aggressive Raider'];
const POSTURE_RULES: Record<number, string> = {
  0: 'Defensive: Only defend owned planets (reinforce owned worlds, $ASTRAL drop, or upgrade Aegis Shield). Attacking neutral or rival planets is forbidden on-chain.',
  1: 'Expansionist: May defend owned planets and dispatch fleets to capture unclaimed neutral planets. Attacking rival player-owned planets is forbidden on-chain.',
  2: 'Relic Hunter: May defend owned planets and strike Core or Inner Relic worlds (orbitRing <= 1). Outer ring offensive raids are forbidden on-chain.',
  3: 'Aggressive Raider: May defend owned planets, colonize neutral worlds, and raid any rival planet within garrison and spending caps.',
};

type LlmProvider = 'Gemini' | 'OpenAI';
type LlmAction = 'dispatch' | 'astral_drop' | 'upgrade_shield' | 'hold';

interface LlmTacticalOrder {
  action: LlmAction;
  fromPlanet: number;
  toPlanet: number;
  ships: number;
  reason: string;
}

interface TacticalBriefing {
  ledger: number;
  posture: {
    id: number;
    name: string;
    rules: string;
  };
  guardrails: {
    autoDefendRatioPct: number;
    garrisonFloorShips: number;
    alloyRemaining: number;
    astralRemaining: number;
    shipsCapRemaining: number | null;
    expiresLedger: number;
  };
  ownedPlanets: Array<{
    id: number;
    ships: number;
    shield: number;
    orbitRing: number;
  }>;
  incomingHostileFleets: Array<{
    fromPlanet: number;
    toPlanet: number;
    ships: number;
    arriveLedger: number;
    isStealth: boolean;
  }>;
  candidateTargets: Array<{
    id: number;
    owner: 'neutral' | 'rival';
    ships: number;
    orbitRing: number;
    distance: number;
  }>;
}

function getConfiguredLlmProvider(): LlmProvider | null {
  if (process.env.GEMINI_API_KEY?.trim()) return 'Gemini';
  if (process.env.OPENAI_API_KEY?.trim()) return 'OpenAI';
  return null;
}

function orbitRing(p: any): number {
  if (Number(p.biome) === 4) return 0;
  const dist = Math.hypot(Number(p.x || 0), Number(p.z || 0));
  if (dist <= 165) return 0;
  if (dist <= 275) return 1;
  return 2;
}

function buildTacticalBriefing(
  ledger: number,
  owner: string,
  doc: any,
  posture: number,
  postureName: string,
  ratio: number,
  owned: any[],
  galaxy: any,
  fleets: any[],
): TacticalBriefing {
  const alloyRemaining = Math.max(0, Number(doc.max_alloy_spend || 0) - Number(doc.alloy_spent || 0));
  const astralRemaining = Math.max(0, Number(doc.max_astral_spend || 0) - Number(doc.astral_spent || 0));
  const rawMaxShips = doc.max_ships_spend ?? doc.max_ship_spend ?? doc.max_ships_dispatch;
  const rawSpentShips = doc.ships_spent ?? doc.ship_spent ?? doc.ships_dispatched ?? 0;
  const shipsCapRemaining =
    rawMaxShips !== undefined && rawMaxShips !== null
      ? Math.max(0, Number(rawMaxShips) - Number(rawSpentShips))
      : null;

  const ownedIds = new Set(owned.map((p: any) => Number(p.id)));
  const incomingHostileFleets = fleets
    .filter((f: any) => f.owner !== owner && ownedIds.has(Number(f.to_planet)))
    .map((f: any) => ({
      fromPlanet: Number(f.from_planet),
      toPlanet: Number(f.to_planet),
      ships: Number(f.ships || 0),
      arriveLedger: Number(f.arrive_ledger || 0),
      isStealth: Boolean(f.is_stealth),
    }));

  const candidateTargets = (galaxy.planets as any[])
    .filter((p: any) => p.owner !== owner)
    .map((p: any) => {
      let minDist = Infinity;
      for (const o of owned) {
        const d = Math.hypot(Number(p.x || 0) - Number(o.x || 0), Number(p.z || 0) - Number(o.z || 0));
        if (d < minDist) minDist = d;
      }
      return {
        id: Number(p.id),
        owner: (p.owner ? 'rival' : 'neutral') as 'neutral' | 'rival',
        ships: Number(p.ships || 0),
        orbitRing: orbitRing(p),
        distance: Math.round(minDist),
      };
    })
    .sort((a, b) => a.distance - b.distance || a.ships - b.ships)
    .slice(0, 6);

  return {
    ledger,
    posture: {
      id: posture,
      name: postureName,
      rules: POSTURE_RULES[posture] || POSTURE_RULES[0],
    },
    guardrails: {
      autoDefendRatioPct: ratio,
      garrisonFloorShips: 10,
      alloyRemaining,
      astralRemaining,
      shipsCapRemaining,
      expiresLedger: Number(doc.expires_ledger || 0),
    },
    ownedPlanets: owned.map((p: any) => ({
      id: Number(p.id),
      ships: Number(p.ships || 0),
      shield: Number(p.shield || 0),
      orbitRing: orbitRing(p),
    })),
    incomingHostileFleets,
    candidateTargets,
  };
}

function parseLlmOrderJson(rawText: string): LlmTacticalOrder {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned);
  const validActions: LlmAction[] = ['dispatch', 'astral_drop', 'upgrade_shield', 'hold'];
  const action: LlmAction = validActions.includes(parsed?.action) ? parsed.action : 'hold';
  const fromPlanet = Math.max(0, Math.floor(Number(parsed?.fromPlanet) || 0));
  const toPlanet = Math.max(0, Math.floor(Number(parsed?.toPlanet) || 0));
  const ships = Math.max(0, Math.floor(Number(parsed?.ships) || 0));
  const reason =
    typeof parsed?.reason === 'string' && parsed.reason.trim()
      ? parsed.reason.trim().replace(/\s+/g, ' ')
      : 'Tactical order selected based on current galaxy telemetry.';
  return { action, fromPlanet, toPlanet, ships, reason };
}

async function askLlmTacticalOrder(
  briefing: TacticalBriefing,
): Promise<{ provider: LlmProvider; order: LlmTacticalOrder } | null> {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (!geminiKey && !openaiKey) return null;

  const systemPrompt = [
    'You are the Autonomous AI Admiral for Stellar Conquest running on the Stellar Soroban blockchain.',
    'Analyze the JSON tactical briefing and choose ONE optimal action strictly respecting the active posture and on-chain guardrails.',
    'Available actions:',
    '- "dispatch": send `ships` from an owned `fromPlanet` to `toPlanet` (must leave at least `garrisonFloorShips` on `fromPlanet`, respect `autoDefendRatioPct`, `shipsCapRemaining`, and posture target rules).',
    '- "astral_drop": spend 25 $ASTRAL (if `astralRemaining >= 25`) to drop +15 ships onto owned `fromPlanet` (set `toPlanet` = `fromPlanet`, `ships` = 0).',
    '- "upgrade_shield": spend `30 * (shield + 1)` Alloy (if `shield < 3` and within `alloyRemaining`) to upgrade Aegis Shield on owned `fromPlanet` (set `toPlanet` = `fromPlanet`, `ships` = 0).',
    '- "hold": take no on-chain action this ledger cycle (set `fromPlanet` = 0, `toPlanet` = 0, `ships` = 0).',
    'Return ONLY strict JSON matching this exact schema:',
    '{ "action": "dispatch" | "astral_drop" | "upgrade_shield" | "hold", "fromPlanet": 0, "toPlanet": 0, "ships": 0, "reason": "one sentence" }',
  ].join('\n');

  if (geminiKey) {
    const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(briefing) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
    }
    const data: any = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Gemini API returned an empty response.');
    }
    return { provider: 'Gemini', order: parseLlmOrderJson(text) };
  }

  const model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openaiKey}`,
    },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: JSON.stringify(briefing) },
      ],
    }),
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`OpenAI API HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
  }
  const data: any = await resp.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('OpenAI API returned an empty response.');
  }
  return { provider: 'OpenAI', order: parseLlmOrderJson(text) };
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

async function runDeterministicStrategy(
  server: rpc.Server,
  kp: Keypair,
  contract: Contract,
  owner: string,
  doc: any,
  posture: number,
  postureName: string,
  ratio: number,
  owned: any[],
  galaxy: any,
  fleets: any[],
): Promise<void> {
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
        .filter((p: any) => Number(p.id) !== targetId && Number(p.ships) >= 12)
        .sort((a: any, b: any) => Number(b.ships) - Number(a.ships))[0];
      if (helper) {
        const maxSafe = Math.max(1, Number(helper.ships) - 10);
        const sendShips = Math.max(1, Math.min(maxSafe, Math.floor(((Number(helper.ships) - 1) * ratio) / 100)));
        console.log(
          `[AI Admiral · Deterministic Engine] THREAT on P#${targetId}! Scrambling ${sendShips} ships from P#${helper.id}...`,
        );
        const res = await submitOrder(server, kp, contract, owner, 0, Number(helper.id), targetId, sendShips);
        console.log(
          `[AI Admiral · Deterministic Engine] CONFIRMED Scramble TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
        );
        return;
      }
      if (Number(doc.astral_spent) + 25 <= Number(doc.max_astral_spend)) {
        console.log(
          `[AI Admiral · Deterministic Engine] THREAT on P#${targetId}! Dropping +15 Vanguard ships (-25 $ASTRAL)...`,
        );
        const res = await submitOrder(server, kp, contract, owner, 1, targetId, targetId, 0);
        console.log(
          `[AI Admiral · Deterministic Engine] CONFIRMED $ASTRAL Drop TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
        );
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
    const maxSafe = Math.max(1, Number(strongOrigin.ships) - 10);
    const sendShips = Math.max(1, Math.min(maxSafe, Math.floor(((Number(strongOrigin.ships) - 1) * ratio) / 100)));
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
        `[AI Admiral · Deterministic Engine · Expansionist] Dispatching ${sendShips} ships P#${strongOrigin.id} -> Neutral P#${neutrals[0].id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(strongOrigin.id), Number(neutrals[0].id), sendShips);
      console.log(
        `[AI Admiral · Deterministic Engine] CONFIRMED Expansion TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
      );
      return;
    }
  } else if (posture === 2 && strongOrigin) {
    // Relic Hunter: strike unclaimed/weak Core or Inner Relic worlds (orbit_ring <= 1)
    const maxSafe = Math.max(1, Number(strongOrigin.ships) - 10);
    const sendShips = Math.max(1, Math.min(maxSafe, Math.floor(((Number(strongOrigin.ships) - 1) * ratio) / 100)));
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
        `[AI Admiral · Deterministic Engine · Relic Hunter] Dispatching ${sendShips} ships P#${strongOrigin.id} -> Relic P#${relics[0].id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(strongOrigin.id), Number(relics[0].id), sendShips);
      console.log(
        `[AI Admiral · Deterministic Engine] CONFIRMED Relic Strike TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
      );
      return;
    }
  } else if (posture === 3 && strongOrigin) {
    // Aggressive Raider: raid weakest rival or neutral world
    const maxSafe = Math.max(1, Number(strongOrigin.ships) - 10);
    const sendShips = Math.max(1, Math.min(maxSafe, Math.floor(((Number(strongOrigin.ships) - 1) * ratio) / 100)));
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
        `[AI Admiral · Deterministic Engine · Aggressive Raider] Raiding P#${targets[0].id} with ${sendShips} ships from P#${strongOrigin.id}...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 0, Number(strongOrigin.id), Number(targets[0].id), sendShips);
      console.log(
        `[AI Admiral · Deterministic Engine] CONFIRMED Raid TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
      );
      return;
    }
  }

  // PRIORITY 3: Defensive Shield Upgrade (Defensive posture or --demo mode) within Alloy cap
  const upgradeable = owned.find((p: any) => Number(p.shield) < 3);
  if ((posture === 0 || DEMO_MODE) && upgradeable) {
    const nextCost = 30 * (Number(upgradeable.shield) + 1);
    if (Number(doc.alloy_spent) + nextCost <= Number(doc.max_alloy_spend)) {
      console.log(
        `[AI Admiral · Deterministic Engine · ${postureName}] Upgrading Aegis Shield on P#${upgradeable.id} (-${nextCost} Alloy within cap)...`,
      );
      const res = await submitOrder(server, kp, contract, owner, 2, Number(upgradeable.id), Number(upgradeable.id), 0);
      console.log(
        `[AI Admiral · Deterministic Engine] CONFIRMED Shield Upgrade TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
      );
      return;
    }
  }

  console.log(
    `[AI Admiral · Deterministic Engine] ${owned.length} owned world(s) evaluated (${postureName}) — standing by.`,
  );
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
  const llmProvider = getConfiguredLlmProvider();

  if (llmProvider) {
    const briefing = buildTacticalBriefing(
      latest.sequence,
      owner,
      doc,
      posture,
      postureName,
      ratio,
      owned,
      galaxy,
      fleets,
    );

    let llmResult: { provider: LlmProvider; order: LlmTacticalOrder } | null = null;
    try {
      llmResult = await askLlmTacticalOrder(briefing);
    } catch (err: any) {
      console.error(
        `[AI Admiral · LLM (${llmProvider})] Request failed (${err?.message || err}) — falling back to Deterministic Engine.`,
      );
      await runDeterministicStrategy(server, kp, contract, owner, doc, posture, postureName, ratio, owned, galaxy, fleets);
      return;
    }

    if (llmResult) {
      const { provider, order } = llmResult;
      console.log(
        `[AI Admiral · LLM (${provider})] ${order.action.toUpperCase()} (P#${order.fromPlanet} -> P#${order.toPlanet}, ships=${order.ships}) — ${order.reason}`,
      );

      if (order.action === 'hold') {
        console.log(`[AI Admiral · LLM (${provider})] Holding position.`);
        return;
      }

      const actionKind = order.action === 'dispatch' ? 0 : order.action === 'astral_drop' ? 1 : 2;
      const fromPlanet = order.fromPlanet;
      const toPlanet = actionKind === 0 ? order.toPlanet : order.fromPlanet;
      const ships = actionKind === 0 ? order.ships : 0;

      try {
        const res = await submitOrder(server, kp, contract, owner, actionKind, fromPlanet, toPlanet, ships);
        console.log(
          `[AI Admiral · LLM (${provider})] CONFIRMED On-Chain TX: https://stellar.expert/explorer/testnet/tx/${res.hash}`,
        );
        return;
      } catch (err: any) {
        console.warn(
          `[AI Admiral · LLM (${provider})] Soroban rejected the LLM's order on-chain (guardrails enforced): ${err?.message || err}`,
        );
        console.log(
          `[AI Admiral · Deterministic Engine] Falling back safely after on-chain rejection...`,
        );
        await runDeterministicStrategy(server, kp, contract, owner, doc, posture, postureName, ratio, owned, galaxy, fleets);
        return;
      }
    }
  }

  console.log(
    `[AI Admiral · Deterministic Engine] Evaluating ${owned.length} owned world(s) (${postureName})...`,
  );
  await runDeterministicStrategy(server, kp, contract, owner, doc, posture, postureName, ratio, owned, galaxy, fleets);
}

async function main() {
  const kp = process.env.AGENT_SECRET
    ? Keypair.fromSecret(process.env.AGENT_SECRET)
    : Keypair.random();
  const llmProvider = getConfiguredLlmProvider();

  console.log(`[AI Admiral Agent] Agent Public Key : ${kp.publicKey()}`);
  console.log(`[AI Admiral Agent] Target Contract  : ${CONTRACT_ID}`);
  console.log(
    `[AI Admiral Agent] Tactical Brain   : ${
      llmProvider ? `LLM (${llmProvider}) + Soroban Guardrails` : 'Deterministic Engine (zero-config fallback)'
    }`,
  );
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
