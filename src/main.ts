import '@fontsource-variable/rubik';
import '@fontsource-variable/unbounded';
import './style.css';
import {
  ACTIONS,
  BIOMES,
  DIFFICULTIES,
  FACTIONS,
  RELIC_HOLD_LEDGERS,
  STATION_COST,
  STATION_MAX_RANGE,
  maxStationsForPlanets,
  upgradeCost,
  type FactionId,
  type FleetMission,
  type UpgradeKind,
} from './defs';
import { calcTravelLedgers, checkBlackHoleHazard, effectiveDefense } from './galaxy';
import { computeFleetCommitment, randomSaltHex } from './crypto';
import { SpaceSound } from './audio';
import { Sim, segmentIntersectsCircle, type PlanetSim, type SimEvent } from './sim';
import {
  StellarBridge,
  explorerAccountUrl,
  explorerContractUrl,
  shortAddr,
  type TxRecord,
  type WalletPromptRequest,
} from './stellar';
import { GalaxyView } from './view';
import { buildHowToPlayCard } from './help';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const el = (tag: string, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const canvas = $('#c') as HTMLCanvasElement;
const hud = $('#hud');
const menu = $('#menu');

// Promote #toast to document.body so Title Screen & Modal notifications are never hidden inside #hud[hidden]
const toastPortal = document.getElementById('toast');
if (toastPortal && toastPortal.parentElement !== document.body) {
  document.body.appendChild(toastPortal);
}

let hideGlobalTip: () => void = () => {};
let checkGlobalTipTarget: () => void = () => {};

function initGlobalTooltips(): void {
  const tipEl = document.getElementById('global-tip');
  if (!tipEl) return;

  let activeTarget: HTMLElement | null = null;

  const isTargetInvalid = (target: HTMLElement): boolean => {
    if (!target.isConnected) return true;
    if ((target as HTMLButtonElement).disabled || target.matches(':disabled')) return true;
    if (target.getAttribute('aria-disabled') === 'true') return true;
    if (target.hidden || target.closest('[hidden]') !== null) return true;
    if (target.getClientRects().length === 0) return true;
    return false;
  };

  const hideTip = () => {
    activeTarget = null;
    tipEl.hidden = true;
    tipEl.style.opacity = '0';
    tipEl.textContent = '';
  };

  hideGlobalTip = hideTip;
  checkGlobalTipTarget = () => {
    if (!activeTarget) return;
    if (isTargetInvalid(activeTarget)) {
      hideTip();
      return;
    }
    const text = activeTarget.getAttribute('data-tip');
    if (!text) {
      hideTip();
    } else if (tipEl.textContent !== text) {
      tipEl.textContent = text;
    }
  };

  const showTip = (target: HTMLElement) => {
    if (isTargetInvalid(target)) {
      hideTip();
      return;
    }
    const text = target.getAttribute('data-tip');
    if (!text) {
      hideTip();
      return;
    }

    const rect = target.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hideTip();
      return;
    }

    activeTarget = target;
    tipEl.textContent = text;
    tipEl.hidden = false;
    tipEl.style.opacity = '1';

    const tipW = tipEl.offsetWidth;
    const tipH = tipEl.offsetHeight;
    const maxLeft = Math.max(10, window.innerWidth - tipW - 10);
    const left = Math.max(10, Math.min(rect.left + rect.width / 2 - tipW / 2, maxLeft));

    let top = rect.top - tipH - 8;
    if (top < 10) {
      top = Math.min(rect.bottom + 8, Math.max(10, window.innerHeight - tipH - 10));
    }

    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  };

  const findTipTarget = (node: EventTarget | null): HTMLElement | null => {
    if (!(node instanceof Element)) return null;
    const target = node.closest<HTMLElement>('[data-tip]:not([data-tip=""])');
    if (!target || isTargetInvalid(target)) return null;
    return target;
  };

  document.addEventListener('pointerover', (e) => {
    const target = findTipTarget(e.target);
    if (!target) {
      if (activeTarget) hideTip();
      return;
    }
    if (target !== activeTarget) showTip(target);
  });

  document.addEventListener('pointerout', (e) => {
    if (!activeTarget) return;
    if (e.relatedTarget instanceof Node && activeTarget.contains(e.relatedTarget)) return;
    hideTip();
  });

  document.addEventListener('focusin', (e) => {
    const target = findTipTarget(e.target);
    if (target) showTip(target);
  });

  document.addEventListener('focusout', (e) => {
    if (!activeTarget) return;
    if (e.relatedTarget instanceof Node && activeTarget.contains(e.relatedTarget)) return;
    hideTip();
  });

  document.addEventListener('pointerdown', hideTip, { capture: true });
  document.addEventListener('click', hideTip, { capture: true });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') hideTip();
    },
    { capture: true },
  );
  document.addEventListener('scroll', hideTip, { capture: true, passive: true });
  window.addEventListener('blur', hideTip);
  window.addEventListener('resize', hideTip);
}

initGlobalTooltips();

const snd = new SpaceSound();
const stellar = new StellarBridge();

let sim = new Sim(2026, 6_394_500, 1);
const view = new GalaxyView(canvas, sim);

const rawEnterSurfaceView = view.enterSurfaceView.bind(view);
const rawExitSurfaceView = view.exitSurfaceView.bind(view);

view.enterSurfaceView = (simArg: Sim, planetId: number): void => {
  if (!simArg.planets[planetId]) return;
  hideGlobalTip();
  if (view.shipCamFleetId >= 0 || hud.classList.contains('ship-cam')) {
    view.exitShipCam();
    hud.classList.remove('ship-cam');
    $('#ship-cam-bar').hidden = true;
  }
  view.setFollowPlanet(-1);
  targetMode = 'none';
  ptr.dragOriginPlanet = -1;
  $('#route-tip').hidden = true;
  rawEnterSurfaceView(simArg, planetId);
  hud.classList.toggle('surface-cam', view.surfacePlanetId >= 0);
  updateNomadBar();
  updateDock();
};

view.exitSurfaceView = (): void => {
  const wasSurface = view.surfacePlanetId >= 0 || hud.classList.contains('surface-cam');
  rawExitSurfaceView();
  hud.classList.remove('surface-cam');
  $('#surface-bar').hidden = true;
  if (wasSurface) {
    hideGlobalTip();
    if (view.goalDist < 28) view.goalDist = 95;
    updateNomadBar();
    updateDock();
  }
};

let mode: 'title' | 'spectate' | 'play' = 'title';
let gameKind: 'persistent' | 'practice' = 'persistent';
let paused = false;
let signing = false;
let playerFaction: FactionId = 1;
let enrolledFaction: FactionId | 0 = 0;
let enrolledOwner = '';
let enrolledContractId = '';
let difficulty = 1;
let dispatchRatio = 0.5;
let targetMode: 'none' | 'attack' | 'scout' | 'stealth' | 'nomad-invade' | 'station' = 'none';
let selected = new Set<number>();
let hovered = -1;

function playerTag(owner: string | null | undefined, faction: FactionId): string {
  if (faction === 0) return 'Unclaimed Frontier';
  const facShort = FACTIONS[faction]?.short || 'Empire';
  if (!owner) return facShort;
  if (owner === myAddr()) return `You (${facShort})`;
  if (owner.startsWith('G') && owner.length > 10) return `${facShort} [${shortAddr(owner)}]`;
  const cmdName = sim.commanders.get(owner)?.name;
  return cmdName ? `${facShort} [${cmdName}]` : `${facShort} [${owner}]`;
}

async function syncEnrolledCommander(): Promise<void> {
  const st = stellar.status;
  if (!st.ownerAddress || !st.contractId || !st.rpcConnected) {
    if (st.ownerAddress !== enrolledOwner || st.contractId !== enrolledContractId) {
      enrolledFaction = 0;
      enrolledOwner = st.ownerAddress;
      enrolledContractId = st.contractId;
    }
    return;
  }
  enrolledOwner = st.ownerAddress;
  enrolledContractId = st.contractId;
  const info = await stellar.fetchCommanderInfo(st.ownerAddress);
  if (!info) return;
  const prevEnrolled = enrolledFaction;
  if (info.joined && info.faction >= 1 && info.faction <= 4) {
    enrolledFaction = info.faction;
    playerFaction = info.faction;
  } else {
    enrolledFaction = 0;
  }
  if (prevEnrolled !== enrolledFaction && mode === 'title' && menu.classList.contains('on') && !menu.classList.contains('mid')) {
    showTitleMenu();
  }
}

function isCloudKeeperArmed(): boolean {
  const cloudAddr = stellar.cloudKeeperAddress;
  return Boolean(doctrine.active && cloudAddr && doctrine.delegateAgent === cloudAddr);
}

async function syncOnChainDoctrine(): Promise<void> {
  if (gameKind !== 'persistent' || !stellar.status.contractId || !stellar.status.ownerAddress) return;
  const onChain = await stellar.fetchAdmiralDoctrine(stellar.status.ownerAddress);
  if (!onChain) return;
  doctrine.active = onChain.active;
  doctrine.posture = onChain.posture;
  doctrine.autoDefendRatio = onChain.autoDefendRatio;
  doctrine.maxAlloySpend = onChain.maxAlloySpend;
  doctrine.maxAstralSpend = onChain.maxAstralSpend;
  doctrine.alloySpent = onChain.alloySpent;
  doctrine.astralSpent = onChain.astralSpent;
  doctrine.shipsDispatched = onChain.shipsDispatched;
  doctrine.delegateAgent = onChain.delegateAgent;
  doctrine.expiresLedger = onChain.expiresLedger;
  if (isCloudKeeperArmed() && !doctrine.lastAction.includes('Cloud 24/7')) {
    doctrine.lastAction = 'On-Chain Soroban Neural Admiral (8→8→4 Integer MLP) — Cloud 24/7 Keeper cranks it even when your tab is closed!';
  }
  $('#btn-admiral').classList.toggle('admiral-on', doctrine.active);
  $('#btn-admiral').textContent = doctrine.active ? 'AI: ON' : 'AI Admiral';
  updateAdmiralHud();
}

// On-Chain AI Admiral Doctrine state (stored in Soroban via set_admiral_doctrine)
const POSTURE_NAMES = ['Defensive', 'Expansionist', 'Relic Hunter', 'Aggressive Raider'];
let admiralBusy = false;
let lastAdmiralTxLedger = 0;
const doctrine = {
  active: false,
  posture: 0, // 0=Defensive, 1=Expansionist, 2=RelicHunter, 3=AggressiveRaider
  autoDefendRatio: 50,
  maxAlloySpend: 150,
  maxAstralSpend: 50,
  alloySpent: 0,
  astralSpent: 0,
  shipsDispatched: 0,
  delegateAgent: '',
  expiresLedger: 0,
  ttlLedgers: 1000,
  lastAction: 'Standby — arm On-Chain Soroban Neural Admiral (8→8→4 Integer MLP) with zero external API keys.',
  lastIdleKey: '',
  lastLedger: 0,
  log: [] as string[],
};

function recordAdmiralActivity(msg: string, addToLog = true, idleKey = ''): void {
  doctrine.lastAction = msg;
  doctrine.lastLedger = sim.ledger;
  if (addToLog) {
    doctrine.lastIdleKey = '';
    doctrine.log.unshift(`L#${sim.ledger}: ${msg}`);
    if (doctrine.log.length > 12) doctrine.log.length = 12;
  } else if (idleKey) {
    doctrine.lastIdleKey = idleKey;
  }
  updateAdmiralHud();
}

function updateAdmiralHud(): void {
  const box = $('#admiral-box');
  if (mode !== 'play') {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.classList.toggle('armed', doctrine.active);
  const cloudArmed = isCloudKeeperArmed();
  $('#admiral-state').textContent = doctrine.active
    ? cloudArmed
      ? `AI ADMIRAL · CLOUD 24/7 (${POSTURE_NAMES[doctrine.posture] || 'Defensive'})`
      : `AI ADMIRAL · ARMED (${POSTURE_NAMES[doctrine.posture] || 'Defensive'})`
    : 'AI ADMIRAL · STANDBY';
  $('#admiral-budget').textContent =
    `${doctrine.alloySpent}/${doctrine.maxAlloySpend}A · ${doctrine.astralSpent}/${doctrine.maxAstralSpend} $ASTRAL`;
  $('#admiral-act').textContent =
    cloudArmed && !doctrine.lastAction.includes('Cloud 24/7')
      ? 'On-Chain Soroban Neural Admiral (8→8→4 Integer MLP) — Cloud 24/7 Keeper cranks it even when your tab is closed!'
      : doctrine.lastAction;
}

function runAdmiralKeeperTick(): void {
  if (!doctrine.active || mode !== 'play') return;
  if (gameKind === 'persistent') {
    runPersistentAdmiralTick();
    return;
  }
  const owner = myAddr();
  const cmd = sim.commanders.get(owner);
  if (!cmd) return;
  const owned = sim.planets.filter((p) => p.owner === owner);
  if (!owned.length) {
    if (doctrine.lastIdleKey !== 'none') {
      recordAdmiralActivity('No controlled worlds under command.', false, 'none');
    }
    return;
  }

  const hostilesTo = (pid: number): number =>
    sim.fleets
      .filter((f) => f.toPlanet === pid && f.owner !== owner && f.mission === 0)
      .reduce((s, f) => s + (f.isStealth && !f.revealed ? Math.max(15, f.ships) : f.ships), 0);

  const routeSafe = (a: PlanetSim, b: PlanetSim, maxLoss = 0.25): boolean => {
    const hz = checkBlackHoleHazard(a.def.x, a.def.z, b.def.x, b.def.z, sim.blackHoles);
    return !hz.hit || hz.lossFraction <= maxLoss;
  };

  const tryAdmiralUpgrade = (p: PlanetSim, kind: UpgradeKind): boolean => {
    const act = ACTIONS[kind];
    const lvl = kind === 0 ? p.extractor : kind === 1 ? p.shipyard : kind === 2 ? p.shield : kind === 3 ? p.warpGate : 0;
    if (act.maxLvl > 0 && lvl >= act.maxLvl) return false;
    const cost = upgradeCost(kind, lvl);
    if (doctrine.alloySpent + cost.alloy > doctrine.maxAlloySpend) return false;
    if (cmd.alloy < cost.alloy || cmd.crystal < cost.crystal || cmd.flux < cost.flux) return false;
    if (sim.upgradePlanet(owner, p.id, kind) !== null) return false;
    doctrine.alloySpent += cost.alloy;
    const tierTxt = kind <= 2 ? ` T${lvl + 1}` : '';
    const msg = `[${POSTURE_NAMES[doctrine.posture]}] Built ${act.name}${tierTxt} on ${p.def.name} (-${cost.alloy}A)`;
    pushFeed(`AI Admiral: ${msg}`);
    recordAdmiralActivity(msg, true);
    drainSimEvents();
    return true;
  };

  let acted = false;
  let threatsSeen = 0;

  // Priority 1 (All Postures): Defend any threatened owned world within signed spending & scramble caps
  for (const p of owned) {
    const incomingThreat = hostilesTo(p.id);
    if (incomingThreat <= p.ships) continue;
    threatsSeen++;

    // Emergency $ASTRAL drop if within cap
    if (cmd.astral >= 25 && doctrine.astralSpent + 25 <= doctrine.maxAstralSpend) {
      if (sim.spendAstralBoost(owner, p.id) === null) {
        doctrine.astralSpent += 25;
        const msg = `Dropped +15 Vanguard ships at ${p.def.name} (-25 $ASTRAL)`;
        pushFeed(`AI Admiral: ${msg}`);
        recordAdmiralActivity(msg, true);
        drainSimEvents();
        acted = true;
        continue;
      }
    }

    // Scramble reinforcements from nearest safe world (strictly <= autoDefendRatio%)
    const helper = owned
      .filter((h) => h.id !== p.id && h.ships >= 10 && hostilesTo(h.id) === 0 && routeSafe(h, p, 0.35))
      .sort((a, b) => Math.hypot(a.def.x - p.def.x, a.def.z - p.def.z) - Math.hypot(b.def.x - p.def.x, b.def.z - p.def.z))[0];
    if (helper) {
      const send = Math.max(1, Math.floor(((helper.ships - 1) * doctrine.autoDefendRatio) / 100));
      const already = sim.fleets.some((f) => f.fromPlanet === helper.id && f.toPlanet === p.id && f.owner === owner);
      if (!already && send >= 3 && sim.dispatchFleet(owner, helper.id, p.id, send, 0).fleet) {
        const msg = `Scrambled ${send} ships: ${helper.def.name} → ${p.def.name}`;
        pushFeed(`AI Admiral: ${msg}`);
        recordAdmiralActivity(msg, true);
        drainSimEvents();
        acted = true;
      }
    }
  }

  // Priority 2: Execute distinct posture-specific strategy every 2 ledgers
  if (!acted && sim.ledger % 2 === 0) {
    const byRichness = [...owned].sort((a, b) => b.def.richness - a.def.richness);
    const byCoreProx = [...owned].sort(
      (a, b) => Math.hypot(a.def.x, a.def.z) - Math.hypot(b.def.x, b.def.z),
    );
    const byShips = [...owned].sort((a, b) => b.ships - a.ships);

    if (doctrine.posture === 0) {
      // Posture 0 (Defensive): Aegis Shields -> Extractors -> Shipyards -> Border garrison balance
      for (const p of byCoreProx) {
        if (p.shield < 3 && (acted = tryAdmiralUpgrade(p, 2))) break;
      }
      if (!acted) {
        for (const p of byRichness) {
          if (p.extractor < 3 && (acted = tryAdmiralUpgrade(p, 0))) break;
        }
      }
      if (!acted) {
        for (const p of byRichness) {
          if (p.shipyard < 3 && (acted = tryAdmiralUpgrade(p, 1))) break;
        }
      }
      if (!acted && owned.length >= 2) {
        const donor = byShips.find((p) => p.ships >= 34 && hostilesTo(p.id) === 0);
        const weak = [...owned]
          .filter((p) => donor && p.id !== donor.id && p.ships < 20 && routeSafe(donor, p, 0.15))
          .sort((a, b) => a.ships - b.ships)[0];
        if (donor && weak) {
          const already = sim.fleets.some((f) => f.toPlanet === weak.id && f.owner === owner);
          const send = Math.min(14, Math.max(5, Math.floor(((donor.ships - 10) * doctrine.autoDefendRatio) / 100)));
          if (!already && send >= 5 && sim.dispatchFleet(owner, donor.id, weak.id, send, 0).fleet) {
            const msg = `[Defensive] Fortified ${weak.def.name} with +${send} ships from ${donor.def.name}`;
            pushFeed(`AI Admiral: ${msg}`);
            recordAdmiralActivity(msg, true);
            drainSimEvents();
            acted = true;
          }
        }
      }
    } else if (doctrine.posture === 1) {
      // Posture 1 (Expansionist): Scout unsurveyed neighbors -> Capture weak neutral worlds -> Shipyards/Extractors
      const scoutSrc = byShips.find((p) => p.ships >= 10 && hostilesTo(p.id) === 0);
      if (scoutSrc) {
        const unsurveyed = sim.planets
          .filter(
            (cand) =>
              cand.owner === null &&
              cand.exploredBy === null &&
              routeSafe(scoutSrc, cand, 0.05) &&
              !sim.fleets.some((f) => f.toPlanet === cand.id && f.owner === owner),
          )
          .sort(
            (a, b) =>
              Math.hypot(a.def.x - scoutSrc.def.x, a.def.z - scoutSrc.def.z) -
              Math.hypot(b.def.x - scoutSrc.def.x, b.def.z - scoutSrc.def.z),
          )[0];
        if (unsurveyed && sim.dispatchFleet(owner, scoutSrc.id, unsurveyed.id, 3, 1).fleet) {
          const msg = `[Expansionist] Dispatched scouts: ${scoutSrc.def.name} → ${unsurveyed.def.name}`;
          pushFeed(`AI Admiral: ${msg}`);
          recordAdmiralActivity(msg, true);
          drainSimEvents();
          acted = true;
        }
      }

      if (!acted) {
        const atkSrc = byShips.find((p) => p.ships >= 22 && hostilesTo(p.id) === 0);
        if (atkSrc) {
          const send = Math.max(8, Math.floor((atkSrc.ships - 6) * 0.62));
          const neutralTarget = sim.planets
            .filter((cand) => {
              if (cand.owner !== null || !routeSafe(atkSrc, cand, 0.01)) return false;
              const dist = Math.hypot(cand.def.x - atkSrc.def.x, cand.def.z - atkSrc.def.z);
              if (dist > 260 && !atkSrc.def.lanes.includes(cand.id)) return false;
              const enRoute = sim.fleets
                .filter((f) => f.toPlanet === cand.id && f.owner === owner && f.mission === 0)
                .reduce((s, f) => s + f.ships, 0);
              const need = effectiveDefense(cand.ships, cand.shield, cand.def.biome) - enRoute;
              return need > 0 && send >= need * 1.1;
            })
            .sort((a, b) => {
              const scoreA = a.def.richness * 20 - Math.hypot(a.def.x - atkSrc.def.x, a.def.z - atkSrc.def.z) * 0.45 - a.ships;
              const scoreB = b.def.richness * 20 - Math.hypot(b.def.x - atkSrc.def.x, b.def.z - atkSrc.def.z) * 0.45 - b.ships;
              return scoreB - scoreA;
            })[0];

          if (neutralTarget && sim.dispatchFleet(owner, atkSrc.id, neutralTarget.id, send, 0).fleet) {
            const msg = `[Expansionist] Launched ${send} ships to claim ${neutralTarget.def.name}`;
            pushFeed(`AI Admiral: ${msg}`);
            recordAdmiralActivity(msg, true);
            drainSimEvents();
            acted = true;
          }
        }
      }

      if (!acted) {
        for (const p of byRichness) {
          if (p.shipyard < 2 && (acted = tryAdmiralUpgrade(p, 1))) break;
          if (p.extractor < 2 && (acted = tryAdmiralUpgrade(p, 0))) break;
        }
      }
    } else if (doctrine.posture === 2) {
      // Posture 2 (Relic Hunter): Warp Gates & Shipyards -> Assault / reinforce Core Pulsar Relics (orbitRing === 0)
      for (const p of byCoreProx) {
        if (p.warpGate === 0 && (acted = tryAdmiralUpgrade(p, 3))) break;
      }
      if (!acted) {
        const atkSrc = byShips.find((p) => p.ships >= 20 && hostilesTo(p.id) === 0);
        if (atkSrc) {
          const send = Math.max(9, Math.floor((atkSrc.ships - 6) * 0.68));
          const relicTargets = sim.planets
            .filter((cand) => {
              if (cand.owner === owner || cand.def.orbitRing > 1) return false;
              if (!routeSafe(atkSrc, cand, 0.25)) return false;
              const enRoute = sim.fleets
                .filter((f) => f.toPlanet === cand.id && f.owner === owner && f.mission === 0)
                .reduce((s, f) => s + f.ships, 0);
              const need = effectiveDefense(cand.ships, cand.shield, cand.def.biome) - enRoute;
              return need > 0 && send >= need * 1.05;
            })
            .sort((a, b) => {
              const rA = (a.def.orbitRing === 0 ? 120 : 30) - effectiveDefense(a.ships, a.shield, a.def.biome);
              const rB = (b.def.orbitRing === 0 ? 120 : 30) - effectiveDefense(b.ships, b.shield, b.def.biome);
              return rB - rA;
            });

          const target = relicTargets[0];
          if (target && sim.dispatchFleet(owner, atkSrc.id, target.id, send, 0).fleet) {
            const label = target.def.orbitRing === 0 ? 'Core Relic' : 'Inner Ring';
            const msg = `[Relic Hunter] Sent ${send} ships → ${label} ${target.def.name}`;
            pushFeed(`AI Admiral: ${msg}`);
            recordAdmiralActivity(msg, true);
            drainSimEvents();
            acted = true;
          }
        }
      }
      if (!acted) {
        for (const p of byCoreProx) {
          if (p.shipyard < 3 && (acted = tryAdmiralUpgrade(p, 1))) break;
          if (p.extractor < 2 && (acted = tryAdmiralUpgrade(p, 0))) break;
        }
      }
    } else if (doctrine.posture === 3) {
      // Posture 3 (Aggressive Raider): Cloaked Stealth Ambushes toward rival/neutral targets + Shipyard upgrades
      const raidSrc = byShips.find((p) => p.ships >= 22 && hostilesTo(p.id) === 0);
      if (raidSrc) {
        const send = Math.max(9, Math.floor((raidSrc.ships - 6) * 0.65));
        const raidTarget = sim.planets
          .filter((cand) => {
            if (cand.owner === owner || !routeSafe(raidSrc, cand, 0.1)) return false;
            const dist = Math.hypot(cand.def.x - raidSrc.def.x, cand.def.z - raidSrc.def.z);
            if (dist > 290 && !raidSrc.def.lanes.includes(cand.id)) return false;
            const already = sim.fleets.some((f) => f.toPlanet === cand.id && f.owner === owner);
            if (already) return false;
            const need = effectiveDefense(cand.ships, cand.shield, cand.def.biome);
            return send >= need * 1.06;
          })
          .sort((a, b) => {
            const rivalBonusA = a.owner !== null ? 35 : 0;
            const rivalBonusB = b.owner !== null ? 35 : 0;
            const sA = rivalBonusA + a.def.richness * 16 - Math.hypot(a.def.x - raidSrc.def.x, a.def.z - raidSrc.def.z) * 0.35;
            const sB = rivalBonusB + b.def.richness * 16 - Math.hypot(b.def.x - raidSrc.def.x, b.def.z - raidSrc.def.z) * 0.35;
            return sB - sA;
          })[0];

        if (raidTarget) {
          const saltHex = randomSaltHex();
          const placeholderCommit = saltHex;
          const out = sim.dispatchFleet(owner, raidSrc.id, raidTarget.id, send, 0, undefined, {
            commitHash: placeholderCommit,
            saltHex,
          });
          if (out.fleet) {
            const fleetRef = out.fleet;
            void computeFleetCommitment(send, saltHex).then((hash) => {
              fleetRef.commitHash = hash;
              rememberStealthSecret({
                toPlanet: raidTarget.id,
                ships: send,
                saltHex,
                commitHash: hash,
                arriveLedger: fleetRef.arriveLedger,
              });
            });
            const msg = `[Aggressive Raider] Cloaked ambush (${send} ships) → ${raidTarget.def.name}`;
            pushFeed(`AI Admiral: ${msg}`);
            recordAdmiralActivity(msg, true);
            drainSimEvents();
            acted = true;
          }
        }
      }

      if (!acted) {
        for (const p of byRichness) {
          if (p.shipyard < 3 && (acted = tryAdmiralUpgrade(p, 1))) break;
          if (p.extractor < 2 && (acted = tryAdmiralUpgrade(p, 0))) break;
        }
      }
    }
  }

  if (!acted) {
    const postureName = POSTURE_NAMES[doctrine.posture] || 'Defensive';
    const idleKey = `${doctrine.posture}:${threatsSeen}:${owned.length}`;
    if (doctrine.lastIdleKey !== idleKey) {
      recordAdmiralActivity(
        threatsSeen > 0
          ? `[${postureName}] Monitoring ${threatsSeen} threat(s) · gathering garrison/budget`
          : `[${postureName}] Live autopilot active across ${owned.length} world${owned.length === 1 ? '' : 's'} — ready for next window`,
        false,
        idleKey,
      );
    }
  }
}

function runPersistentAdmiralTick(): void {
  if (stellar.status.mode !== 'contract') {
    if (doctrine.lastIdleKey !== 'no-contract') {
      recordAdmiralActivity('Waiting for Soroban contract connection…', false, 'no-contract');
    }
    return;
  }

  if (doctrine.expiresLedger > 0 && sim.ledger > doctrine.expiresLedger) {
    if (doctrine.lastIdleKey !== 'expired') {
      recordAdmiralActivity(
        `Doctrine expired at L#${doctrine.expiresLedger.toLocaleString()} — open AI Admiral to re-arm.`,
        false,
        'expired',
      );
    }
    return;
  }

  const cloudAddr = stellar.cloudKeeperAddress;
  if (cloudAddr && doctrine.delegateAgent === cloudAddr) {
    const cloudKey = `cloud-247:${cloudAddr}`;
    if (doctrine.lastIdleKey !== cloudKey) {
      recordAdmiralActivity(
        'On-Chain Soroban Neural Admiral (8→8→4 Integer MLP) — Cloud 24/7 Keeper cranks it even when your tab is closed!',
        false,
        cloudKey,
      );
    } else {
      updateAdmiralHud();
    }
    return;
  }

  const browserAgent = stellar.delegatedAgentAddress;
  if (!doctrine.delegateAgent || !browserAgent || doctrine.delegateAgent !== browserAgent) {
    const extLabel = doctrine.delegateAgent ? shortAddr(doctrine.delegateAgent) : 'Unset';
    const extKey = `external-cli:${doctrine.delegateAgent}`;
    if (doctrine.lastIdleKey !== extKey) {
      recordAdmiralActivity(
        `External CLI Agent (${extLabel}) authorized — waiting for CLI TXs`,
        false,
        extKey,
      );
    } else {
      updateAdmiralHud();
    }
    return;
  }

  if (admiralBusy) return;
  if (lastAdmiralTxLedger > 0 && sim.ledger - lastAdmiralTxLedger < 3) return;

  const owner = myAddr();
  const owned = sim.planets.filter((p) => p.owner === owner);
  if (!owned.length) {
    if (doctrine.lastIdleKey !== 'persistent-none') {
      recordAdmiralActivity('No controlled worlds under on-chain command.', false, 'persistent-none');
    }
    return;
  }

  const postureName = POSTURE_NAMES[doctrine.posture] || 'Defensive';
  admiralBusy = true;
  lastAdmiralTxLedger = sim.ledger;
  recordAdmiralActivity(`[${postureName}] Evaluating On-Chain Soroban Neural Admiral (8→8→4 MLP)…`, false);

  void stellar
    .executeNeuralAdmiralTurnOnChain()
    .then((res) => {
      if (res.ok && (res.neuralResult ?? 0) === 0) {
        const idleKey = `p-neural-hold:${doctrine.posture}:${owned.length}`;
        if (doctrine.lastIdleKey !== idleKey) {
          recordAdmiralActivity(
            `[${postureName}] On-Chain Neural Admiral (${shortAddr(browserAgent)}) chose HOLD`,
            false,
            idleKey,
          );
        }
        return;
      }

      if (res.ok) {
        lastAdmiralTxLedger = res.ledger || sim.ledger;
        const actionCode = res.neuralResult ?? 1;
        recordAdmiralActivity(
          `[${postureName}] On-Chain Neural Admiral executed action #${actionCode}`,
          true,
        );
        pushFeed(
          `On-Chain Neural Admiral: executed action #${actionCode}`,
          res.txHash ? `https://stellar.expert/explorer/testnet/tx/${res.txHash}` : undefined,
          res.txHash ? 'TX' : undefined,
        );
        void syncOnChainDoctrine();
      } else {
        const errShort = (res.error || 'Guardrail check').slice(0, 68);
        recordAdmiralActivity(`On-chain neural check: ${errShort}`, false);
        void syncOnChainDoctrine();
      }
    })
    .finally(() => {
      admiralBusy = false;
    });
}

const ptr = {
  down: false,
  button: 0,
  sx: 0,
  sy: 0,
  x: 0,
  y: 0,
  moved: false,
  dragOriginPlanet: -1,
};
const keys = new Set<string>();

// ---- Live Galaxy & Stellar TX Feed ----
interface FeedItem { text: string; url?: string; linkText?: string; }
const feedItems: FeedItem[] = [];
function pushFeed(text: string, url?: string, linkText?: string): void {
  feedItems.unshift({ text, url, linkText });
  if (feedItems.length > 7) feedItems.length = 7;
  const ul = $('#feed-list');
  ul.replaceChildren();
  for (const item of feedItems) {
    const li = el('li');
    li.append(el('span', '', item.text));
    if (item.url) {
      const a = el('a', '', item.linkText || 'TX ↗') as HTMLAnchorElement;
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      li.append(a);
    }
    ul.append(li);
  }
}

let toastUntilMs = 0;
function toast(msg: string, sec = 2.8): void {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  toastUntilMs = performance.now() + sec * 1000;
}

let bannerUntilMs = 0;
let lastCaptureBannerKey = '';
function banner(title: string, sub = '', sec = 3.2): void {
  const b = $('#banner');
  b.children[0].textContent = title;
  b.children[1].textContent = sub;
  b.classList.add('on');
  bannerUntilMs = performance.now() + sec * 1000;
}

function myAddr(): string {
  return stellar.activePlayerAddress;
}

function myHomePlanetId(): number {
  const mine = sim.planets.find((p) => p.owner === myAddr());
  return mine ? mine.id : sim.homeworldForFaction(playerFaction);
}

let lastMyWorldsSig = '';
const collapsedSystems = new Set<number>();
const collapsedSpectateEmpires = new Set<string>();
const seenSpectatorEventIds = new Set<string>();
let spectatorEventsBusy = false;

async function loadSpectatorEvents(): Promise<void> {
  if (mode !== 'spectate' || spectatorEventsBusy || !stellar.status.contractId) return;
  spectatorEventsBusy = true;
  try {
    const events = await stellar.fetchRecentContractEvents();
    if (mode !== 'spectate') return;
    const fresh = events.filter((ev) => !seenSpectatorEventIds.has(ev.id));
    for (let i = fresh.length - 1; i >= 0; i--) {
      const ev = fresh[i];
      seenSpectatorEventIds.add(ev.id);
      pushFeed(ev.summary, ev.url, `L#${ev.ledger} ↗`);
    }
  } finally {
    spectatorEventsBusy = false;
  }
}

let hideLabels = false;
let hideHudUi = false;

/** Toggle 3D planet and fleet labels visibility. */
function toggleLabels(): void {
  hideLabels = !hideLabels;
  $('#labels').hidden = hideLabels;
  $('#fleet-labels').hidden = hideLabels;
  const txt = hideLabels ? 'Labels: OFF' : 'Labels';
  $('#btn-labels').textContent = txt;
  $('#btn-spec-labels').textContent = txt;
  snd.fx('ui');
}

/** Set whether the HUD panels are hidden for a clean galaxy view. */
function setHudUiHidden(next: boolean): void {
  hideGlobalTip();
  hideHudUi = next;
  hud.classList.toggle('hud-hidden', hideHudUi);
  $('#btn-show-ui').hidden = !hideHudUi;
}

/** Toggle HUD panels visibility for a clean view. */
function toggleHudUi(): void {
  setHudUiHidden(!hideHudUi);
  snd.fx('ui');
}

/** Return all planets owned by the active player, with homeworld first then ascending ID. */
function getMyOwnedPlanets() {
  const addr = myAddr();
  const homeId = sim.homeworldForFaction(playerFaction);
  return sim.planets
    .filter((p) => p.owner === addr)
    .sort((a, b) => (a.id === homeId ? -1 : b.id === homeId ? 1 : a.id - b.id));
}

/** Smoothly focus the camera on a planet without changing selection. */
function focusPlanet(planetId: number, zoomDist = 135): void {
  view.focusPlanet(sim, planetId, zoomDist);
}

/** Select a planet, exit Surface View if active, smoothly center camera on it, and refresh dock. */
function selectAndFocusPlanet(planetId: number, zoomDist = 135): void {
  selected.clear();
  selected.add(planetId);
  if (view.followPlanetId >= 0 && view.followPlanetId !== planetId) {
    view.setFollowPlanet(-1);
  }
  if (view.surfacePlanetId >= 0) view.exitSurfaceView();
  focusPlanet(planetId, zoomDist);
  snd.fx('select');
  updateDock();
}

/** Cycle through controlled planets in order (+1 next, -1 prev). */
function cycleControlledPlanet(dir: 1 | -1): void {
  if (mode !== 'play') return;
  const owned = getMyOwnedPlanets();
  if (owned.length === 0) return;
  const curId = [...selected][0];
  const idx = owned.findIndex((p) => p.id === curId);
  const nextIdx = idx === -1 ? (dir === 1 ? 0 : owned.length - 1) : (idx + dir + owned.length) % owned.length;
  selectAndFocusPlanet(owned[nextIdx].id, 135);
}

/** Focus the currently selected owned planet, or the first owned planet if none is selected. */
function focusHomeOrSelectedOwned(): void {
  const owned = getMyOwnedPlanets();
  if (owned.length === 0) {
    view.focusPlanet(sim, myHomePlanetId(), 135);
    return;
  }
  const curId = [...selected][0];
  const curOwned = owned.find((p) => p.id === curId);
  selectAndFocusPlanet((curOwned ?? owned[0]).id, 135);
}

/** Focus the camera on a Star System's live orbital position at system-wide zoom. */
function focusStarSystem(systemId: number, fallbackPlanets: PlanetSim[]): void {
  const sys = sim.systems[systemId];
  if (!sys) return;
  if (view.surfacePlanetId >= 0) {
    view.exitSurfaceView();
    updateDock();
  }
  const sysPlanetIds = sys.planetIds.length > 0 ? sys.planetIds : fallbackPlanets.map((p) => p.id);
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (const pid of sysPlanetIds) {
    const lp = view.planetLivePos[pid];
    if (lp) {
      sx += lp.x;
      sy += lp.y;
      sz += lp.z;
      count++;
    }
  }
  if (count > 0) {
    view.focusPoint(sx / count, sy / count, sz / count, 195);
  } else {
    view.focusPoint(sys.x, sys.y, sys.z, 195);
  }
  snd.fx('select');
}

/** Update the compact My Worlds / Live Empires navigator panel when its signature changes. */
function updateMyWorldsPanel(): void {
  const panel = $('#my-worlds');
  if (mode !== 'play' && mode !== 'spectate') {
    panel.hidden = true;
    lastMyWorldsSig = '';
    return;
  }

  const prevBtn = $('#btn-prev-world');
  const nextBtn = $('#btn-next-world');
  prevBtn.hidden = mode === 'spectate';
  nextBtn.hidden = mode === 'spectate';

  if (mode === 'spectate') {
    panel.hidden = false;
    const byOwner = new Map<string, PlanetSim[]>();
    for (const p of sim.planets) {
      if (!p.owner) continue;
      const group = byOwner.get(p.owner);
      if (group) group.push(p);
      else byOwner.set(p.owner, [p]);
    }

    const empires = [...byOwner.entries()]
      .map(([owner, planets]) => {
        const sortedPlanets = [...planets].sort((a, b) => b.ships - a.ships || a.id - b.id);
        const totalShips = sortedPlanets.reduce((sum, p) => sum + p.ships, 0);
        const hasMothership = sim.motherships.some((m) => m.alive && m.owner === owner);
        return { owner, planets: sortedPlanets, totalShips, hasMothership };
      })
      .sort((a, b) => b.planets.length - a.planets.length || b.totalShips - a.totalShips);

    const curSel = [...selected][0] ?? -1;
    const threatened = new Set<number>();
    for (const f of sim.fleets) {
      if (f.mission === 0 && (!f.isStealth || f.revealed)) {
        const target = sim.planets[f.toPlanet];
        if (target && target.owner !== f.owner) threatened.add(f.toPlanet);
      }
    }

    const collapsedKey = [...collapsedSpectateEmpires].sort().join(',');
    const sig = `spectate||${collapsedKey}||${curSel}||${empires
      .map(
        (e) =>
          `${e.owner}:${e.hasMothership ? 1 : 0}:${e.planets
            .map((p) => `${p.id}:${p.ships}:${threatened.has(p.id) ? 1 : 0}`)
            .join(',')}`,
      )
      .join('|')}`;
    if (sig === lastMyWorldsSig) return;
    lastMyWorldsSig = sig;

    $('#my-worlds-title').textContent = `LIVE EMPIRES (${empires.length})`;
    const list = $('#my-worlds-list');

    if (empires.length === 0) {
      list.replaceChildren(el('div', 'my-worlds-empty', 'No active empires yet — join to claim the first world!'));
      return;
    }

    const groups: HTMLElement[] = [];
    for (const emp of empires) {
      const { owner, planets, totalShips, hasMothership } = emp;
      const faction = planets[0].faction;
      const fac = FACTIONS[faction];
      const isCollapsed = collapsedSpectateEmpires.has(owner);
      const hasThreat = planets.some((p) => threatened.has(p.id));

      const groupEl = el('div', 'sys-group');
      const headEl = el('div', 'sys-head');

      const toggleBtn = el('button', 'sys-toggle', isCollapsed ? '▸' : '▾') as HTMLButtonElement;
      toggleBtn.type = 'button';
      toggleBtn.title = isCollapsed ? 'Expand empire' : 'Collapse empire';
      toggleBtn.onclick = () => {
        if (collapsedSpectateEmpires.has(owner)) collapsedSpectateEmpires.delete(owner);
        else collapsedSpectateEmpires.add(owner);
        snd.fx('ui');
        updateMyWorldsPanel();
      };

      const focusBtn = el('button', 'sys-focus-btn') as HTMLButtonElement;
      focusBtn.type = 'button';
      focusBtn.title = `Focus ${fac.short} [${shortAddr(owner)}]`;

      const titleWrap = el('span', 'sys-title-wrap');
      const dot = el('span', 'sys-dot');
      dot.style.background = fac.color;
      dot.style.boxShadow = `0 0 6px ${fac.color}`;
      const empName = el('span', 'sys-name', `${fac.short} [${shortAddr(owner)}] (${planets.length})`);
      titleWrap.append(dot, empName);

      const empMeta = el('span', 'sys-meta');
      if (hasMothership) {
        const ms = el('span', 'world-mothership', '🚀');
        ms.title = 'Active Mothership';
        empMeta.append(ms);
      }
      if (hasThreat) {
        const threat = el('span', 'world-threat', '⚔');
        threat.title = 'Empire world under attack!';
        empMeta.append(threat);
      }
      empMeta.append(el('span', 'world-ships', `🛡 ${totalShips}`));

      focusBtn.append(titleWrap, empMeta);
      focusBtn.onclick = () => selectAndFocusPlanet(planets[0].id, 165);

      headEl.append(toggleBtn, focusBtn);
      groupEl.append(headEl);

      if (!isCollapsed) {
        const planetsWrap = el('div', 'sys-planets');
        for (const p of planets) {
          const btn = el('button', p.id === curSel ? 'world-pill active' : 'world-pill') as HTMLButtonElement;
          btn.type = 'button';
          const name = el('span', 'world-name', p.def.name);
          const meta = el('span', 'world-meta');
          if (threatened.has(p.id)) {
            const threat = el('span', 'world-threat', '⚔');
            threat.title = 'Enemy fleet incoming!';
            meta.append(threat);
          }
          meta.append(el('span', 'world-ships', `🛡 ${p.ships}`));
          btn.append(name, meta);
          btn.onclick = () => selectAndFocusPlanet(p.id, 135);
          planetsWrap.append(btn);
        }
        groupEl.append(planetsWrap);
      }

      groups.push(groupEl);
    }

    list.replaceChildren(...groups);
    return;
  }

  const owned = getMyOwnedPlanets();
  if (owned.length === 0) {
    panel.hidden = true;
    lastMyWorldsSig = '';
    return;
  }
  panel.hidden = false;

  const addr = myAddr();
  const threatened = new Set<number>();
  for (const f of sim.fleets) {
    if (f.owner !== addr && f.mission === 0 && (!f.isStealth || f.revealed)) {
      threatened.add(f.toPlanet);
    }
  }

  const curSel = [...selected][0] ?? -1;
  const collapsedKey = [...collapsedSystems].sort((a, b) => a - b).join(',');
  const sig = `play||${collapsedKey}||${owned
    .map((p) => `${p.id}:${p.ships}:${p.id === curSel ? 1 : 0}:${threatened.has(p.id) ? 1 : 0}`)
    .join('|')}`;
  if (sig === lastMyWorldsSig) return;
  lastMyWorldsSig = sig;

  const bySystem = new Map<number, PlanetSim[]>();
  for (const p of owned) {
    const group = bySystem.get(p.def.systemId);
    if (group) group.push(p);
    else bySystem.set(p.def.systemId, [p]);
  }

  $('#my-worlds-title').textContent = `MY WORLDS (${owned.length})`;
  const list = $('#my-worlds-list');
  const groups: HTMLElement[] = [];

  for (const [sysId, planetsInSys] of bySystem) {
    const sys = sim.systems[sysId];
    const isCollapsed = collapsedSystems.has(sysId);
    const totalShips = planetsInSys.reduce((sum, p) => sum + p.ships, 0);
    const hasThreat = planetsInSys.some((p) => threatened.has(p.id));
    const starHex = sys ? `#${sys.color.toString(16).padStart(6, '0')}` : '#ffd166';

    const groupEl = el('div', 'sys-group');
    const headEl = el('div', 'sys-head');

    const toggleBtn = el('button', 'sys-toggle', isCollapsed ? '▸' : '▾') as HTMLButtonElement;
    toggleBtn.type = 'button';
    toggleBtn.title = isCollapsed ? 'Expand system' : 'Collapse system';
    toggleBtn.onclick = () => {
      if (collapsedSystems.has(sysId)) collapsedSystems.delete(sysId);
      else collapsedSystems.add(sysId);
      snd.fx('ui');
      updateMyWorldsPanel();
    };

    const focusBtn = el('button', 'sys-focus-btn') as HTMLButtonElement;
    focusBtn.type = 'button';
    focusBtn.title = `Center camera on ${sys?.name ?? 'Star System'}`;

    const titleWrap = el('span', 'sys-title-wrap');
    const dot = el('span', 'sys-dot');
    dot.style.background = starHex;
    dot.style.boxShadow = `0 0 6px ${starHex}`;
    const sysName = el('span', 'sys-name', `${sys?.name ?? `System ${sysId}`} (${planetsInSys.length})`);
    titleWrap.append(dot, sysName);

    const sysMeta = el('span', 'sys-meta');
    if (hasThreat) {
      const threat = el('span', 'world-threat', '⚔');
      threat.title = 'Enemy fleet incoming in this system!';
      sysMeta.append(threat);
    }
    sysMeta.append(el('span', 'world-ships', `🛡 ${totalShips}`));

    focusBtn.append(titleWrap, sysMeta);
    focusBtn.onclick = () => focusStarSystem(sysId, planetsInSys);

    headEl.append(toggleBtn, focusBtn);
    groupEl.append(headEl);

    if (!isCollapsed) {
      const planetsWrap = el('div', 'sys-planets');
      for (const p of planetsInSys) {
        const btn = el('button', p.id === curSel ? 'world-pill active' : 'world-pill') as HTMLButtonElement;
        btn.type = 'button';
        const name = el('span', 'world-name', p.def.name);
        const meta = el('span', 'world-meta');
        if (threatened.has(p.id)) {
          const threat = el('span', 'world-threat', '⚔');
          threat.title = 'Enemy fleet incoming!';
          meta.append(threat);
        }
        meta.append(el('span', 'world-ships', `🛡 ${p.ships}`));
        btn.append(name, meta);
        btn.onclick = () => selectAndFocusPlanet(p.id, 135);
        planetsWrap.append(btn);
      }
      groupEl.append(planetsWrap);
    }

    groups.push(groupEl);
  }

  list.replaceChildren(...groups);
}

// ---- Mandatory Wallet Confirmation Popup ----
stellar.onConfirmPrompt = (req: WalletPromptRequest) =>
  new Promise<boolean>((resolve) => {
    hideGlobalTip();
    signing = true;
    const modal = $('#wallet-modal');
    $('#wm-net').textContent = req.network;
    $('#wm-title').textContent = req.title;
    $('#wm-op-name').textContent = req.operation;
    $('#wm-signer').textContent = req.signer.startsWith('G') ? shortAddr(req.signer) : req.signer;
    $('#wm-fee').textContent = req.estimatedFee;
    $('#wm-note').textContent =
      req.walletKind === 'varial'
        ? 'Approving opens your Varial Wallet extension popup to sign this transaction.'
        : 'Confirming signs and broadcasts this action to Stellar Testnet before executing in-game.';

    const ul = $('#wm-details');
    ul.replaceChildren(...req.details.map((d) => el('li', '', `• ${d}`)));
    modal.hidden = false;

    const finish = (ok: boolean) => {
      hideGlobalTip();
      modal.hidden = true;
      signing = false;
      resolve(ok);
    };
    $('#wm-confirm').onclick = () => finish(true);
    $('#wm-reject').onclick = () => finish(false);
  });

function shouldAutoRevealStealth(): boolean {
  return gameKind === 'practice' || stellar.status.mode !== 'contract';
}

// ---- Stellar Blockchain Sync ----
stellar.onLedger = (seq, avgSec, ledgerMs, protocolVersion) => {
  sim.ledgerSeconds = avgSec;
  sim.ledgerMs = ledgerMs;
  sim.protocolVersion = protocolVersion;
  const keepRunning = gameKind === 'persistent' || (!paused && !signing);
  if (mode === 'play' && keepRunning) {
    if (Math.abs(seq - sim.ledger) > 20) sim.rebaseLedger(seq);
    else if (seq > sim.ledger) {
      sim.advanceToLedger(seq, gameKind === 'practice', shouldAutoRevealStealth());
      runAdmiralKeeperTick();
      drainSimEvents();
    }
  } else if (mode === 'spectate' && stellar.status.mode !== 'contract') {
    if (Math.abs(seq - sim.ledger) > 20) sim.rebaseLedger(seq);
    else if (seq > sim.ledger) {
      sim.advanceToLedger(seq, false, true);
      drainSimEvents();
    }
  } else if (mode === 'title') {
    sim.rebaseLedger(seq);
  }
  updateLedgerHud();
  if (stellar.status.rpcConnected && stellar.status.ownerAddress && (stellar.status.ownerAddress !== enrolledOwner || stellar.status.contractId !== enrolledContractId)) {
    void syncEnrolledCommander();
  }
  if (mode === 'title' && menu.classList.contains('on') && !menu.classList.contains('mid')) {
    refreshTitleStatus();
  }
};

stellar.onStatus = () => {
  updateLedgerHud();
  if (stellar.status.rpcConnected && stellar.status.ownerAddress && (stellar.status.ownerAddress !== enrolledOwner || stellar.status.contractId !== enrolledContractId)) {
    void syncEnrolledCommander();
  }
  if (mode === 'title' && menu.classList.contains('on') && !menu.classList.contains('mid')) {
    refreshTitleStatus();
  }
};

stellar.onTxUpdate = (tx: TxRecord) => {
  if (tx.status === 'confirmed' && tx.url) {
    pushFeed(tx.action, tx.url, `L#${tx.ledger} ↗`);
  } else if (tx.status === 'rejected') {
    pushFeed(`Cancelled: ${tx.action.replace(' (cancelled)', '')}`);
  } else if (tx.status === 'failed' && tx.error) {
    pushFeed(`TX error: ${tx.error.slice(0, 30)}`);
  }
};

stellar.onChainSnapshot = (snap) => {
  // Always keep the live galaxy up to date in title, spectator, AND persistent play!
  if (stellar.status.mode === 'contract' && (mode !== 'play' || gameKind === 'persistent')) {
    sim.applyOnChainSnapshot(snap.ledger, snap.totalBattles, snap.planets, snap.fleets, snap.motherships, snap.stations);
    const me = myAddr();
    for (const fl of sim.fleets) {
      if (fl.isStealth && !fl.revealed && fl.owner === me && (!fl.saltHex || fl.ships <= 0)) {
        const commitLower = fl.commitHash?.toLowerCase();
        const sec =
          (commitLower ? stealthSecrets.find((s) => s.commitHash.toLowerCase() === commitLower) : undefined) ??
          stealthSecrets.find((s) => s.toPlanet === fl.toPlanet);
        if (sec) {
          fl.saltHex = sec.saltHex;
          if (sec.ships > 0) fl.ships = sec.ships;
          if (!fl.commitHash && sec.commitHash) fl.commitHash = sec.commitHash;
        }
      }
    }
    if (snap.commander && mode === 'play') {
      const cmd = sim.commanders.get(myAddr());
      if (cmd) {
        cmd.alloy = snap.commander.alloy;
        cmd.crystal = snap.commander.crystal;
        cmd.flux = snap.commander.flux;
        cmd.astral = snap.commander.astral;
        cmd.shardId = snap.commander.shardId;
      }
    }
    if (mode === 'play' || mode === 'spectate') {
      if (mode === 'play' && gameKind === 'persistent' && doctrine.active && snap.ledger % 4 === 0) {
        void syncOnChainDoctrine();
      }
      drainSimEvents();
      updateDock();
    } else {
      sim.events.length = 0;
    }
  }
};

// Local stealth secret cache (persisted across reloads) so players can reveal arrived stealth fleets on Soroban
interface StealthSecret {
  toPlanet: number;
  ships: number;
  saltHex: string;
  commitHash: string;
  arriveLedger: number;
}
const STEALTH_STORAGE_KEY = 'sc.stealth.secrets';
function loadStealthSecrets(): StealthSecret[] {
  try {
    const raw = localStorage.getItem(STEALTH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function persistStealthSecrets(): void {
  try {
    localStorage.setItem(STEALTH_STORAGE_KEY, JSON.stringify(stealthSecrets.slice(-24)));
  } catch {
    // ignore storage quota errors
  }
}
const stealthSecrets: StealthSecret[] = loadStealthSecrets();
function rememberStealthSecret(sec: StealthSecret): void {
  stealthSecrets.push({ ...sec, commitHash: sec.commitHash.toLowerCase() });
  persistStealthSecrets();
}

/** Reset all transient camera sub-modes (Ship Bridge, Surface, Follow, Station/Target preview) cleanly. */
function resetCameraModes(): void {
  hideGlobalTip();
  view.exitShipCam();
  view.exitSurfaceView();
  view.setFollowPlanet(-1);
  view.setPreviewRoute(-1, -1, 0);
  view.setStationBuildMode(false, '');
  targetMode = 'none';
  ptr.down = false;
  ptr.dragOriginPlanet = -1;
  hud.classList.remove('ship-cam', 'surface-cam');
  $('#ship-cam-bar').hidden = true;
  $('#surface-bar').hidden = true;
  $('#route-tip').hidden = true;
}

// ---- Match Lifecycle ----
function enterSpectatorMode(): void {
  snd.start();
  resetCameraModes();
  setHudUiHidden(false);
  mode = 'spectate';
  gameKind = 'persistent';
  stellar.practiceLocalOnly = false;
  paused = false;
  selected.clear();
  seenSpectatorEventIds.clear();
  feedItems.length = 0;
  closeMenu();
  hud.hidden = false;
  hud.classList.add('spectating');
  $('#tl').hidden = false;
  $('#res').hidden = true;
  $('#tr').hidden = false;
  $('#top-actions').hidden = true;
  $('#admiral-box').hidden = true;
  $('#feed').hidden = false;
  $('#tc').hidden = true;
  $('#spectate-bar').hidden = false;
  $('#nomad-bar').hidden = true;
  lastNomadKey = 'hidden';
  $('#hint').textContent =
    'Spectator Mode · Left-drag Pan · Right-drag Orbit · Scroll Zoom · Click planet to inspect · Double-click (or click Surface View) to land';
  const claimed = sim.planets.filter((p) => p.faction !== 0).length;
  pushFeed(`Spectating live galaxy (L#${sim.ledger.toLocaleString()} · ${claimed}/${sim.planets.length} worlds claimed)`);
  if (stellar.status.contractId) void stellar.fetchContractGalaxy();
  void loadSpectatorEvents();
  updateMyWorldsPanel();
  updateDock();
}

async function startNewMatch(kind: 'persistent' | 'practice' = 'persistent'): Promise<void> {
  snd.start();
  // Prevent accidental entry into the live Persistent Galaxy without an explicit wallet choice!
  if (kind === 'persistent' && stellar.status.walletKind === 'none') {
    toast('Connect Varial Wallet or explicitly choose Instant Testnet Key first!', 4);
    const wp = menu.querySelector('.wallet-panel');
    if (wp) wp.classList.add('warn');
    return;
  }

  gameKind = kind;
  stellar.practiceLocalOnly = kind === 'practice';
  const startL = stellar.status.latestLedger || 6_394_500;
  const addr = myAddr();
  if (kind === 'persistent' && enrolledFaction !== 0) {
    playerFaction = enrolledFaction;
  }

  const candidateSim = new Sim(2026, startL, difficulty);
  let homeId = candidateSim.homeworldForFaction(playerFaction);
  let homeName = candidateSim.planets[homeId].def.name;

  if (
    kind === 'persistent' &&
    stellar.status.mode === 'contract' &&
    sim.planets[homeId]?.owner &&
    sim.planets[homeId]?.owner !== addr
  ) {
    const freeHome =
      sim.planets.find((p) => p.owner === null && p.def.biome !== 4) ??
      sim.planets.find((p) => p.owner === null);
    if (freeHome) {
      homeId = freeHome.id;
      homeName = freeHome.def.name;
    }
  }

  let alreadyJoinedWithPlanets = false;
  let joinTxHash: string | undefined;

  if (kind === 'persistent' && enrolledFaction !== 0 && stellar.status.contractId) {
    sim = candidateSim;
    await stellar.fetchContractGalaxy();
    const ownedOnChain = sim.planets.filter((p) => p.owner === addr);
    if (ownedOnChain.length > 0) {
      alreadyJoinedWithPlanets = true;
      homeId = ownedOnChain[0].id;
      homeName = ownedOnChain[0].def.name;
    }
  }

  if (!alreadyJoinedWithPlanets) {
    // Require explicit wallet confirmation to claim your homeworld & enter the galaxy!
    const res = await stellar.confirmAndJoinGalaxy(playerFaction, homeId, homeName);
    if (!res.ok) {
      toast(res.rejected ? 'Join cancelled in wallet.' : res.error || 'Could not confirm join TX', 3.4);
      return;
    }
    joinTxHash = res.txHash;
    sim = candidateSim;
    if (kind === 'persistent' && stellar.status.mode === 'contract') {
      enrolledFaction = playerFaction;
    }
  }

  resetCameraModes();
  setHudUiHidden(false);
  snd.playing = true;
  paused = false;
  admiralBusy = false;
  lastAdmiralTxLedger = 0;
  mode = 'play';
  targetMode = 'none';
  selected.clear();
  feedItems.length = 0;

  hud.classList.remove('spectating', 'ship-cam', 'surface-cam');
  $('#tl').hidden = false;
  $('#res').hidden = false;
  $('#tr').hidden = false;
  $('#top-actions').hidden = false;
  $('#feed').hidden = false;
  $('#tc').hidden = false;
  $('#spectate-bar').hidden = true;
  $('#hint').textContent =
    'Left-click planet · Drag or Right-click to dispatch · Scroll in closely (or Double-click) to land on Surface View · Every action confirms in Wallet';

  const cmdName =
    stellar.status.walletKind !== 'none'
      ? `${FACTIONS[playerFaction].short} (${shortAddr(addr)})`
      : FACTIONS[playerFaction].name;

  if (alreadyJoinedWithPlanets) {
    if (!sim.commanders.has(addr)) {
      sim.commanders.set(addr, {
        address: addr,
        name: cmdName,
        faction: playerFaction,
        shardId: 1,
        alloy: 0,
        crystal: 0,
        flux: 0,
        astral: 0,
        isBot: false,
        joinedLedger: sim.ledger,
        planetsCaptured: sim.planets.filter((p) => p.owner === addr).length,
        planetsExplored: 0,
        shipsLaunched: 0,
      });
    }
  } else {
    sim.joinCommander(addr, cmdName, playerFaction, false, homeId);
  }
  if (kind === 'practice') {
    sim.populateBots(4);
  }
  sim.events.length = 0;

  // In persistent mode, immediately sync live galaxy state from Soroban so auto-assigned homeworld & commander are focused
  let focusId = homeId;
  if (kind === 'persistent' && stellar.status.contractId) {
    await stellar.fetchContractGalaxy();
    const ownedOnChain = sim.planets.find((p) => p.owner === addr);
    if (ownedOnChain) focusId = ownedOnChain.id;
    void syncOnChainDoctrine();
  }
  const actualHomeName = sim.planets[focusId]?.def.name || homeName;

  selected.add(focusId);
  view.focusPlanet(sim, focusId, 115);
  hud.hidden = false;
  closeMenu();
  updateLedgerHud();
  updateAdmiralHud();
  updateDock();
  pushFeed(
    kind === 'persistent'
      ? `${alreadyJoinedWithPlanets ? 'Resumed' : 'Joined'} Persistent Galaxy at ${actualHomeName} (L#${sim.ledger})`
      : `Practice vs AI Bots at ${actualHomeName} (L#${sim.ledger})`,
    joinTxHash ? `https://stellar.expert/explorer/testnet/tx/${joinTxHash}` : undefined,
  );
  banner(
    kind === 'persistent' ? 'Persistent Galaxy Live' : 'Practice Sector (AI Bots)',
    kind === 'persistent'
      ? 'This single universe never stops — fleets and harvests advance on every Stellar ledger.'
      : 'Testing mode against 3 AI empires. Switch to Enter Persistent Galaxy for real multiplayer.',
    4.5,
  );
  snd.fx('capture');
}

function returnToTitle(): void {
  resetCameraModes();
  mode = 'title';
  stellar.practiceLocalOnly = false;
  paused = false;
  snd.playing = false;
  setHudUiHidden(false);
  hud.hidden = true;
  hud.classList.remove('spectating', 'ship-cam', 'surface-cam');
  $('#ship-cam-bar').hidden = true;
  $('#surface-bar').hidden = true;
  $('#spectate-bar').hidden = true;
  $('#nomad-bar').hidden = true;
  lastNomadKey = 'hidden';
  $('#dock').hidden = true;
  bannerUntilMs = 0;
  $('#banner').classList.remove('on');
  selected.clear();
  showTitleMenu();
  if (stellar.status.contractId) void stellar.fetchContractGalaxy();
}

// ---- Wallet-Confirmed Player Actions ----
async function issueDispatch(fromIds: number[], toId: number, mission: FleetMission = 0, isStealth = false): Promise<void> {
  if (signing) return;
  const owner = myAddr();
  const srcId = fromIds.find((id) => id !== toId && sim.planets[id]?.owner === owner);
  if (srcId === undefined) return;
  const src = sim.planets[srcId];
  const dst = sim.planets[toId];
  if (!src || !dst) return;

  const ships =
    mission === 1
      ? Math.min(3, Math.max(1, src.ships - 1))
      : Math.max(1, Math.min(src.ships - 1, Math.round((src.ships - 1) * dispatchRatio)));
  if (src.ships <= ships) {
    snd.fx('no');
    toast('Need at least 2 ships in garrison to dispatch');
    return;
  }

  const eta = calcTravelLedgers(src.def.x, src.def.z, dst.def.x, dst.def.z, src.warpGate > 0, mission === 1);
  const arriveLedger = sim.ledger + eta;

  let stealthMeta: { commitHash: string; saltHex: string } | undefined;
  let res;
  if (isStealth) {
    const saltHex = randomSaltHex();
    const commitHash = await computeFleetCommitment(ships, saltHex);
    const escrowShips = Math.min(src.ships - 1, ships + Math.min(5, Math.max(0, src.ships - 1 - ships)));
    stealthMeta = { commitHash, saltHex };
    res = await stellar.confirmAndStealthDispatch(srcId, toId, dst.def.name, ships, escrowShips, commitHash, arriveLedger);
    if (res.ok) {
      rememberStealthSecret({ toPlanet: toId, ships, saltHex, commitHash, arriveLedger });
    }
  } else {
    res = await stellar.confirmAndDispatch(srcId, toId, dst.def.name, ships, mission, arriveLedger);
  }

  if (!res.ok) {
    snd.fx('no');
    toast(res.rejected ? 'Dispatch cancelled — no ships moved.' : res.error || 'Dispatch TX failed', 2.8);
    return;
  }

  const out = sim.dispatchFleet(owner, srcId, toId, ships, mission, res.txHash, stealthMeta);
  if (out.error) {
    snd.fx('no');
    toast(out.error);
    return;
  }
  drainSimEvents();
  toast(
    isStealth
      ? `◈ Cloaked Stealth Fleet committed → ${dst.def.name} (hash sealed, ETA ${eta}L)`
      : mission === 1
        ? `Scout fleet (${ships}) exploring ${dst.def.name} · ETA ${eta}L`
        : `Launched ${ships} ships → ${dst.def.name} · ETA ${eta}L (L#${arriveLedger})`,
    2.8,
  );
}

async function issueRejoinNomad(): Promise<void> {
  if (signing) return;
  const owner = myAddr();
  const res = await stellar.confirmAndRejoinNomad();
  if (!res.ok) {
    snd.fx('no');
    toast(res.rejected ? 'Mothership warp cancelled.' : res.error || 'Rejoin failed', 2.8);
    return;
  }
  if (gameKind === 'practice' || stellar.practiceLocalOnly || stellar.status.mode !== 'contract') {
    const existing = sim.motherships.find((m) => m.owner === owner);
    if (existing) {
      existing.alive = true;
      existing.x = 360;
      existing.z = 0;
      existing.ships = 35;
      existing.lastSpawnLedger = sim.ledger;
    } else {
      sim.motherships.push({
        owner,
        faction: playerFaction,
        x: 360,
        z: 0,
        ships: 35,
        lastSpawnLedger: sim.ledger,
        alive: true,
      });
    }
  }
  snd.fx('launch');
  view.focusPoint(360, 9, 0, 125);
  toast('🚀 Nomad Mothership warped into the outer rim (35 ships)!', 3.0);
}

async function issueMoveMothership(x: number, z: number): Promise<void> {
  if (signing) return;
  const owner = myAddr();
  const myMs = sim.motherships.find((m) => m.alive && m.owner === owner);
  if (!myMs) return;
  const res = await stellar.confirmAndMoveMothership(x, z);
  if (!res.ok) {
    snd.fx('no');
    toast(res.rejected ? 'Relocation cancelled.' : res.error || 'Move Mothership failed', 2.8);
    return;
  }
  myMs.x = Math.round(x);
  myMs.z = Math.round(z);
  snd.fx('launch');
  view.focusPoint(myMs.x, 9, myMs.z, 125);
  toast(`🚀 Nomad Mothership relocated to (${myMs.x}, ${myMs.z})`, 2.6);
}

async function issueDeployStation(x: number, z: number): Promise<void> {
  if (signing) return;
  const owner = myAddr();
  const cmd = sim.commanders.get(owner);
  if (!cmd || cmd.alloy < STATION_COST.alloy || cmd.crystal < STATION_COST.crystal || cmd.flux < STATION_COST.flux) {
    snd.fx('no');
    toast(`Need ${STATION_COST.alloy} Alloy · ${STATION_COST.crystal} Crystal · ${STATION_COST.flux} Flux to deploy a Defense Station.`, 2.8);
    return;
  }
  const ownedPlanets = sim.planets.filter((p) => p.owner === owner);
  if (ownedPlanets.length === 0) {
    snd.fx('no');
    toast('You must control at least 1 planet to deploy a Station.', 2.8);
    return;
  }
  const maxStations = maxStationsForPlanets(ownedPlanets.length);
  const liveStations = sim.stations.filter((st) => st.owner === owner && st.hp > 0).length;
  if (liveStations >= maxStations) {
    snd.fx('no');
    toast(`Station limit reached (${liveStations}/${maxStations} for ${ownedPlanets.length} worlds — conquer more planets).`, 3.0);
    return;
  }
  const selectedId = [...selected][0];
  const origin = ownedPlanets.find((p) => p.id === selectedId) ?? ownedPlanets[0];
  const sys = sim.systems[origin.def.systemId];
  const liveSys = view.getSystemLivePos(origin.def.systemId);
  let contractX = Math.round(x);
  let contractZ = Math.round(z);
  if (sys && liveSys) {
    const dx = x - liveSys.x;
    const dz = z - liveSys.z;
    contractX = Math.round(sys.x + dx);
    contractZ = Math.round(sys.z + dz);
  }
  contractX = Math.max(-400, Math.min(400, contractX));
  contractZ = Math.max(-400, Math.min(400, contractZ));
  const offset = sys ? Math.ceil(Math.hypot(origin.def.x - sys.x, origin.def.z - sys.z)) : 0;
  const safeR = Math.max(48, STATION_MAX_RANGE - offset);
  const distToSys = Math.hypot(contractX - (sys ? sys.x : origin.def.x), contractZ - (sys ? sys.z : origin.def.z));
  const distToOrigin = Math.hypot(contractX - origin.def.x, contractZ - origin.def.z);
  if (distToSys > safeR && distToOrigin > STATION_MAX_RANGE) {
    snd.fx('no');
    toast(`Too far from ${origin.def.name}'s star system — click inside the glowing cyan perimeter ring.`, 3.0);
    return;
  }
  signing = true;
  try {
    const res = await stellar.confirmAndDeployStation(origin.id, origin.def.name, contractX, contractZ);
    if (!res.ok) {
      snd.fx('no');
      toast(res.rejected ? 'Station deployment cancelled.' : res.error || 'Deploy Station failed', 2.8);
      return;
    }
    const placed = sim.deployStation(owner, origin.id, contractX, contractZ);
    if (placed.error) {
      snd.fx('no');
      toast(placed.error, 2.8);
      return;
    }
    snd.fx('upgrade');
    toast('Space Defense Station under construction (online in 10 ledgers — vulnerable while building!)', 3.2);
    updateDock();
  } finally {
    signing = false;
  }
}

async function issueCancelFleet(fleetId: number): Promise<void> {
  if (signing) return;
  const owner = myAddr();
  const f = sim.fleets.find(
    (fl) => fl.id === fleetId && fl.owner === owner && fl.fromPlanet !== 0xffffffff && fl.arriveLedger > sim.ledger,
  );
  if (!f) {
    snd.fx('no');
    toast('Fleet is no longer eligible for recall.', 2.4);
    return;
  }
  const origFrom = f.fromPlanet;
  const origTo = f.toPlanet;
  const preRecallPos = view.getFleetLivePos(f.id) ?? undefined;
  const originPlanet = sim.planets[origFrom];
  const originName = originPlanet ? originPlanet.def.name : `P#${origFrom}`;
  const returnLedgers = Math.max(1, sim.ledger - f.startLedger);
  signing = true;
  try {
    const res = await stellar.confirmAndCancelFleet(f.id, f.ships, originName, returnLedgers);
    if (!res.ok) {
      snd.fx('no');
      toast(res.rejected ? 'Fleet recall cancelled.' : res.error || 'Recall failed', 2.8);
      return;
    }
    const curFleet = sim.fleets.find((fl) => fl.id === f.id && fl.owner === owner);
    const livePos =
      (curFleet && curFleet.fromPlanet === origFrom ? view.getFleetLivePos(f.id) : null) ?? preRecallPos;
    if (curFleet && curFleet.fromPlanet === origTo && curFleet.toPlanet === origFrom) {
      // On-chain snapshot already reversed the fleet during TX confirmation — preserve turnaround point!
      curFleet.recalledFromPos = curFleet.recalledFromPos ?? livePos;
      snd.fx('dispatch');
      toast(
        `Fleet #${f.id} recalled — returning to ${originName} in ~${Math.max(1, curFleet.arriveLedger - sim.ledger)} ledgers`,
        3.2,
      );
      updateShipCamHud();
      return;
    }
    const cancelled = sim.cancelFleet(owner, f.id, livePos);
    if (cancelled.error) {
      snd.fx('no');
      toast(cancelled.error, 2.8);
      return;
    }
    snd.fx('dispatch');
    toast(`Fleet #${f.id} recalled — returning to ${originName} in ~${cancelled.returnLedgers ?? returnLedgers} ledgers`, 3.2);
    updateShipCamHud();
  } finally {
    signing = false;
  }
}

async function issueMothershipInvade(toId: number): Promise<void> {
  if (signing) return;
  const owner = myAddr();
  const myMs = sim.motherships.find((m) => m.alive && m.owner === owner);
  const dst = sim.planets[toId];
  if (!myMs || !dst || myMs.ships <= 0) return;

  const ships = Math.max(1, Math.min(myMs.ships, Math.round(myMs.ships * dispatchRatio)));
  const res = await stellar.confirmAndMothershipInvade(toId, dst.def.name, ships);
  if (!res.ok) {
    snd.fx('no');
    toast(res.rejected ? 'Invasion cancelled — Mothership held fire.' : res.error || 'Mothership invasion failed', 2.8);
    return;
  }

  myMs.ships = Math.max(0, myMs.ships - ships);
  if (myMs.ships === 0 && (gameKind === 'practice' || stellar.practiceLocalOnly || stellar.status.mode !== 'contract')) {
    myMs.alive = false;
  }
  const eta = calcTravelLedgers(myMs.x, myMs.z, dst.def.x, dst.def.z, false, false);
  const arriveLedger = sim.ledger + eta;
  const hazard = checkBlackHoleHazard(myMs.x, myMs.z, dst.def.x, dst.def.z, sim.blackHoles);
  sim.fleets.push({
    id: sim.nextFleetId++,
    owner,
    faction: myMs.faction,
    fromPlanet: 0xffffffff,
    toPlanet: toId,
    ships,
    mission: 0,
    startLedger: sim.ledger,
    arriveLedger,
    startMs: sim.ledgerMs,
    arriveMs: sim.ledgerMs + eta * sim.ledgerSeconds * 1000,
    hazardBhId: hazard.hit ? hazard.hit.id : -1,
    hazardLoss: hazard.lossFraction,
    isStealth: false,
    revealed: true,
    txHash: res.txHash,
  });
  snd.fx('launch');
  toast(`🚀 Mothership launched ${ships} invasion ships → ${dst.def.name} (ETA ${eta}L)`, 3.0);
}

async function issueUpgrade(planetId: number, kind: UpgradeKind): Promise<void> {
  if (signing) return;
  const p = sim.planets[planetId];
  if (!p || p.owner !== myAddr()) return;
  const act = ACTIONS[kind];

  const res = await stellar.confirmAndUpgrade(planetId, p.def.name, kind, act.name);
  if (!res.ok) {
    snd.fx('no');
    toast(res.rejected ? 'Upgrade cancelled.' : res.error || 'Upgrade TX failed', 2.5);
    return;
  }

  const err = sim.upgradePlanet(myAddr(), planetId, kind);
  if (err) {
    snd.fx('no');
    toast(err);
    return;
  }
  drainSimEvents();
  toast(`${act.name} confirmed on ${p.def.name}`);
  updateDock();
}

async function issueHarvest(planetId: number): Promise<void> {
  if (signing) return;
  const p = sim.planets[planetId];
  if (!p || p.owner !== myAddr()) return;
  const res = await stellar.confirmAndHarvest(planetId, p.def.name);
  if (!res.ok) {
    snd.fx('no');
    toast(res.rejected ? 'Harvest cancelled.' : res.error || 'Harvest TX failed');
    return;
  }
  const err = sim.harvestPlanet(myAddr(), planetId);
  if (err) toast(err);
  else {
    drainSimEvents();
    toast(`Harvested yield from ${p.def.name}!`);
    updateDock();
  }
}

async function issueAstralBoost(planetId: number): Promise<void> {
  if (signing) return;
  const p = sim.planets[planetId];
  const cmd = sim.commanders.get(myAddr());
  if (!p || !cmd || p.owner !== myAddr()) return;
  if (cmd.astral < 25) {
    snd.fx('no');
    toast('Need 25 $ASTRAL (capture worlds or harvest to earn more!)');
    return;
  }
  const res = await stellar.confirmAndSpendAstralBoost(planetId, p.def.name);
  if (!res.ok) {
    toast(res.rejected ? 'Astral Drop cancelled.' : res.error || 'Boost TX failed');
    return;
  }
  const err = sim.spendAstralBoost(myAddr(), planetId);
  if (err) toast(err);
  else {
    drainSimEvents();
    pushFeed(`Burned 25 $ASTRAL → +15 ships at ${p.def.name}`);
    toast(`+15 Elite Vanguard ships deployed to ${p.def.name}!`);
    updateDock();
  }
}

const revealingFleetIds = new Set<number>();

async function issueRevealStealth(fleetId?: number): Promise<void> {
  if (signing) return;
  const me = myAddr();
  const readyFleet =
    fleetId !== undefined
      ? sim.fleets.find(
          (f) => f.id === fleetId && f.isStealth && !f.revealed && f.owner === me && f.arriveLedger <= sim.ledger,
        )
      : sim.fleets.find((f) => f.isStealth && !f.revealed && f.owner === me && f.arriveLedger <= sim.ledger);
  if (!readyFleet) {
    toast('No arrived stealth fleets waiting to reveal.');
    return;
  }
  if (revealingFleetIds.has(readyFleet.id)) return;

  const fleetCommit = readyFleet.commitHash?.toLowerCase();
  let secretIdx = fleetCommit
    ? stealthSecrets.findIndex((s) => s.commitHash.toLowerCase() === fleetCommit)
    : -1;
  if (secretIdx < 0) {
    secretIdx = stealthSecrets.findIndex((s) => s.toPlanet === readyFleet.toPlanet);
  }
  const sec = secretIdx >= 0 ? stealthSecrets[secretIdx] : undefined;
  const strikeShips = sec && sec.ships > 0 ? sec.ships : readyFleet.ships;
  const strikeSalt = sec?.saltHex || readyFleet.saltHex || '';
  if (!strikeSalt || strikeShips <= 0) {
    toast('Missing local salt for this stealth fleet.');
    return;
  }

  const targetId = readyFleet.toPlanet;
  const targetPlanet = sim.planets[targetId];
  const prevOwner = targetPlanet?.owner ?? null;
  const pname = targetPlanet?.def.name || `P#${targetId}`;

  revealingFleetIds.add(readyFleet.id);
  try {
    const res = await stellar.confirmAndRevealStealth(readyFleet.id, pname, strikeShips, strikeSalt);
    if (!res.ok) {
      toast(res.rejected ? 'Reveal cancelled.' : res.error || 'Reveal TX failed');
      return;
    }

    if (secretIdx >= 0) {
      stealthSecrets.splice(secretIdx, 1);
      persistStealthSecrets();
    }

    // Pull authoritative battle result from Soroban immediately when connected to contract
    if (stellar.status.mode === 'contract' && gameKind === 'persistent') {
      await stellar.fetchContractGalaxy();
    }

    // Local resolution fallback if fleet is still pending in local sim state
    const stillPending = sim.fleets.find((f) => f.id === readyFleet.id);
    if (stillPending) {
      stillPending.ships = strikeShips;
      stillPending.isStealth = false;
      stillPending.revealed = true;
      sim.resolveArrivalsAt(sim.ledger, true);
    }
    drainSimEvents();
    updateDock();

    const afterPlanet = sim.planets[targetId];
    if (afterPlanet) {
      if (afterPlanet.owner === myAddr() && prevOwner !== myAddr()) {
        snd.fx('capture');
        banner(
          `◈ Stealth Strike at ${pname}: CAPTURED!`,
          `${strikeShips} cloaked ships took the world · ${afterPlanet.ships} garrison holding`,
          4.2,
        );
        toast(`◈ Stealth Strike at ${pname}: CAPTURED! (${afterPlanet.ships} holding)`, 3.6);
      } else if (prevOwner === myAddr() && afterPlanet.owner === myAddr()) {
        snd.fx('reinforce');
        banner(
          `◈ Stealth Reinforcements at ${pname}`,
          `+${strikeShips} ships joined garrison (${afterPlanet.ships} total)`,
          3.6,
        );
        toast(`◈ Stealth fleet reinforced ${pname} (+${strikeShips} ships)`, 3.2);
      } else {
        snd.fx('repel');
        banner(
          `◈ Stealth Strike at ${pname}: Repelled`,
          `${strikeShips} attackers defeated · ${afterPlanet.ships} defenders left`,
          4.2,
        );
        toast(`◈ Stealth Strike at ${pname}: Repelled (${afterPlanet.ships} defenders left)`, 3.6);
      }
    }
  } finally {
    revealingFleetIds.delete(readyFleet.id);
  }
}

async function issueClaimAstral(): Promise<void> {
  if (signing) return;
  const res = await stellar.confirmAndClaimAstral();
  if (!res.ok) {
    toast(res.rejected ? 'Claim cancelled.' : res.error || 'Claim TX failed');
    return;
  }
  toast('$ASTRAL rewards claimed on Stellar Testnet!', 2.6);
  void stellar.fetchContractGalaxy();
}

async function issueCrankArrivals(): Promise<void> {
  if (signing) return;
  const res = await stellar.confirmAndCrankArrivals();
  if (!res.ok) {
    toast(res.rejected ? 'Settlement cancelled.' : res.error || 'Crank TX failed');
    return;
  }
  const count = sim.resolveArrivalsAt(sim.ledger, shouldAutoRevealStealth());
  drainSimEvents();
  toast(count > 0 ? `Settled ${count} arrived fleet(s) on L#${sim.ledger}!` : `Ledger #${sim.ledger} already up to date.`);
}

function drainSimEvents(): void {
  const evs = sim.events.splice(0, sim.events.length);
  const canAutoFocus = mode === 'play' && view.surfacePlanetId < 0 && view.shipCamFleetId < 0;
  let arrivalPlanetId = -1;
  for (const ev of evs) {
    handleEvent(ev);
    if (!canAutoFocus) continue;
    if (ev.type === 'battle' && (ev.attackerOwner === myAddr() || ev.attackerFaction === playerFaction)) {
      arrivalPlanetId = ev.planetId;
    } else if (ev.type === 'reinforce' && ev.faction === playerFaction) {
      arrivalPlanetId = ev.planetId;
    } else if (ev.type === 'explore' && (ev.owner === myAddr() || ev.faction === playerFaction)) {
      arrivalPlanetId = ev.planetId;
    }
  }
  if (arrivalPlanetId >= 0) {
    focusPlanet(arrivalPlanetId);
  }
}

function handleEvent(ev: SimEvent): void {
  view.handleSimEvent(sim, ev);
  switch (ev.type) {
    case 'ledger':
      snd.fx('ledger');
      break;
    case 'dispatch': {
      const who = playerTag(ev.fleet.owner, ev.fleet.faction);
      const fromName = sim.planets[ev.fleet.fromPlanet]?.def.name || `P#${ev.fleet.fromPlanet}`;
      const toName = sim.planets[ev.fleet.toPlanet]?.def.name || `P#${ev.fleet.toPlanet}`;
      if (ev.fleet.isStealth && !ev.fleet.revealed) {
        pushFeed(`◈ ${who} launched cloaked fleet: ${fromName} → ${toName}`);
      } else if (ev.fleet.mission === 1) {
        pushFeed(`◎ ${who} sent scouts (${ev.fleet.ships}) → ${toName}`);
      } else {
        pushFeed(`⚔ ${who} launched ${ev.fleet.ships} ships: ${fromName} → ${toName}`);
      }
      if (mode === 'spectate' || ev.fleet.faction === playerFaction) snd.fx('launch');
      break;
    }
    case 'stealth_ready': {
      const pname = sim.planets[ev.planetId]?.def.name || `P#${ev.planetId}`;
      if (mode === 'play' && ev.owner === myAddr()) {
        snd.fx('select');
        pushFeed(`◈ Stealth fleet arrived at ${pname} — click ◈ Reveal!`);
        banner(`Stealth Fleet Arrived at ${pname}`, 'Click "◈ Reveal" (top-right) to strike!', 4.6);
        toast(`Stealth Fleet Arrived at ${pname} — Click ◈ Reveal to Strike!`, 4.2);
      } else {
        const who = playerTag(ev.owner, ev.faction);
        pushFeed(`◈ ${who} cloaked fleet entered orbit at ${pname}`);
      }
      break;
    }
    case 'upgrade': {
      const who = playerTag(ev.owner, ev.faction);
      const pname = sim.planets[ev.planetId]?.def.name || `P#${ev.planetId}`;
      const actName = ACTIONS[ev.kind]?.name || 'Structure';
      const tierStr = ev.kind <= 2 ? ` T${ev.level}` : '';
      pushFeed(`⚙ ${who} upgraded ${actName}${tierStr} on ${pname}`);
      if (mode === 'spectate' || ev.faction === playerFaction) snd.fx('upgrade');
      break;
    }
    case 'harvest':
      if (ev.faction === playerFaction) snd.fx('upgrade');
      break;
    case 'reinforce':
      if (ev.faction === playerFaction) snd.fx('reinforce');
      break;
    case 'explore': {
      const pname = sim.planets[ev.planetId].def.name;
      const who = playerTag(ev.owner, ev.faction);
      pushFeed(`${who} surveyed ${pname}`);
      if (mode === 'play' && ev.faction === playerFaction) {
        snd.fx('upgrade');
        banner(
          ev.firstTime ? `${pname} Discovered!` : `${pname} Resurveyed`,
          `+${ev.bonusA} Alloy · +${ev.bonusC} Crystal · +${ev.bonusF} Flux`,
          3.2,
        );
      }
      break;
    }
    case 'stealth_reveal': {
      const pname = sim.planets[ev.planetId].def.name;
      const who = playerTag(ev.owner, ev.faction);
      pushFeed(`◈ ${who} revealed stealth at ${pname}: ${ev.ships} ships!`);
      if (mode === 'spectate' || ev.faction === playerFaction) snd.fx('launch');
      break;
    }
    case 'blackhole': {
      pushFeed(`⚠ ${ev.blackHoleName} swallowed ${ev.lost} ships (${ev.survived} left)`);
      if (mode === 'play' && ev.faction === playerFaction) {
        snd.fx('battle');
        banner(
          `${ev.blackHoleName} Hazard!`,
          `Gravity well destroyed ${ev.lost} ships · ${ev.survived} survived`,
          3.4,
        );
      }
      break;
    }
    case 'battle': {
      const pname = sim.planets[ev.planetId].def.name;
      const atkWho = playerTag(ev.attackerOwner, ev.attackerFaction);
      const defWho = ev.defenderFaction !== 0 ? playerTag(ev.defenderOwner, ev.defenderFaction) : pname;
      if (ev.captured) {
        pushFeed(`${atkWho} captured ${pname} (${ev.survivors} left)`);
        const key = `${ev.planetId}:${ev.ledger}:${ev.attackerFaction}`;
        if (key !== lastCaptureBannerKey) {
          lastCaptureBannerKey = key;
          if (mode === 'play' && ev.attackerFaction === playerFaction) {
            snd.fx('capture');
            banner(`${pname} Captured!`, `${ev.survivors} ships holding · Settled on L#${ev.ledger}`, 3.0);
          } else if (mode === 'play' && ev.defenderFaction === playerFaction) {
            snd.fx('battle');
            banner(`${pname} Lost!`, `${FACTIONS[ev.attackerFaction].name} overran our world`, 3.0);
          } else if (mode === 'spectate') {
            snd.fx('capture');
          }
        }
      } else {
        pushFeed(`${defWho} repelled ${atkWho} at ${pname} (${ev.survivors} left)`);
        if (mode === 'play' && ev.defenderFaction === playerFaction) {
          snd.fx('repel');
        } else if (mode === 'play' && ev.attackerFaction === playerFaction) {
          snd.fx('repel');
          banner(
            `Assault on ${pname} Repelled`,
            `${ev.attackers} attackers defeated · ${ev.survivors} defenders remain`,
            3.2,
          );
        } else if (mode === 'spectate') {
          snd.fx('repel');
        }
      }
      break;
    }
    case 'win': {
      if (mode === 'spectate') {
        pushFeed(`★ ${FACTIONS[ev.faction].name} won by ${ev.reason} on L#${ev.ledger}!`);
        break;
      }
      const won = ev.faction === playerFaction;
      snd.fx(won ? 'win' : 'lose');
      showVictoryMenu(ev.faction, ev.reason);
      break;
    }
  }
}

// ---- Menus ----
const FACTION_META: Record<1 | 2 | 3 | 4, { icon: string; motto: string }> = {
  1: { icon: '🛡', motto: 'Azure Starfleet — disciplined inner-spiral defenders' },
  2: { icon: '⚜', motto: 'Aurelian Guild — wealthy industrial & trade barons' },
  3: { icon: '⚔', motto: 'Crimson Raiders — relentless deep-space shock fleets' },
  4: { icon: '◈', motto: 'Nebula Order — psionic explorers & stealth vanguard' },
};

const DIFFICULTY_META: Record<number, { icon: string; tip: string }> = {
  0: { icon: '🟢', tip: 'Cadet: AI acts every 4 ledgers · 72% aggression · +0 starting ships (relaxed)' },
  1: { icon: '🟡', tip: 'Commander: AI acts every 3 ledgers · 100% aggression · +4 starting ships (balanced)' },
  2: { icon: '🔴', tip: 'Admiral: AI acts every 2 ledgers · 125% aggression · +10 starting ships (ruthless)' },
};

const POSTURE_ITEMS: Array<{ icon: string; name: string; tip: string }> = [
  { icon: '🛡', name: 'Defensive', tip: 'Fortifies threatened worlds & intercepts incoming raids before expanding' },
  { icon: '🚀', name: 'Expansionist', tip: 'Prioritizes unclaimed frontier planets & shipyard upgrades to grow fast' },
  { icon: '✦', name: 'Relic Hunter', tip: 'Focuses fleets on capturing and holding the 4 Core Pulsar Relics' },
  { icon: '⚔', name: 'Aggressive Raider', tip: 'Launches frequent offensive strikes on rival empires' },
];

function tipBtn(cls: string, label: string, tip: string, onClick?: () => void): HTMLButtonElement {
  const b = el('button', cls, label) as HTMLButtonElement;
  b.type = 'button';
  if (tip) b.setAttribute('data-tip', tip);
  if (onClick) b.onclick = onClick;
  return b;
}

function buildFactionPicker(locked: boolean): HTMLElement {
  const grid = el('div', 'faction-grid');
  FACTIONS.slice(1).forEach((f) => {
    const meta = FACTION_META[f.id as 1 | 2 | 3 | 4];
    const b = el('button', `faction-card${f.id === playerFaction ? ' on' : ''}`) as HTMLButtonElement;
    b.type = 'button';
    b.style.setProperty('--fac-color', f.color);
    const tip = locked
      ? `${f.name} — ${meta.motto} (Locked to your enrolled wallet)`
      : `${f.name} — ${meta.motto}`;
    b.setAttribute('data-tip', tip);

    const ico = el('span', 'faction-ico', locked && f.id === playerFaction ? '🔒' : meta.icon);
    const nameRow = el('span', 'faction-name');
    nameRow.append(el('i', 'faction-dot'), document.createTextNode(f.short));
    b.append(ico, nameRow);

    if (locked) {
      b.disabled = true;
    } else {
      b.onclick = () => {
        snd.start();
        snd.fx('ui');
        playerFaction = f.id;
        [...grid.children].forEach((c, idx) => c.classList.toggle('on', idx + 1 === playerFaction));
      };
    }
    grid.append(b);
  });
  return grid;
}

function openMenu(mid: boolean, card: HTMLElement): void {
  hideGlobalTip();
  ptr.down = false;
  ptr.dragOriginPlanet = -1;
  $('#route-tip').hidden = true;
  if (!mid) {
    hud.classList.remove('spectating', 'ship-cam', 'surface-cam');
    $('#ship-cam-bar').hidden = true;
    $('#surface-bar').hidden = true;
  }
  menu.className = mid ? 'on mid' : 'on';
  menu.replaceChildren(card);
}
function closeMenu(): void {
  hideGlobalTip();
  menu.className = '';
  menu.replaceChildren();
  hud.classList.toggle('spectating', mode === 'spectate');
}

function refreshTitleStatus(): void {
  if (mode === 'title' && menu.classList.contains('on') && !menu.classList.contains('mid')) {
    showTitleMenu();
  }
}

function showTitleMenu(): void {
  const st = stellar.status;
  const card = el('div', 'card');
  const h1 = el('h1', '', 'Stellar Conquest');
  h1.append(el('em', '', '42-World Spiral Galaxy · On-Chain Soroban RTS'));

  const sub = el(
    'p',
    'card-sub',
    'Live Stellar blockchain universe that never stops — enter persistent space, spectate, or practice offline.',
  );

  // Prominent Wallet Connection Panel (so players NEVER accidentally use Instant Testnet Key)
  const wp = el(
    'div',
    `wallet-panel ${st.walletKind === 'varial' ? 'ok' : st.walletKind === 'session' ? 'session' : 'warn'}`,
  );
  const wpTop = el('div', 'wp-top');
  const badgeText =
    st.walletKind === 'varial'
      ? '🔐 VARIAL WALLET CONNECTED'
      : st.walletKind === 'session'
        ? '⚡ INSTANT TESTNET KEY'
        : '⚠ WALLET NOT CONNECTED';
  const wpBadge = el('span', 'wp-badge', badgeText);
  wpBadge.setAttribute(
    'data-tip',
    st.walletKind === 'varial'
      ? 'Signed via your Varial browser wallet extension'
      : st.walletKind === 'session'
        ? 'Auto-funded browser Friendbot keypair for instant Testnet play'
        : 'Choose Varial Wallet or Instant Testnet Key to join the live galaxy',
  );
  wpTop.append(
    wpBadge,
    el(
      'span',
      'wp-addr',
      st.ownerAddress ? `${shortAddr(st.ownerAddress)} · ${st.xlmBalance} XLM` : 'No wallet selected',
    ),
  );
  const wpSub = el(
    'div',
    'wp-sub',
    st.walletKind === 'varial'
      ? `${st.contractId ? `Soroban ${shortAddr(st.contractId)}` : 'Stellar Testnet'} · Ledger #${st.latestLedger.toLocaleString()}`
      : st.walletKind === 'session'
        ? `Friendbot Testnet keypair · Ledger #${st.latestLedger.toLocaleString()}`
        : 'Connect Varial Wallet or generate a Friendbot-funded Instant Testnet Key.',
  );
  const wpActs = el('div', 'wp-actions');
  const vBtn = tipBtn(
    st.walletKind === 'varial' ? 'btn small' : 'btn small go',
    st.walletKind === 'varial' ? '🔐 Reconnect Varial' : '🔐 Varial Wallet',
    'Browser wallet extension — sign Soroban transactions directly with your Varial key',
    async () => {
      vBtn.textContent = '⏳ Connecting…';
      const res = await stellar.connectVarial();
      if (res.error) toast(res.error, 4);
      else {
        toast(`Connected Varial: ${shortAddr(res.address!)}`);
        await syncEnrolledCommander();
      }
      showTitleMenu();
    },
  );
  const sBtn = tipBtn(
    'btn small',
    st.walletKind === 'session' ? '⚡ Refresh Testnet Key' : '⚡ Instant Testnet Key',
    'One-click auto-funded Friendbot keypair on Stellar Testnet for instant play',
    async () => {
      sBtn.textContent = '⏳ Funding…';
      const res = await stellar.ensureTestnetSession(true);
      if (res.error) toast(`Key ready (offline): ${shortAddr(res.address)}`, 3);
      else toast(`Funded ${shortAddr(res.address)} with 10,000 Testnet XLM!`, 3.5);
      await syncEnrolledCommander();
      showTitleMenu();
    },
  );
  const cBtn = tipBtn(
    'btn small',
    '📜 TX & Contract',
    'Inspect Soroban Contract ID, network status & signed transactions',
    () => showWalletModal(() => showTitleMenu()),
  );
  wpActs.append(vBtn, sBtn, cBtn);
  wp.append(wpTop, wpSub, wpActs);

  const isFactionLocked = enrolledFaction !== 0;
  if (isFactionLocked) playerFaction = enrolledFaction as FactionId;

  const facLabel = el(
    'span',
    'field-label',
    isFactionLocked ? 'Enrolled Empire Faction (Locked On-Chain)' : 'Choose Empire Faction',
  );
  const facGrid = buildFactionPicker(isFactionLocked);

  const lockedNotice = isFactionLocked
    ? el(
        'div',
        'locked-pill',
        `🔒 Enrolled On-Chain · ${FACTIONS[enrolledFaction as FactionId].name}`,
      )
    : null;
  if (lockedNotice) {
    lockedNotice.setAttribute(
      'data-tip',
      'Your wallet is already enrolled in this faction on the Soroban smart contract',
    );
  }

  const joinLabel = isFactionLocked
    ? `🌌 Resume Persistent Galaxy (${FACTIONS[enrolledFaction as FactionId].short})`
    : '🌌 Enter Persistent Galaxy';
  const playBtn = tipBtn(
    'btn go btn-full',
    joinLabel,
    'Live 42-world Stellar Testnet multiplayer — fleets, harvests & battles never stop',
    () => void startNewMatch('persistent'),
  );

  const practiceBtn = tipBtn(
    'btn',
    '🤖 Practice vs AI Bots',
    'Isolated local sandbox against 3 AI empires — zero wallet signatures or Testnet TXs',
    () => showPracticeModal(() => showTitleMenu()),
  );
  const specBtn = tipBtn(
    'btn',
    '👁 Spectate Live Galaxy',
    'Read-only live view of the persistent Stellar galaxy — zero wallet needed',
    () => enterSpectatorMode(),
  );
  const helpBtn = tipBtn(
    'btn',
    '📖 How to Play',
    'Visual guide to controls, resources, fleet routes, upgrades & AI Admiral',
    () => showHowToPlayModal(() => showTitleMenu()),
  );

  const btnsPrimary = el('div', 'btns');
  btnsPrimary.append(playBtn);
  const btnsGrid = el('div', 'btns-grid');
  btnsGrid.append(practiceBtn, specBtn, helpBtn);

  card.append(
    h1,
    sub,
    wp,
    facLabel,
    facGrid,
    ...(lockedNotice ? [lockedNotice] : []),
    btnsPrimary,
    btnsGrid,
  );
  openMenu(false, card);
}

function showPracticeModal(back: () => void): void {
  const card = el('div', 'card');
  const head = el('div', 'modal-head');
  const tag = el('span', 'modal-tag mint', 'LOCAL SANDBOX');
  tag.setAttribute('data-tip', 'Runs 100% in-browser — never sends transactions to Stellar Testnet');
  head.append(el('h2', '', '🤖 Practice vs AI Bots'), tag);

  card.append(
    head,
    el('p', 'card-sub', 'Isolated local match against 3 AI empires — zero wallet popups or Testnet TXs.'),
  );

  const diffLabel = el('span', 'field-label', 'AI Rival Difficulty');
  const diffGrid = el('div', 'diff-grid');
  DIFFICULTIES.forEach((d) => {
    const meta = DIFFICULTY_META[d.id] || DIFFICULTY_META[1];
    const b = el('button', `diff-card${d.id === difficulty ? ' on' : ''}`) as HTMLButtonElement;
    b.type = 'button';
    b.setAttribute('data-tip', meta.tip);
    b.append(
      el('span', 'diff-title', `${meta.icon} ${d.name}`),
      el('span', 'diff-meta', `Every ${d.aiInterval}L · ${Math.round(d.aggression * 100)}% aggro`),
    );
    b.onclick = () => {
      snd.start();
      snd.fx('ui');
      difficulty = d.id;
      [...diffGrid.children].forEach((c, idx) => c.classList.toggle('on', idx === difficulty));
    };
    diffGrid.append(b);
  });

  const facLabel = el('span', 'field-label', 'Choose Sandbox Empire');
  const facGrid = buildFactionPicker(false);

  const btns = el('div', 'btns');
  const goBtn = tipBtn(
    'btn go',
    '🚀 Launch Practice Match',
    'Start an offline match against 3 AI empires with the selected difficulty & faction',
    () => void startNewMatch('practice'),
  );
  const backBtn = tipBtn('btn', '← Back', 'Return to Main Menu', back);
  btns.append(goBtn, backBtn);

  card.append(diffLabel, diffGrid, facLabel, facGrid, btns);
  openMenu(true, card);
}

function showHowToPlayModal(back: () => void): void {
  openMenu(true, buildHowToPlayCard(back));
}

function showPauseMenu(): void {
  paused = true;
  document.body.classList.toggle('calm', view.calm);
  const card = el('div', 'card');

  const head = el('div', 'modal-head');
  const modeTag = el(
    'span',
    `modal-tag ${gameKind === 'persistent' ? 'mint' : 'gold'}`,
    gameKind === 'persistent' ? 'LIVE UNIVERSE' : 'PAUSED',
  );
  modeTag.setAttribute(
    'data-tip',
    gameKind === 'persistent'
      ? 'Persistent Stellar galaxy keeps running on-chain even while this menu is open'
      : 'Local Practice simulation is paused',
  );
  head.append(
    el('h2', '', gameKind === 'persistent' ? '☰ Galaxy Menu' : '☰ Practice Paused'),
    modeTag,
  );

  card.append(
    head,
    el(
      'p',
      'card-sub',
      gameKind === 'persistent'
        ? 'Live Stellar galaxy keeps advancing — fleets and ledger clocks never stop.'
        : 'Practice match against AI bots is paused.',
    ),
  );

  const grid = el('div', 'menu-grid');
  const resume = tipBtn('btn go', '▶ Resume', 'Return to active galaxy view (Esc)', () => {
    paused = false;
    closeMenu();
  });
  const admiralBtn = tipBtn(
    'btn',
    '🤖 AI Admiral',
    'Configure On-Chain Soroban Neural Admiral & offline defense guardrails',
    () => showAdmiralModal(() => showPauseMenu()),
  );
  const txBtn = tipBtn(
    'btn',
    '📜 TX & Contract',
    'Inspect live Soroban Contract ID, network status & signed transactions',
    () => showWalletModal(() => showPauseMenu()),
  );
  const helpBtn = tipBtn(
    'btn',
    '📖 How to Play',
    'Open visual guide to controls, resources, fleet routes & upgrades',
    () => showHowToPlayModal(() => showPauseMenu()),
  );
  const specBtn = tipBtn(
    'btn',
    '👁 Spectate',
    'Switch to read-only Spectator Mode across the live galaxy',
    () => enterSpectatorMode(),
  );
  const settleBtn = tipBtn(
    'btn',
    '🛰 Settle Fleets',
    'Crank arrived fleets on-chain to resolve pending battles & reinforcements',
    () => {
      paused = false;
      closeMenu();
      void issueCrankArrivals();
    },
  );
  const claimBtn = tipBtn(
    'btn',
    '✦ Claim $ASTRAL',
    'Mint earned claimable $ASTRAL rewards to your on-chain balance',
    () => {
      paused = false;
      closeMenu();
      void issueClaimAstral();
    },
  );
  const quitBtn = tipBtn(
    'btn',
    '🏠 Main Menu',
    'Exit to Title Screen & wallet selector',
    () => returnToTitle(),
  );
  grid.append(resume, admiralBtn, txBtn, helpBtn, specBtn, settleBtn, claimBtn, quitBtn);

  // Quick Preference Toggle Pills (Audio, Calm Mode, Labels)
  const toggles = el('div', 'toggle-pills');

  const audioPill = tipBtn(
    `toggle-pill${snd.muted ? '' : ' on'}`,
    snd.muted ? '🔇 Audio: Muted' : '🔊 Audio: On',
    'Toggle procedural space soundtrack & combat SFX (M)',
    () => {
      snd.start();
      snd.muted = !snd.muted;
      snd.applyLevels();
      audioPill.textContent = snd.muted ? '🔇 Audio: Muted' : '🔊 Audio: On';
      audioPill.classList.toggle('on', !snd.muted);
    },
  );

  const calmPill = tipBtn(
    `toggle-pill${view.calm ? ' on' : ''}`,
    view.calm ? '🌊 Calm Mode: On' : '🌊 Calm Mode: Off',
    'Reduced motion — disables camera shake & slows ambient surface animation',
    () => {
      snd.start();
      snd.fx('ui');
      view.calm = !view.calm;
      document.body.classList.toggle('calm', view.calm);
      calmPill.textContent = view.calm ? '🌊 Calm Mode: On' : '🌊 Calm Mode: Off';
      calmPill.classList.toggle('on', view.calm);
    },
  );

  const labelsPill = tipBtn(
    `toggle-pill${hideLabels ? '' : ' on'}`,
    hideLabels ? '🏷 Labels: Off' : '🏷 Labels: On',
    'Show or hide 3D planet & fleet nameplates (L)',
    () => {
      toggleLabels();
      labelsPill.textContent = hideLabels ? '🏷 Labels: Off' : '🏷 Labels: On';
      labelsPill.classList.toggle('on', !hideLabels);
    },
  );

  toggles.append(audioPill, calmPill, labelsPill);
  card.append(grid, toggles);
  openMenu(true, card);
}

function showWalletModal(back: () => void): void {
  const st = stellar.status;
  const card = el('div', 'card');
  const head = el('div', 'modal-head');
  const netTag = el(
    'span',
    `modal-tag ${st.rpcConnected ? 'mint' : 'warn'}`,
    st.rpcConnected ? `🟢 TESTNET P${st.protocolVersion}` : '🟡 LOCAL EMULATOR',
  );
  netTag.setAttribute(
    'data-tip',
    st.rpcConnected
      ? `Live Stellar Testnet RPC · Protocol ${st.protocolVersion} · Ledger #${st.latestLedger.toLocaleString()}`
      : 'Running against local simulator — connect Testnet RPC for live ledger proofs',
  );
  head.append(el('h2', '', '📜 Contract & TX Log'), netTag);

  card.append(
    head,
    el('p', 'card-sub', 'Verify Soroban smart contract connection, wallet signer & signed Testnet transactions.'),
  );

  const cmd = sim.commanders.get(myAddr());
  const walletModeLabel =
    st.walletKind === 'varial'
      ? 'Varial'
      : st.walletKind === 'session'
        ? 'Testnet Key'
        : 'None';

  const badges = el('div', 'modal-badges');

  const wPill = el('span', 'info-pill');
  wPill.setAttribute('data-tip', 'Active wallet signer & Stellar Testnet XLM balance');
  if (st.ownerAddress) {
    wPill.append(document.createTextNode(`🔐 ${walletModeLabel}: `));
    const wa = el('a', '', `${shortAddr(st.ownerAddress)} ↗`) as HTMLAnchorElement;
    wa.href = explorerAccountUrl(st.ownerAddress);
    wa.target = '_blank';
    wa.rel = 'noopener noreferrer';
    wPill.append(wa, document.createTextNode(` · ${st.xlmBalance} XLM`));
  } else {
    wPill.textContent = '🔐 Wallet: Not Connected';
  }

  const sPill = el(
    'span',
    'info-pill',
    cmd ? `◈ Shard #${cmd.shardId} · ${cmd.astral} $ASTRAL` : '◈ Shard Unassigned',
  );
  sPill.setAttribute('data-tip', 'Your on-chain Commander Shard ID & claimable $ASTRAL balance');

  badges.append(wPill, sPill);

  if (st.contractId) {
    const cPill = el('span', 'info-pill');
    cPill.setAttribute('data-tip', 'Active Soroban contract ID — copy or inspect on Stellar.Expert');
    cPill.append(document.createTextNode('📦 '));
    const ca = el('a', '', `${shortAddr(st.contractId)} ↗`) as HTMLAnchorElement;
    ca.href = explorerContractUrl(st.contractId);
    ca.target = '_blank';
    ca.rel = 'noopener noreferrer';
    const copyCid = el('button', 'mini-copy', '📋') as HTMLButtonElement;
    copyCid.type = 'button';
    copyCid.setAttribute('data-tip', 'Copy full Contract ID');
    copyCid.onclick = async () => {
      try {
        await navigator.clipboard.writeText(st.contractId);
        toast('Contract ID copied!', 2);
      } catch {
        toast('Clipboard unavailable', 2);
      }
    };
    cPill.append(ca, copyCid);
    badges.append(cPill);
  }

  const cidLabel = el('span', 'field-label', 'Soroban Contract ID');
  const row = el('div', 'row');
  const input = el('input') as HTMLInputElement;
  input.placeholder = 'C... (56-char Contract ID)';
  input.value = st.contractId;
  input.setAttribute('data-tip', 'Paste a deployed Stellar Testnet Soroban Contract ID (C…)');
  const saveCid = tipBtn(
    'btn small',
    '✓ Apply',
    'Bind this Soroban Contract ID to the client',
    () => {
      const err = stellar.setContractId(input.value);
      if (err) toast(err, 3);
      else {
        toast(input.value.trim() ? 'Contract connected!' : 'Cleared contract ID');
        showWalletModal(back);
      }
    },
  );
  row.append(input, saveCid);
  if (st.contractId) {
    const expLink = el('a', 'btn small', '↗ Explorer') as HTMLAnchorElement;
    expLink.href = explorerContractUrl(st.contractId);
    expLink.target = '_blank';
    expLink.rel = 'noopener noreferrer';
    expLink.setAttribute('data-tip', 'Open contract in Stellar.Expert Testnet Explorer');
    row.append(expLink);
  }

  const txHead = el('span', 'field-label', `Signed Transaction History (${stellar.txLog.length})`);
  const txList = el('div', 'tx-list');
  if (!stellar.txLog.length) {
    txList.append(el('div', 'tx-item', 'No signed transactions yet — actions signed in your wallet appear here.'));
  } else {
    for (const tx of stellar.txLog.slice(0, 12)) {
      const item = el('div', 'tx-item');
      const main = el('div', 'tx-item-main');
      main.append(
        el('span', 'tx-item-act', tx.action),
        el('span', 'tx-item-ledger', `L#${tx.ledger.toLocaleString()}`),
      );

      const right = el('div', 'tx-item-right');
      const statusMeta =
        tx.status === 'confirmed'
          ? { cls: 'ok', text: '✅ Confirmed', tip: 'Finalized on Stellar Testnet ledger' }
          : tx.status === 'pending'
            ? { cls: 'wait', text: '⏳ Pending', tip: 'Submitted to Stellar RPC — awaiting ledger close' }
            : tx.status === 'rejected'
              ? { cls: 'bad', text: '✖ Rejected', tip: 'Cancelled in wallet before signing' }
              : { cls: 'bad', text: '⚠ Failed', tip: tx.error || 'Transaction failed during simulation or broadcast' };
      const pill = el('span', `tx-pill ${statusMeta.cls}`, statusMeta.text);
      pill.setAttribute('data-tip', statusMeta.tip);
      right.append(pill);

      if (tx.url) {
        const a = el('a', '', `${tx.hash.slice(0, 8)}… ↗`) as HTMLAnchorElement;
        a.href = tx.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.setAttribute('data-tip', 'Inspect signed transaction on Stellar.Expert');
        right.append(a);
      }
      item.append(main, right);
      txList.append(item);
    }
  }

  const backRow = el('div', 'btns');
  backRow.append(tipBtn('btn', '← Back', 'Return to previous menu', back));

  card.append(badges, cidLabel, row, txHead, txList, backRow);
  openMenu(true, card);
}

function showAdmiralModal(back: () => void): void {
  if (gameKind === 'persistent' && stellar.status.contractId) {
    void syncOnChainDoctrine();
  }
  let agentSecretCache = '';
  const cloudAddr = stellar.cloudKeeperAddress;
  let browserAgentPub = stellar.delegatedAgentAddress;
  let fundingSuffix = browserAgentPub ? '' : ' · funding…';

  type ExecMode = 'cloud' | 'browser' | 'cli';
  const isCustomCliDelegate =
    gameKind === 'persistent' &&
    Boolean(doctrine.delegateAgent) &&
    doctrine.delegateAgent !== cloudAddr &&
    (!browserAgentPub || doctrine.delegateAgent !== browserAgentPub) &&
    doctrine.delegateAgent !== stellar.status.ownerAddress;

  // Default to Cloud 24/7 if VITE_KEEPER_PUBLIC_KEY is configured, otherwise Browser Tab
  // (while preserving an already-armed mode on-chain when reopening the modal).
  let execMode: ExecMode = cloudAddr ? 'cloud' : 'browser';
  if (gameKind === 'persistent' && doctrine.active && doctrine.delegateAgent) {
    if (cloudAddr && doctrine.delegateAgent === cloudAddr) {
      execMode = 'cloud';
    } else if (browserAgentPub && doctrine.delegateAgent === browserAgentPub) {
      execMode = 'browser';
    } else if (isCustomCliDelegate) {
      execMode = 'cli';
    }
  }

  const card = el('div', 'card');
  const head = el('div', 'modal-head');
  const mlpTag = el('span', 'modal-tag', '🧠 8→8→4 INTEGER MLP');
  mlpTag.setAttribute(
    'data-tip',
    'Deterministic 8→8→4 integer neural network running 100% inside the Soroban smart contract — zero external API keys',
  );
  head.append(el('h2', '', '🤖 AI Admiral'), mlpTag);

  const introP = el(
    'p',
    'card-sub',
    gameKind === 'persistent'
      ? 'On-chain Soroban neural autopilot — defends & expands using hard budget guardrails.'
      : 'Local Practice autopilot — defends & expands using your posture and spending caps.',
  );
  card.append(head, introP);

  const stat = el('div', 'status-box');
  const renderStat = () => {
    let execDesc = 'Local Practice Autopilot (in-browser)';
    if (gameKind === 'persistent') {
      if (doctrine.active && cloudAddr && doctrine.delegateAgent === cloudAddr) {
        execDesc = `☁ Cloud 24/7 Keeper (${shortAddr(cloudAddr)})`;
      } else if (doctrine.active && doctrine.delegateAgent && browserAgentPub && doctrine.delegateAgent !== browserAgentPub) {
        execDesc = `⌨ External CLI Agent (${shortAddr(doctrine.delegateAgent)})`;
      } else if (execMode === 'cloud' && cloudAddr) {
        execDesc = `☁ Cloud 24/7 Keeper (${shortAddr(cloudAddr)})`;
      } else if (execMode === 'cli' && doctrine.delegateAgent && doctrine.delegateAgent !== browserAgentPub) {
        execDesc = `⌨ External CLI Agent (${shortAddr(doctrine.delegateAgent)})`;
      } else {
        execDesc = `🖥 Browser Agent (${browserAgentPub ? shortAddr(browserAgentPub) : 'preparing…'})${fundingSuffix}`;
      }
    }
    const activePosture = POSTURE_ITEMS[doctrine.posture] || POSTURE_ITEMS[0];
    stat.innerHTML =
      `<b>Status:</b> ${doctrine.active ? `🟢 ARMED (${activePosture.icon} ${activePosture.name})` : '⚪ STANDBY (Manual Control)'}<br>` +
      `<b>Execution:</b> ${execDesc}<br>` +
      `<b>Epoch Spent:</b> ${doctrine.alloySpent}/${doctrine.maxAlloySpend} Alloy · ${doctrine.astralSpent}/${doctrine.maxAstralSpend} $ASTRAL<br>` +
      `<b>Last Order:</b> ${doctrine.lastAction}`;
  };
  renderStat();

  const pLabel = el('span', 'field-label', 'Tactical Posture');
  const pSeg = el('div', 'seg');
  let draftPosture = doctrine.posture;
  POSTURE_ITEMS.forEach((p, idx) => {
    const b = tipBtn(idx === draftPosture ? 'on' : '', `${p.icon} ${p.name}`, p.tip, () => {
      draftPosture = idx;
      [...pSeg.children].forEach((c, i) => c.classList.toggle('on', i === draftPosture));
    });
    pSeg.append(b);
  });

  const rLabel = el('span', 'field-label', 'Auto-Defend Garrison Scramble');
  const rSeg = el('div', 'seg');
  let draftRatio = doctrine.autoDefendRatio;
  [25, 50, 75].forEach((pct) => {
    const b = tipBtn(
      pct === draftRatio ? 'on' : '',
      `${pct}%`,
      `Allow AI Admiral to scramble up to ${pct}% of a world's garrison per order`,
      () => {
        draftRatio = pct;
        [...rSeg.children].forEach((c) => c.classList.toggle('on', c.textContent === `${draftRatio}%`));
      },
    );
    rSeg.append(b);
  });

  const capLabel = el('span', 'field-label', 'On-Chain Guardrails');
  const guardGrid = el('div', 'guardrail-grid');

  const alloyWrap = el('label', 'guard-field');
  alloyWrap.setAttribute(
    'data-tip',
    'Hard Soroban epoch budget: max Alloy the AI Admiral may spend on upgrades',
  );
  const alloyIn = el('input') as HTMLInputElement;
  alloyIn.type = 'number';
  alloyIn.min = '0';
  alloyIn.max = '2000';
  alloyIn.value = String(doctrine.maxAlloySpend);
  alloyIn.placeholder = 'Max Alloy';
  alloyWrap.append(el('span', '', '⚙ Alloy Cap'), alloyIn);

  const astralWrap = el('label', 'guard-field');
  astralWrap.setAttribute(
    'data-tip',
    'Hard Soroban epoch budget: max $ASTRAL tokens the AI Admiral may spend',
  );
  const astralIn = el('input') as HTMLInputElement;
  astralIn.type = 'number';
  astralIn.min = '0';
  astralIn.max = '500';
  astralIn.value = String(doctrine.maxAstralSpend);
  astralIn.placeholder = 'Max $ASTRAL';
  astralWrap.append(el('span', '', '✦ $ASTRAL Cap'), astralIn);

  const ttlPill = el('span', 'ttl-pill', '⏱ TTL: 1,000L (~70m)');
  ttlPill.setAttribute(
    'data-tip',
    'On-chain authorization expires automatically after 1,000 Stellar ledgers (~70 min)',
  );

  guardGrid.append(alloyWrap, astralWrap, ttlPill);

  const execLabel = el('span', 'field-label', 'Execution Mode');
  const execSeg = el('div', 'seg');
  const execModes: Array<{ id: ExecMode; label: string; tip: string }> = [
    {
      id: 'cloud',
      label: '☁ Cloud 24/7',
      tip: 'Vercel Cloud Keeper executes your Soroban neural doctrine 24/7 even when this tab is closed',
    },
    {
      id: 'browser',
      label: '🖥 Browser Tab',
      tip: 'Browser-held delegated keypair runs your doctrine automatically while this tab is open',
    },
    {
      id: 'cli',
      label: '⌨ External CLI',
      tip: 'Authorize a custom G… keypair to run pnpm agent -- --watch headless in a terminal',
    },
  ];
  const execNote = el('div', 'wp-sub');
  execNote.style.marginTop = '-4px';
  execNote.style.marginBottom = '6px';

  const agLabel = el('span', 'field-label', 'Delegated Agent Key');
  const agRow = el('div', 'row');
  const agIn = el('input') as HTMLInputElement;
  agIn.setAttribute(
    'data-tip',
    'Stellar G… public key authorized to crank neural_admiral_tick (cannot withdraw funds)',
  );
  let customCliCache = isCustomCliDelegate ? doctrine.delegateAgent : '';

  const copyCliBtn = tipBtn(
    'btn small',
    '📋 Copy CLI Cmd',
    'Copy ready-to-run pnpm agent -- --watch command with your Owner & Agent keys',
    async () => {
      const key = await stellar.ensureDelegatedAgentKey();
      agentSecretCache = key.secret;
      const ownerStr = stellar.status.ownerAddress || '<YOUR_OWNER_G_ADDRESS>';
      const cmdStr = `OWNER_ADDRESS=${ownerStr} AGENT_SECRET=${agentSecretCache} pnpm agent -- --watch`;
      try {
        await navigator.clipboard.writeText(cmdStr);
        toast('Copied 24/7 Headless CLI command to clipboard!', 3.2);
      } catch {
        toast('Clipboard unavailable — check browser permissions.', 3);
      }
    },
  );
  agIn.oninput = () => {
    if (execMode === 'cli') {
      customCliCache = agIn.value.trim();
    }
  };
  agRow.append(agIn, copyCliBtn);

  const syncExecModeUi = () => {
    [...execSeg.children].forEach((c, idx) => c.classList.toggle('on', execModes[idx].id === execMode));
    if (execMode === 'cloud') {
      agIn.readOnly = true;
      agIn.value = cloudAddr;
      agIn.placeholder = cloudAddr
        ? `${cloudAddr} (Vercel Cloud 24/7 Keeper)`
        : 'Set VITE_KEEPER_PUBLIC_KEY + KEEPER_SECRET on Vercel';
      copyCliBtn.hidden = true;
      execNote.textContent = cloudAddr
        ? `Vercel Cloud Keeper (${shortAddr(cloudAddr)}) — runs 24/7 even when this tab closes.`
        : 'Cloud Keeper not configured — set VITE_KEEPER_PUBLIC_KEY or choose Browser Tab.';
    } else if (execMode === 'browser') {
      agIn.readOnly = true;
      agIn.value = browserAgentPub;
      agIn.placeholder = browserAgentPub
        ? `${browserAgentPub} (Browser Delegated Agent)`
        : 'Preparing dedicated Browser Delegated Agent (G…)';
      copyCliBtn.hidden = false;
      execNote.textContent = `Browser Agent (${browserAgentPub ? shortAddr(browserAgentPub) : 'preparing…'}) — executes automatically while tab is open.`;
    } else {
      agIn.readOnly = false;
      agIn.value = customCliCache || browserAgentPub;
      agIn.placeholder = 'Paste custom G… agent public key for pnpm agent -- --watch';
      copyCliBtn.hidden = false;
      execNote.textContent = 'Authorize any custom G… agent key to run headless via `pnpm agent -- --watch`.';
    }
    renderStat();
  };

  execModes.forEach((m) => {
    const b = tipBtn(m.id === execMode ? 'on' : '', m.label, m.tip, () => {
      if (execMode === 'cli') customCliCache = agIn.value.trim();
      execMode = m.id;
      syncExecModeUi();
    });
    execSeg.append(b);
  });
  syncExecModeUi();

  // Automatically initialize & Friendbot-fund the dedicated Browser Delegated Agent key
  void stellar.ensureDelegatedAgentKey().then((key) => {
    agentSecretCache = key.secret;
    browserAgentPub = key.publicKey;
    fundingSuffix = key.funded ? ' · Funded on Testnet' : ' · Ready';
    if (doctrine.active && doctrine.delegateAgent === key.publicKey && execMode === 'cli' && customCliCache === key.publicKey) {
      customCliCache = '';
      execMode = 'browser';
    }
    if (gameKind === 'persistent' && !cloudAddr) {
      introP.textContent = `On-chain Soroban neural autopilot — authorized Browser Agent: ${shortAddr(key.publicKey)}.`;
    }
    syncExecModeUi();
  });

  const save = async (activate: boolean) => {
    const maxA = Math.max(0, Number(alloyIn.value) || 0);
    const maxS = Math.max(0, Number(astralIn.value) || 0);
    let targetAgent = '';
    if (execMode === 'cloud') {
      if (activate && gameKind === 'persistent' && !cloudAddr) {
        toast('Cloud 24/7 Keeper not configured — set VITE_KEEPER_PUBLIC_KEY + KEEPER_SECRET on Vercel, or select Browser Tab.', 3.8);
        return;
      }
      targetAgent = cloudAddr || doctrine.delegateAgent || browserAgentPub;
    } else if (execMode === 'browser') {
      if (!browserAgentPub) {
        const key = await stellar.ensureDelegatedAgentKey();
        browserAgentPub = key.publicKey;
      }
      targetAgent = browserAgentPub;
    } else {
      targetAgent = agIn.value.trim();
      if (activate && gameKind === 'persistent' && (!targetAgent.startsWith('G') || targetAgent.length < 50)) {
        toast('Paste a valid Stellar G… public key for External CLI mode.', 3.4);
        return;
      }
    }
    if (!targetAgent) {
      const key = await stellar.ensureDelegatedAgentKey();
      targetAgent = key.publicKey;
    }
    const res = await stellar.confirmAndSetDoctrine({
      delegateAgent: targetAgent,
      active: activate,
      posture: draftPosture,
      autoDefendRatio: draftRatio,
      maxAlloySpend: maxA,
      maxAstralSpend: maxS,
      ttlLedgers: 1000,
    });
    if (!res.ok) {
      toast(res.rejected ? 'Doctrine update cancelled.' : res.error || 'Doctrine TX failed');
      return;
    }
    doctrine.active = activate;
    doctrine.posture = draftPosture;
    doctrine.autoDefendRatio = draftRatio;
    doctrine.maxAlloySpend = maxA;
    doctrine.maxAstralSpend = maxS;
    doctrine.alloySpent = 0;
    doctrine.astralSpent = 0;
    doctrine.shipsDispatched = 0;
    doctrine.delegateAgent = targetAgent;
    doctrine.expiresLedger = sim.ledger + 1000;
    lastAdmiralTxLedger = 0;
    $('#btn-admiral').classList.toggle('admiral-on', doctrine.active);
    $('#btn-admiral').textContent = doctrine.active ? 'AI: ON' : 'AI Admiral';
    const armedWithCloud = Boolean(activate && cloudAddr && targetAgent === cloudAddr);
    recordAdmiralActivity(
      activate
        ? armedWithCloud
          ? 'Cloud 24/7 AI Admiral ARMED — runs even when you close this tab!'
          : `Armed (${POSTURE_NAMES[draftPosture]} · ${draftRatio}% scramble · ${maxA}A / ${maxS} $ASTRAL cap)`
        : 'Disarmed — returned to manual command.',
      true,
    );
    if (armedWithCloud) {
      void triggerCloudKeeperPing();
    }
    toast(
      activate
        ? armedWithCloud
          ? 'Cloud 24/7 AI Admiral ARMED!'
          : 'On-Chain AI Admiral Doctrine ARMED!'
        : 'AI Admiral set to Standby.',
      3,
    );
    back();
  };

  const logLabel = el('span', 'field-label', `AI Admiral Activity Log (${doctrine.log.length})`);
  const logList = el('div', 'tx-list');
  if (!doctrine.log.length) {
    logList.append(el('div', 'tx-item', 'No AI Admiral orders executed yet — arm doctrine to defend automatically.'));
  } else {
    for (const entry of doctrine.log) {
      logList.append(el('div', 'tx-item', entry));
    }
  }

  const btns = el('div', 'btns');
  const armBtn = tipBtn(
    'btn go',
    '✍ Sign & Arm AI Admiral',
    'Sign Soroban set_doctrine TX to arm AI Admiral with these guardrails',
    () => void save(true),
  );
  const offBtn = tipBtn(
    'btn',
    '⏸ Disarm',
    'Set AI Admiral to Standby and return to 100% manual control',
    () => void save(false),
  );
  const backBtn = tipBtn('btn', '← Close', 'Close without changing on-chain doctrine', back);
  btns.append(armBtn, offBtn, backBtn);

  card.append(stat, execLabel, execSeg, execNote, pLabel, pSeg, rLabel, rSeg, capLabel, guardGrid, agLabel, agRow, logLabel, logList, btns);
  openMenu(true, card);
}

function showVictoryMenu(winnerFaction: FactionId, reason: 'supremacy' | 'relics'): void {
  paused = true;
  if (view.shipCamFleetId >= 0 || hud.classList.contains('ship-cam')) {
    exitShipBridge();
  }
  if (view.surfacePlanetId >= 0 || hud.classList.contains('surface-cam')) {
    view.exitSurfaceView();
  }
  targetMode = 'none';
  const won = winnerFaction === playerFaction;
  const card = el('div', 'card');

  const head = el('div', 'modal-head');
  const reasonTag = el(
    'span',
    `modal-tag ${reason === 'relics' ? 'gold' : 'mint'}`,
    reason === 'relics' ? '✦ RELIC SUPREMACY' : '🌌 55% DOMINANCE',
  );
  reasonTag.setAttribute(
    'data-tip',
    reason === 'relics'
      ? `Victory by holding all 4 Core Pulsar Relics for ${RELIC_HOLD_LEDGERS} ledgers`
      : 'Victory by controlling over 55% of all worlds in the spiral galaxy',
  );
  head.append(
    el('h2', '', won ? '🏆 Galaxy Conquered!' : `⚔ ${FACTIONS[winnerFaction].name} Prevails`),
    reasonTag,
  );

  const summary = el(
    'p',
    'card-sub',
    reason === 'relics'
      ? `${FACTIONS[winnerFaction].name} held all 4 Core Pulsar Relics for ${RELIC_HOLD_LEDGERS} ledgers.`
      : `${FACTIONS[winnerFaction].name} dominated over 55% of the spiral galaxy by L#${sim.ledger.toLocaleString()}.`,
  );

  const myWorlds = sim.planets.filter((p) => p.faction === playerFaction).length;
  const cmd = sim.commanders.get(myAddr());
  const stats = el('div', 'victory-stats');
  const statItems = [
    {
      ico: '🌍',
      val: `${myWorlds} / ${sim.planets.length}`,
      lbl: 'Worlds Held',
      tip: 'Planets controlled by your empire when victory was reached',
    },
    {
      ico: '🚀',
      val: `${cmd?.shipsLaunched ?? 0}`,
      lbl: 'Ships Launched',
      tip: 'Total starships dispatched by your command this match',
    },
    {
      ico: '⚔',
      val: `${cmd?.planetsCaptured ?? 0}`,
      lbl: 'Worlds Captured',
      tip: 'Neutral or rival worlds captured during this campaign',
    },
    {
      ico: '⏱',
      val: `L#${sim.ledger.toLocaleString()}`,
      lbl: 'Final Ledger',
      tip: 'Stellar ledger sequence at match completion',
    },
  ];
  for (const s of statItems) {
    const sc = el('div', 'vstat-card');
    sc.setAttribute('data-tip', s.tip);
    const txt = el('div');
    txt.append(el('div', 'vstat-val', s.val), el('div', 'vstat-lbl', s.lbl));
    sc.append(el('span', 'vstat-ico', s.ico), txt);
    stats.append(sc);
  }

  const btns = el('div', 'btns');
  const again = tipBtn(
    'btn go',
    '🔄 Play Again',
    'Start a fresh campaign in the current mode',
    () => void startNewMatch(gameKind),
  );
  const enterPersistent = tipBtn(
    'btn',
    '🌌 Enter Persistent Galaxy',
    'Jump into the live 42-world Stellar Testnet multiplayer galaxy',
    () => {
      if (stellar.status.walletKind === 'none') {
        returnToTitle();
        toast('Choose Varial Wallet or Instant Testnet Key to enter the Persistent Galaxy!', 3.8);
      } else {
        void startNewMatch('persistent');
      }
    },
  );
  const title = tipBtn('btn', '🏠 Main Menu', 'Return to Title Screen & wallet selector', () => returnToTitle());
  btns.append(again, enterPersistent, title);

  card.append(head, summary, stats, btns);
  openMenu(true, card);
}

// ---- HUD & Dock ----
function updateLedgerHud(): void {
  const st = stellar.status;
  $('#ledger-pill').className = st.mode === 'contract' ? 'contract' : st.mode === 'testnet-live' ? 'live' : '';
  $('#ledger-mode').textContent =
    st.mode === 'contract'
      ? `P${st.protocolVersion} SOROBAN`
      : st.mode === 'testnet-live'
        ? `P${st.protocolVersion} BELL`
        : 'LOCAL P30';
  $('#ledger-num').textContent = `L#${sim.ledger.toLocaleString()}`;
  const elapsedMs = Math.round(sim.subLedger * sim.ledgerSeconds * 1000);
  $('#ledger-sec').textContent = `+${elapsedMs}ms`;
}

const ACTION_ICONS = ['⛏', '🏭', '🛡', '🌀', '⚡', '🔥'] as const;

function buildActionButtons(): void {
  const wrap = $('#actions');
  wrap.replaceChildren();
  ACTIONS.forEach((act) => {
    const btn = el('button', 'act-btn') as HTMLButtonElement;
    btn.dataset.kind = String(act.kind);
    btn.dataset.tip = `${act.desc} (Hotkey: ${act.key})`;
    btn.innerHTML =
      `<div class="act-top">` +
      `<span class="act-name"><span class="act-ico">${ACTION_ICONS[act.kind]}</span>${act.name}</span>` +
      `<kbd>${act.key}</kbd>` +
      `</div>` +
      `<div class="act-meta"><span class="act-cost"></span><span class="act-lvl"></span></div>`;
    btn.onclick = () => {
      const pid = [...selected][0];
      if (pid !== undefined) void issueUpgrade(pid, act.kind);
    };
    wrap.append(btn);
  });
}

function syncFollowButton(pid: number): void {
  const followId = view.followPlanetId;
  const followBtn = $('#btn-follow');
  const isFollowing = followId === pid;
  followBtn.classList.toggle('armed', isFollowing);
  followBtn.textContent = isFollowing ? '◎ Following' : '◎ Follow';
}

function toggleFollowSelectedPlanet(): void {
  const pid = [...selected][0];
  if (pid === undefined) return;
  const nextId = view.followPlanetId === pid ? -1 : pid;
  view.setFollowPlanet(nextId);
  updateDock();
}

function updateDock(): void {
  hud.classList.toggle('surface-cam', view.surfacePlanetId >= 0);
  const selectedId = [...selected][0];
  view.setStationBuildMode(mode === 'play' && targetMode === 'station', myAddr(), selectedId);
  const dock = $('#dock');
  const pid = selectedId;
  const inShipCam = view.shipCamFleetId >= 0;
  if (pid === undefined || inShipCam || (mode !== 'play' && mode !== 'spectate')) {
    dock.hidden = true;
    return;
  }
  const p = sim.planets[pid];
  if (!p) { dock.hidden = true; return; }
  dock.hidden = false;

  const b = BIOMES[p.def.biome];
  const rates = sim.planetRates(p);
  const isMine = mode === 'play' && p.owner === myAddr();

  $('#p-name').textContent = p.def.name;
  const pBiome = $('#p-biome');
  pBiome.textContent = b.name;
  pBiome.style.color = b.palette.css;
  $('#p-rich').textContent = '★'.repeat(p.def.richness);
  const pOwner = $('#p-owner');
  pOwner.textContent = playerTag(p.owner, p.faction);
  pOwner.style.color = FACTIONS[p.faction].color;

  const defStatus =
    p.ships <= 0
      ? '0 troops · OPEN'
      : isMine
        ? `🛡 ${p.ships}/${sim.planetCap(p)}`
        : p.faction === 0
          ? `⚔ ${p.ships} neutral`
          : `⚔ ${p.ships} enemy`;
  $('#p-ships').textContent = defStatus;
  $('#p-rates').textContent = `+${rates.alloy}A +${rates.crystal}C +${rates.flux}F /L`;
  $('#p-def').textContent = `ARMOR ${100 + p.shield * 28 + b.defenseBonus}%`;

  $('#btn-surface').textContent = view.surfacePlanetId === p.id ? 'Exit Surface' : '🌍 Surface';
  syncFollowButton(p.id);

  const controls = $('#dock-controls');
  controls.hidden = !isMine;
  if (!isMine) return;

  $('#btn-target').classList.toggle('armed', targetMode === 'attack');
  $('#btn-target').textContent = targetMode === 'attack' ? 'Click Target…' : '🚀 Send';
  $('#btn-scout').classList.toggle('armed', targetMode === 'scout');
  $('#btn-scout').textContent = targetMode === 'scout' ? 'Click Target…' : '🔭 Scout';
  $('#btn-stealth').classList.toggle('armed', targetMode === 'stealth');
  $('#btn-stealth').textContent = targetMode === 'stealth' ? 'Click Target…' : '◈ Stealth';
  const btnStation = document.querySelector<HTMLButtonElement>('#btn-station');
  if (btnStation) {
    const owner = myAddr();
    const ownedCount = sim.planets.filter((pl) => pl.owner === owner).length;
    const maxStations = maxStationsForPlanets(ownedCount);
    const liveStations = sim.stations.filter((st) => st.owner === owner && st.hp > 0).length;
    btnStation.classList.toggle('armed', targetMode === 'station');
    btnStation.textContent = targetMode === 'station' ? '🛰 Click Ring…' : `🛰 Base (${liveStations}/${maxStations})`;
    btnStation.dataset.tip = `Deploy orbiting Space Defense Station within cyan perimeter (${STATION_COST.alloy}A·${STATION_COST.crystal}C·${STATION_COST.flux}F · ${liveStations}/${maxStations} active, 1 per 2 worlds)`;
  }

  const cmd = sim.commanders.get(myAddr());
  $('#actions').querySelectorAll<HTMLButtonElement>('.act-btn').forEach((btn) => {
    const kind = Number(btn.dataset.kind) as UpgradeKind;
    const act = ACTIONS[kind];
    const lvl = kind === 0 ? p.extractor : kind === 1 ? p.shipyard : kind === 2 ? p.shield : kind === 3 ? p.warpGate : 0;
    const maxed = act.maxLvl > 0 && lvl >= act.maxLvl;
    const cost = upgradeCost(kind, lvl);
    btn.disabled = !cmd || maxed || cmd.alloy < cost.alloy || cmd.crystal < cost.crystal || cmd.flux < cost.flux;
    btn.classList.toggle('is-maxed', maxed);
    btn.querySelector('.act-cost')!.textContent = maxed
      ? 'MAXED'
      : [cost.alloy ? `${cost.alloy}A` : '', cost.crystal ? `${cost.crystal}C` : '', cost.flux ? `${cost.flux}F` : ''].filter(Boolean).join('·');
    btn.querySelector('.act-lvl')!.textContent =
      act.maxLvl > 0
        ? '●'.repeat(lvl) + '○'.repeat(Math.max(0, act.maxLvl - lvl))
        : kind === 4
          ? '+12'
          : '+20';
  });
}

const planetTags: HTMLElement[] = [];
function ensurePlanetTags(): void {
  if (planetTags.length === sim.planets.length) return;
  const wrap = $('#labels');
  wrap.replaceChildren();
  planetTags.length = 0;
  for (const p of sim.planets) {
    const d = el('div', 'p-tag');
    d.innerHTML = `<div class="p-alert" hidden></div><div class="p-pill"><span class="p-cnt"></span><span class="p-res"></span></div><span class="p-sub">${p.def.name}</span>`;
    wrap.append(d);
    planetTags.push(d);
  }
}

let lastNomadKey = '';

function updateNomadBar(): void {
  const bar = $('#nomad-bar');
  const dockOpen = !$('#dock').hidden;
  const inShipCam = view.shipCamFleetId >= 0;
  if (mode !== 'play' || view.surfacePlanetId >= 0 || inShipCam) {
    if (lastNomadKey !== 'hidden') {
      bar.hidden = true;
      lastNomadKey = 'hidden';
    }
    return;
  }

  const owner = myAddr();
  const ownedCount = sim.planets.filter((p) => p.owner === owner).length;
  const myMs = sim.motherships.find((m) => m.alive && m.owner === owner);

  if (ownedCount === 0 && !myMs) {
    const key = `eliminated:${dockOpen ? 1 : 0}`;
    if (key !== lastNomadKey) {
      lastNomadKey = key;
      bar.hidden = false;
      bar.classList.add('eliminated');
      bar.classList.toggle('above-dock', dockOpen);
      $('#nomad-status').textContent = '⚠ ALL WORLDS LOST — Re-enter from deep space!';
      const btn = el('button', 'mini-btn cyan-outline', '🚀 Warp In Nomad Mothership (35 Ships)') as HTMLButtonElement;
      btn.type = 'button';
      btn.onclick = () => void issueRejoinNomad();
      $('#nomad-actions').replaceChildren(btn);
    }
    return;
  }

  if (myMs) {
    const armed = targetMode === 'nomad-invade';
    const key = `alive:${myMs.ships}:${armed ? 1 : 0}:${dockOpen ? 1 : 0}`;
    if (key !== lastNomadKey) {
      lastNomadKey = key;
      bar.hidden = false;
      bar.classList.remove('eliminated');
      bar.classList.toggle('above-dock', dockOpen);
      $('#nomad-status').textContent = `🚀 NOMAD MOTHERSHIP · ${myMs.ships} ships`;

      const invBtn = el('button', `mini-btn${armed ? ' armed' : ''}`, armed ? 'Click Target Planet…' : 'Invade Planet') as HTMLButtonElement;
      invBtn.type = 'button';
      invBtn.onclick = () => {
        targetMode = targetMode === 'nomad-invade' ? 'none' : 'nomad-invade';
        updateNomadBar();
        updateDock();
      };

      const moveBtn = el('button', 'mini-btn cyan-outline', 'Relocate Rim') as HTMLButtonElement;
      moveBtn.type = 'button';
      moveBtn.onclick = () => {
        const cur = sim.motherships.find((m) => m.alive && m.owner === myAddr());
        if (!cur) return;
        const nx = cur.x === 0 && cur.z === 0 ? 360 : Math.round(-cur.z);
        const nz = cur.x === 0 && cur.z === 0 ? 0 : Math.round(cur.x);
        void issueMoveMothership(nx, nz);
      };

      const ctrBtn = el('button', 'mini-btn', 'Center') as HTMLButtonElement;
      ctrBtn.type = 'button';
      ctrBtn.onclick = () => {
        const cur = sim.motherships.find((m) => m.alive && m.owner === myAddr());
        if (cur) view.focusPoint(cur.x, 9, cur.z, 120);
      };

      $('#nomad-actions').replaceChildren(invBtn, moveBtn, ctrBtn);
    }
    return;
  }

  if (lastNomadKey !== 'hidden') {
    bar.hidden = true;
    lastNomadKey = 'hidden';
  }
}

function enterShipBridge(fleetId: number): void {
  const f = sim.fleets.find((fl) => fl.id === fleetId);
  if (!f) return;
  if (mode === 'play' && f.isStealth && !f.revealed && f.owner === myAddr() && f.arriveLedger <= sim.ledger) {
    void issueRevealStealth(f.id);
    return;
  }
  hideGlobalTip();
  if (view.surfacePlanetId >= 0 || hud.classList.contains('surface-cam')) {
    view.exitSurfaceView();
  }
  view.setFollowPlanet(-1);
  targetMode = 'none';
  ptr.dragOriginPlanet = -1;
  $('#route-tip').hidden = true;
  view.setPreviewRoute(-1, -1, 0);
  view.setStationBuildMode(false, '');
  view.enterShipCam(fleetId);
  const inShipCam = view.shipCamFleetId >= 0;
  hud.classList.remove('surface-cam');
  $('#surface-bar').hidden = true;
  hud.classList.toggle('ship-cam', inShipCam);
  snd.fx('select');
  updateNomadBar();
  updateDock();
  updateShipCamHud();
}

function exitShipBridge(): void {
  hideGlobalTip();
  view.exitShipCam();
  hud.classList.remove('ship-cam');
  $('#ship-cam-bar').hidden = true;
  updateNomadBar();
  updateDock();
}

function updateShipCamHud(): void {
  const bar = $('#ship-cam-bar');
  const fid = view.shipCamFleetId;
  const f = fid >= 0 ? sim.fleets.find((fl) => fl.id === fid) : undefined;
  if (fid >= 0 && !f) {
    view.exitShipCam();
  }
  const inShipCam = view.shipCamFleetId >= 0 && Boolean(f);
  hud.classList.toggle('ship-cam', inShipCam);
  if (!inShipCam || !f) {
    if (!bar.hidden) {
      bar.hidden = true;
      updateNomadBar();
      updateDock();
    }
    return;
  }
  bar.hidden = false;
  const isMothershipDrop = f.fromPlanet === 0xffffffff;
  const originName = isMothershipDrop ? 'Nomad Mothership' : sim.planets[f.fromPlanet]?.def.name ?? `P#${f.fromPlanet}`;
  const targetName = sim.planets[f.toPlanet]?.def.name ?? `P#${f.toPlanet}`;
  const remNum = Math.max(0, Math.ceil(f.arriveLedger - sim.smoothLedger));
  const etaLabel = remNum <= 0 ? 'Arriving' : `${remNum}L`;
  const isStealth = Boolean(f.isStealth && !f.revealed);
  const shipStr = isStealth && f.owner !== myAddr() ? '??? ships' : `${f.ships} ships`;
  $('#ship-cam-title').textContent = `COMMANDER BRIDGE · FLEET #${f.id}`;
  $('#ship-cam-meta').textContent = `${shipStr} · ${originName} → ${targetName} · ETA ${etaLabel}`;
  const canRecall = mode === 'play' && f.owner === myAddr() && !isMothershipDrop && f.arriveLedger > sim.ledger;
  $('#btn-recall-fleet').hidden = !canRecall;
}

function updateHudFrame(): void {
  hud.classList.toggle('surface-cam', view.surfacePlanetId >= 0);
  updateNomadBar();
  updateShipCamHud();
  const cmd = sim.commanders.get(myAddr());
  const inc = sim.empireIncome(myAddr());
  if (cmd) {
    $('#r-alloy').textContent = String(Math.floor(cmd.alloy));
    $('#r-crystal').textContent = String(Math.floor(cmd.crystal));
    $('#r-flux').textContent = String(Math.floor(cmd.flux));
    $('#r-astral').textContent = String(Math.floor(cmd.astral));
    $('#ri-alloy').textContent = `+${inc.alloy}/L`;
    $('#ri-crystal').textContent = `+${inc.crystal}/L`;
    $('#ri-flux').textContent = `+${inc.flux}/L`;
  }

  $('#ledger-fill').style.transform = `scaleX(${Math.max(0.02, sim.subLedger).toFixed(3)})`;
  $('#ledger-num').textContent = `L#${sim.ledger.toLocaleString()}`;
  $('#ledger-sec').textContent = `+${Math.round(sim.subLedger * sim.ledgerSeconds * 1000)}ms`;

  // Show glowing Reveal button whenever one of our stealth fleets has reached its arrival ledger!
  const readyStealthFleets = sim.fleets.filter(
    (f) => f.isStealth && !f.revealed && f.owner === myAddr() && f.arriveLedger <= sim.ledger,
  );
  const hasReadyStealth = readyStealthFleets.length > 0;
  const revBtn = $('#btn-reveal');
  revBtn.hidden = !hasReadyStealth;
  if (hasReadyStealth) {
    const firstTarget = sim.planets[readyStealthFleets[0].toPlanet]?.def.name || 'Target';
    revBtn.textContent =
      readyStealthFleets.length > 1
        ? `◈ Reveal Strikes (${readyStealthFleets.length})`
        : `◈ Reveal (${firstTarget})`;
  }

  // Dominance Bar
  const dom = $('#dom-bar');
  const counts = [0, 0, 0, 0, 0];
  for (const p of sim.planets) counts[p.faction]++;
  if (dom.children.length !== 5) {
    dom.replaceChildren(...FACTIONS.map((f) => { const s = el('span'); s.style.background = f.color; return s; }));
  }
  for (let i = 0; i < 5; i++) (dom.children[i] as HTMLElement).style.width = `${((counts[i] / sim.planets.length) * 100).toFixed(1)}%`;
  $('#dom-score').textContent =
    mode === 'spectate'
      ? `${FACTIONS[1].short} ${counts[1]} · ${FACTIONS[2].short} ${counts[2]} · ${FACTIONS[3].short} ${counts[3]} · ${FACTIONS[4].short} ${counts[4]}`
      : `Worlds: ${counts[playerFaction]} / ${sim.planets.length}`;

  const relicsOwned =
    mode === 'spectate'
      ? sim.planets.filter((p) => p.def.orbitRing === 0 && p.faction !== 0).length
      : sim.planets.filter((p) => p.def.orbitRing === 0 && p.faction === playerFaction).length;
  const rEl = $('#relic-status');
  if (sim.relicHolder !== 0) {
    rEl.textContent = `${FACTIONS[sim.relicHolder].short} Relics 4/4 · ${Math.max(0, RELIC_HOLD_LEDGERS - sim.relicHoldLedgers)}L`;
    rEl.classList.add('hot');
  } else {
    rEl.textContent = mode === 'spectate' ? `Core Relics Claimed: ${relicsOwned} / 4` : `Core Relics: ${relicsOwned} / 4`;
    rEl.classList.remove('hot');
  }

  // Surface View banner toggle (shows real Day / Twilight / Night side of the planet!)
  const sBar = $('#surface-bar');
  if (view.surfacePlanetId >= 0) {
    const sp = sim.planets[view.surfacePlanetId];
    sBar.hidden = false;
    const fighting =
      sp.contestedLedger >= sim.ledger - 2 ||
      sim.fleets.some((f) => f.toPlanet === sp.id && f.owner !== sp.owner && f.mission === 0);
    const phase = view.getSurfaceDayPhase();
    $('#surf-name').textContent = `${sp.def.name} · ${phase}`;
    $('#surf-meta').textContent = fighting
      ? '⚔ BATTLE OVERHEAD · Drag 360° · W A S D fly to day/night side · Scroll altitude'
      : 'Aerial Recon · Drag 360° · W A S D fly to opposite side for Night Sky · Scroll altitude';
  } else {
    sBar.hidden = true;
  }
  if (mode === 'spectate') {
    const claimed = sim.planets.length - counts[0];
    const activeFleets = sim.fleets.length;
    $('#spec-meta').textContent = `L#${sim.ledger.toLocaleString()} · ${claimed}/${sim.planets.length} Worlds · ${relicsOwned}/4 Relics · ${activeFleets} Fleet${activeFleets === 1 ? '' : 's'}`;
  }
  const selPid = [...selected][0];
  if (selPid !== undefined) syncFollowButton(selPid);

  // Group incoming fleets per planet so players see resources & active exploration BEFORE clicking!
  const incStats = new Map<number, { atk: number; scout: number; stealth: number; stealthReadyMine: boolean }>();
  for (const f of sim.fleets) {
    const cur = incStats.get(f.toPlanet) || { atk: 0, scout: 0, stealth: 0, stealthReadyMine: false };
    if (f.isStealth && !f.revealed) {
      cur.stealth += 1;
      if (f.owner === myAddr() && f.arriveLedger <= sim.ledger) cur.stealthReadyMine = true;
    } else if (f.mission === 1) cur.scout += f.ships;
    else cur.atk += f.ships;
    incStats.set(f.toPlanet, cur);
  }

  ensurePlanetTags();
  updateMyWorldsPanel();
  for (let i = 0; i < sim.planets.length; i++) {
    const p = sim.planets[i];
    const tag = planetTags[i];
    if (view.surfacePlanetId >= 0) {
      tag.style.display = 'none';
      continue;
    }
    const livePos = view.planetLivePos[i] || p.def;
    const proj = view.project(livePos.x, livePos.y + p.def.radius * 1.9, livePos.z);
    if (!proj.visible || proj.x < -60 || proj.x > innerWidth + 60 || proj.y < -40 || proj.y > innerHeight + 40) {
      tag.style.display = 'none';
      continue;
    }
    tag.style.display = 'flex';
    tag.style.transform = `translate(${proj.x | 0}px, ${proj.y | 0}px) translate(-50%, -100%)`;
    tag.classList.toggle('sel', selected.has(p.id));

    // Active exploration / assault alert badge directly above the planet!
    const alertEl = tag.children[0] as HTMLElement;
    const inc = incStats.get(p.id);
    if (inc && inc.stealthReadyMine) {
      alertEl.hidden = false;
      alertEl.className = 'p-alert stealth';
      alertEl.textContent = '◈ Arrived · Click Reveal!';
    } else if (inc && inc.stealth > 0) {
      alertEl.hidden = false;
      alertEl.className = 'p-alert stealth';
      alertEl.textContent = '◈ ??? stealth';
    } else if (inc && inc.atk > 0) {
      alertEl.hidden = false;
      alertEl.className = 'p-alert attack';
      alertEl.textContent = `⚔ ${inc.atk} incoming`;
    } else if (inc && inc.scout > 0) {
      alertEl.hidden = false;
      alertEl.className = 'p-alert scout';
      alertEl.textContent = '◎ exploring';
    } else if (p.exploredBy !== null && p.faction === 0) {
      alertEl.hidden = false;
      alertEl.className = 'p-alert scout';
      alertEl.textContent = 'surveyed';
    } else {
      alertEl.hidden = true;
    }

    const pill = tag.children[1] as HTMLElement;
    const isMine = p.owner === myAddr();
    pill.style.setProperty('--c', p.ships <= 0 ? '#4ade80' : FACTIONS[p.faction].color);
    pill.children[0].textContent =
      p.ships <= 0
        ? '0 OPEN'
        : isMine
          ? `🛡 ${p.ships}`
          : p.faction === 0
            ? `⛨ ${p.ships}`
            : `⚔ ${p.ships}`;
    const rates = sim.planetRates(p);
    // Resource yield visible right on every planet BEFORE clicking!
    pill.children[1].innerHTML =
      `<span class="ra">${rates.alloy}A</span>` +
      `<span class="rc">${rates.crystal}C</span>` +
      (rates.flux >= 3 ? `<span class="rf">${rates.flux}F</span>` : '');

    const sub = tag.children[2] as HTMLElement;
    sub.style.display = selected.has(p.id) || hovered === p.id || p.def.orbitRing === 0 ? 'block' : 'none';
  }

  // Fleet ETA tags (or live Aerial Colony/Troop Scanner tags when flying over a planet!)
  const fWrap = $('#fleet-labels');
  if (view.surfacePlanetId >= 0) {
    const pois = view.getSurfaceObjectLabels(sim);
    while (fWrap.children.length < pois.length) fWrap.append(el('div', 'f-tag'));
    while (fWrap.children.length > pois.length) fWrap.lastElementChild!.remove();
    for (let i = 0; i < pois.length; i++) {
      const item = pois[i];
      const node = fWrap.children[i] as HTMLElement;
      node.style.display = 'block';
      node.className = `f-tag ${item.kind}`;
      node.style.transform = `translate(${item.x | 0}px, ${item.y | 0}px) translate(-50%, -100%)`;
      node.textContent = item.label;
      node.onpointerdown = null;
      node.onpointerup = null;
      node.onclick = null;
    }
  } else {
    while (fWrap.children.length < sim.fleets.length) fWrap.append(el('div', 'f-tag'));
    while (fWrap.children.length > sim.fleets.length) fWrap.lastElementChild!.remove();
    for (let i = 0; i < sim.fleets.length; i++) {
      const f = sim.fleets[i];
      const node = fWrap.children[i] as HTMLElement;
      const proj = view.fleetScreenPos(sim, f);
      if (!proj.visible) { node.style.display = 'none'; continue; }
      const remNum = Math.ceil(f.arriveLedger - sim.smoothLedger);
      const remLabel = remNum <= 0 ? 'NOW' : `${remNum}L`;
      const isStealth = Boolean(f.isStealth && !f.revealed);
      const isMine = f.owner === myAddr();
      const isArrivedMineStealth = mode === 'play' && isStealth && isMine && f.arriveLedger <= sim.ledger;
      node.style.display = 'block';
      node.className = isArrivedMineStealth ? 'f-tag stealth-ready' : 'f-tag';
      node.style.transform = `translate(${proj.x | 0}px, ${proj.y | 0}px) translate(-50%, -100%)`;
      const fleetWho = isMine
        ? 'You'
        : f.owner.startsWith('G') && f.owner.length > 10
          ? `${FACTIONS[f.faction].short} ${shortAddr(f.owner)}`
          : FACTIONS[f.faction].short;
      node.style.setProperty('--c', isStealth ? '#c084fc' : f.mission === 1 ? '#38bdf8' : FACTIONS[f.faction].color);
      node.textContent = isStealth
        ? isMine
          ? `${fleetWho} · ◈ [${f.ships}] · ${isArrivedMineStealth ? 'REVEAL' : remLabel}`
          : `${fleetWho} · ◈ ??? · ${remLabel}`
        : f.mission === 1
          ? `${fleetWho} · ◎ ${f.ships} · ${remLabel}`
          : `${fleetWho} · ⚔ ${f.ships} · ${remLabel}`;
      node.onpointerdown = (ev) => {
        ev.stopPropagation();
      };
      node.onpointerup = (ev) => {
        ev.stopPropagation();
      };
      node.onclick = (ev) => {
        ev.stopPropagation();
        if (mode !== 'play' && mode !== 'spectate') return;
        if (f.isStealth && !f.revealed && f.owner === myAddr() && f.arriveLedger <= sim.ledger) {
          void issueRevealStealth(f.id);
          return;
        }
        enterShipBridge(f.id);
      };
    }
  }

  // Live Trajectory Preview Arc
  const previewSrc =
    ptr.dragOriginPlanet >= 0
      ? ptr.dragOriginPlanet
      : targetMode !== 'none' && targetMode !== 'nomad-invade' && targetMode !== 'station' && selected.size > 0
        ? [...selected][0]
        : -1;
  const routeTip = $('#route-tip');
  if (mode === 'play' && targetMode === 'station' && view.surfacePlanetId < 0) {
    view.setPreviewRoute(-1, -1, 0);
    routeTip.hidden = false;
    routeTip.style.left = `${Math.min(innerWidth - 285, ptr.x + 18)}px`;
    routeTip.style.top = `${Math.max(18, ptr.y - 16)}px`;
    routeTip.innerHTML =
      `<b>Deploy Space Defense Station</b><br>Click open space within ${STATION_MAX_RANGE}u of an owned world (${STATION_COST.alloy}A · ${STATION_COST.crystal}C · ${STATION_COST.flux}F · Intercepts enemy fleets)`;
  } else if (previewSrc >= 0 && hovered >= 0 && hovered !== previewSrc && view.surfacePlanetId < 0) {
    const src = sim.planets[previewSrc];
    const dst = sim.planets[hovered];
    const srcLive = view.planetLivePos[previewSrc];
    const dstLive = view.planetLivePos[hovered];
    const sx = srcLive ? srcLive.x : src.def.x;
    const sz = srcLive ? srcLive.z : src.def.z;
    const dx = dstLive ? dstLive.x : dst.def.x;
    const dz = dstLive ? dstLive.z : dst.def.z;
    const isScout = targetMode === 'scout';
    const hazard = checkBlackHoleHazard(sx, sz, dx, dz, sim.blackHoles);
    view.setPreviewRoute(previewSrc, hovered, hazard.hit ? 0xf43f5e : isScout ? 0x38bdf8 : FACTIONS[playerFaction].hex);
    const eta = calcTravelLedgers(sx, sz, dx, dz, src.warpGate > 0, isScout);
    const send = isScout ? Math.min(3, Math.max(1, src.ships - 1)) : Math.max(1, Math.min(src.ships - 1, Math.round((src.ships - 1) * dispatchRatio)));
    const def = effectiveDefense(dst.ships, dst.shield, dst.def.biome);
    const ownerAddr = myAddr();
    const blockingStations = sim.stations.filter(
      (st) => st.hp > 0 && st.owner !== ownerAddr && segmentIntersectsCircle(sx, sz, dx, dz, st.x, st.z, st.radius),
    );
    const readyBlocking = blockingStations.filter((st) => sim.ledger >= st.readyLedger);
    const unfinishedBlocking = blockingStations.filter((st) => sim.ledger < st.readyLedger);
    const estLoss = readyBlocking.reduce((sum, st) => sum + Math.min(send, st.power, st.hp), 0);
    const stationWarns: string[] = [];
    if (!isScout && readyBlocking.length > 0) {
      stationWarns.push(`<span class="route-warn">⚠ Enemy Defense Station in path (~${estLoss} ships intercepted)!</span>`);
    }
    if (!isScout && unfinishedBlocking.length > 0) {
      stationWarns.push(`<span class="route-warn">⚙ Unfinished Enemy Station in path — destroyable before online!</span>`);
    }
    const stationWarn = stationWarns.join('');
    const verdict = hazard.hit
      ? `⚠ ${hazard.hit.name}: ~${Math.round(hazard.lossFraction * 100)}% fleet loss!`
      : isScout
        ? 'Discovery Cache Mission'
        : dst.owner === myAddr()
          ? 'Reinforce Ally'
          : send > def * 1.15
            ? 'Victory Likely'
            : send > def * 0.85
              ? 'Close Battle'
              : 'Heavy Defense';
    routeTip.hidden = false;
    routeTip.style.left = `${Math.min(innerWidth - 265, ptr.x + 18)}px`;
    routeTip.style.top = `${Math.max(18, ptr.y - 16)}px`;
    routeTip.innerHTML = `<b>${isScout ? 'Explore' : 'Launch'} ${send} ships</b> → ${dst.def.name} (${playerTag(dst.owner, dst.faction)})<br>ETA: <b>${eta} Ledgers</b> (${Math.round(eta * sim.ledgerSeconds * 1000)}ms) · ${verdict}${stationWarn}`;
  } else {
    view.setPreviewRoute(-1, -1, 0);
    routeTip.hidden = true;
  }

  updateDock();
}

// ---- Pointer & Keyboard Input ----
canvas.addEventListener('pointerdown', (e) => {
  snd.start();
  if ((mode !== 'play' && mode !== 'spectate') || paused || signing) return;
  ptr.down = true;
  ptr.button = e.button;
  ptr.sx = ptr.x = e.clientX;
  ptr.sy = ptr.y = e.clientY;
  ptr.moved = false;
  ptr.dragOriginPlanet = -1;

  const hit = view.pickPlanet(e.clientX, e.clientY);
  if (mode === 'play' && e.button === 0 && hit >= 0 && sim.planets[hit]?.owner === myAddr() && targetMode === 'none') {
    ptr.dragOriginPlanet = hit;
  }
});

addEventListener('pointermove', (e) => {
  const dx = e.clientX - ptr.x;
  const dy = e.clientY - ptr.y;
  ptr.x = e.clientX;
  ptr.y = e.clientY;
  if ((mode !== 'play' && mode !== 'spectate') || paused || signing) return;
  hovered = view.pickPlanet(e.clientX, e.clientY);
  canvas.style.cursor = hovered >= 0 ? 'pointer' : ptr.down ? 'grabbing' : 'grab';
  if (!ptr.down) return;
  if (Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) > 6) ptr.moved = true;
  if (ptr.button === 2) view.orbitCamera(dx, dy);
  else if (ptr.button === 0 && ptr.dragOriginPlanet < 0) view.panCamera(dx, dy);
});

addEventListener('pointerup', (e) => {
  if (!ptr.down) return;
  const wasMoved = ptr.moved;
  const dragOrigin = ptr.dragOriginPlanet;
  const btn = ptr.button;
  ptr.down = false;
  ptr.dragOriginPlanet = -1;
  if ((mode !== 'play' && mode !== 'spectate') || paused || signing) return;

  const hit = view.pickPlanet(e.clientX, e.clientY);
  if (mode === 'play' && btn === 0 && dragOrigin >= 0 && hit >= 0 && hit !== dragOrigin) {
    void issueDispatch([dragOrigin], hit, 0);
    return;
  }
  if (mode === 'play' && btn === 2 && !wasMoved && hit >= 0 && selected.size > 0) {
    void issueDispatch([...selected], hit, 0);
    return;
  }
  if (btn === 0 && !wasMoved) {
    if (mode === 'play' && targetMode === 'station') {
      const pt = view.pickSpacePoint(e.clientX, e.clientY);
      targetMode = 'none';
      updateDock();
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.z)) {
        void issueDeployStation(pt.x, pt.z);
      }
      return;
    }
    if (mode === 'play' && targetMode === 'nomad-invade' && hit >= 0) {
      targetMode = 'none';
      void issueMothershipInvade(hit);
      updateNomadBar();
      updateDock();
      return;
    }
    if (mode === 'play' && targetMode !== 'none' && hit >= 0 && selected.size > 0) {
      const m: FleetMission = targetMode === 'scout' ? 1 : 0;
      const isStealth = targetMode === 'stealth';
      targetMode = 'none';
      void issueDispatch([...selected], hit, m, isStealth);
      updateDock();
      return;
    }
    targetMode = 'none';
    const pickedFleetId = view.pickFleet(e.clientX, e.clientY);
    if (pickedFleetId >= 0) {
      const pickedFleet = sim.fleets.find((fl) => fl.id === pickedFleetId);
      if (
        mode === 'play' &&
        pickedFleet &&
        pickedFleet.isStealth &&
        !pickedFleet.revealed &&
        pickedFleet.owner === myAddr() &&
        pickedFleet.arriveLedger <= sim.ledger
      ) {
        void issueRevealStealth(pickedFleet.id);
      } else {
        enterShipBridge(pickedFleetId);
      }
      return;
    }
    if (hit >= 0) {
      selected.clear();
      selected.add(hit);
      snd.fx('select');
      updateDock();
    } else if (view.surfacePlanetId < 0) {
      selected.clear();
      updateDock();
    }
  }
});

canvas.addEventListener('dblclick', (e) => {
  if ((mode !== 'play' && mode !== 'spectate') || paused || signing) return;
  const hit = view.pickPlanet(e.clientX, e.clientY);
  if (hit >= 0) {
    selected.clear();
    selected.add(hit);
    view.enterSurfaceView(sim, hit);
    updateDock();
  }
});

canvas.addEventListener(
  'wheel',
  (e) => {
    if ((mode !== 'play' && mode !== 'spectate') || paused || signing) return;
    e.preventDefault();
    view.zoomCamera(e.deltaY, sim, [...selected][0] ?? -1);
  },
  { passive: false },
);

addEventListener('contextmenu', (e) => { if (mode === 'play' || mode === 'spectate') e.preventDefault(); });

addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || signing) return;
  if (e.code === 'Escape') {
    if (view.shipCamFleetId >= 0 || hud.classList.contains('ship-cam')) { exitShipBridge(); }
    else if (view.surfacePlanetId >= 0 || hud.classList.contains('surface-cam')) { view.exitSurfaceView(); }
    else if (targetMode !== 'none') { targetMode = 'none'; updateDock(); }
    else if (mode === 'spectate') {
      if (menu.classList.contains('on')) { paused = false; closeMenu(); }
      else returnToTitle();
    }
    else if (mode === 'play') {
      if (paused) { paused = false; closeMenu(); }
      else showPauseMenu();
    }
    return;
  }
  if ((mode !== 'play' && mode !== 'spectate') || paused) return;
  if (e.code === 'Tab' && mode === 'play') {
    e.preventDefault();
    cycleControlledPlanet(e.shiftKey ? -1 : 1);
    return;
  }
  keys.add(e.code);
  if (e.code === 'Space') {
    e.preventDefault();
    if (mode === 'play') focusHomeOrSelectedOwned();
    else view.focusPlanet(sim, [...selected][0] ?? myHomePlanetId(), 190);
  }
  else if (e.code === 'KeyM') {
    snd.muted = !snd.muted;
    snd.applyLevels();
    toast(snd.muted ? 'Audio Muted (M)' : 'Audio Unmuted (M)', 1.4);
  }
  else if (e.code === 'KeyL') { toggleLabels(); }
  else if (e.code === 'KeyH') { toggleHudUi(); }
  else if (e.code === 'KeyF') {
    if (view.surfacePlanetId < 0 && view.shipCamFleetId < 0) toggleFollowSelectedPlanet();
  }
  else if (mode === 'play' && e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5));
    const pid = [...selected][0];
    if (n >= 1 && n <= 6 && pid !== undefined) void issueUpgrade(pid, (n - 1) as UpgradeKind);
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
addEventListener('resize', () => view.resize());

// Button bindings
$('#ratio-bar').querySelectorAll<HTMLButtonElement>('button[data-r]').forEach((b) => {
  b.onclick = () => {
    snd.fx('ui');
    dispatchRatio = Number(b.dataset.r);
    $('#ratio-bar').querySelectorAll('button[data-r]').forEach((x) => x.classList.toggle('on', x === b));
  };
});
$('#btn-target').onclick = () => { targetMode = targetMode === 'attack' ? 'none' : 'attack'; updateDock(); };
$('#btn-scout').onclick = () => { targetMode = targetMode === 'scout' ? 'none' : 'scout'; updateDock(); };
$('#btn-stealth').onclick = () => { targetMode = targetMode === 'stealth' ? 'none' : 'stealth'; updateDock(); };
$('#btn-station').onclick = () => { targetMode = targetMode === 'station' ? 'none' : 'station'; updateDock(); };
$('#btn-harvest').onclick = () => { const pid = [...selected][0]; if (pid !== undefined) void issueHarvest(pid); };
$('#btn-astral-boost').onclick = () => { const pid = [...selected][0]; if (pid !== undefined) void issueAstralBoost(pid); };
$('#btn-surface').onclick = () => {
  const pid = [...selected][0];
  if (pid === undefined) return;
  if (view.surfacePlanetId === pid) view.exitSurfaceView();
  else view.enterSurfaceView(sim, pid);
  updateDock();
};
$('#btn-follow').onclick = () => toggleFollowSelectedPlanet();
$('#btn-exit-surface').onclick = () => { view.exitSurfaceView(); };
$('#btn-exit-ship-cam').onclick = () => exitShipBridge();
$('#btn-recall-fleet').onclick = () => {
  const fid = view.shipCamFleetId;
  if (fid >= 0) void issueCancelFleet(fid);
};
const astralPill = document.querySelector<HTMLElement>('.res-pill.astral');
if (astralPill) astralPill.onclick = () => void issueClaimAstral();

function bindPanelCollapse(btnSelector: string, panelSelector: string): void {
  const btn = document.querySelector<HTMLButtonElement>(btnSelector);
  const panel = document.querySelector<HTMLElement>(panelSelector);
  if (!btn || !panel) return;
  btn.onclick = () => {
    const collapsed = panel.classList.toggle('collapsed');
    btn.textContent = collapsed ? '▸' : '▾';
    btn.setAttribute('aria-expanded', String(!collapsed));
    snd.fx('ui');
  };
}
bindPanelCollapse('#btn-toggle-worlds', '#my-worlds');
bindPanelCollapse('#btn-toggle-admiral', '#admiral-box');
bindPanelCollapse('#btn-toggle-feed', '#feed');
bindPanelCollapse('#btn-toggle-dock', '#dock');

$('#btn-reveal').onclick = () => void issueRevealStealth();
$('#btn-admiral').onclick = () => {
  paused = true;
  showAdmiralModal(() => {
    paused = false;
    closeMenu();
  });
};
$('#btn-labels').onclick = () => toggleLabels();
$('#btn-hide-ui').onclick = () => toggleHudUi();
$('#btn-prev-world').onclick = () => cycleControlledPlanet(-1);
$('#btn-next-world').onclick = () => cycleControlledPlanet(1);
$('#btn-help').onclick = () => { paused = true; showHowToPlayModal(() => { paused = false; closeMenu(); }); };
$('#btn-spec-join').onclick = () => returnToTitle();
$('#btn-spec-labels').onclick = () => toggleLabels();
$('#btn-spec-hide-ui').onclick = () => toggleHudUi();
$('#btn-spec-help').onclick = () => { paused = true; showHowToPlayModal(() => { paused = false; closeMenu(); }); };
$('#btn-spec-menu').onclick = () => returnToTitle();
$('#btn-show-ui').onclick = () => toggleHudUi();
$('#ledger-pill').onclick = () => { paused = true; showWalletModal(() => { paused = false; closeMenu(); }); };
$('#btn-pause').onclick = () => showPauseMenu();

// Main loop
let lastNow = performance.now();
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;

  // In persistent galaxy or spectator mode, the universe NEVER stops!
  if ((mode === 'play' || mode === 'spectate') && (gameKind === 'persistent' || (!paused && !signing))) {
    if (!paused && !signing) {
      if (view.surfacePlanetId >= 0) {
        let wf = 0;
        let wr = 0;
        if (keys.has('KeyW') || keys.has('ArrowUp')) wf += 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) wf -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) wr += 1;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) wr -= 1;
        view.walkOnSurface(wf, wr, dt);
      } else {
        const panSpd = 460 * dt;
        if (keys.has('KeyW') || keys.has('ArrowUp')) view.panCamera(0, panSpd);
        if (keys.has('KeyS') || keys.has('ArrowDown')) view.panCamera(0, -panSpd);
        if (keys.has('KeyA') || keys.has('ArrowLeft')) view.panCamera(panSpd, 0);
        if (keys.has('KeyD') || keys.has('ArrowRight')) view.panCamera(-panSpd, 0);
        if (keys.has('KeyQ')) view.orbitCamera(-210 * dt, 0);
        if (keys.has('KeyE')) view.orbitCamera(210 * dt, 0);
      }
    }

    const autoLedger = !stellar.status.rpcConnected;
    if (sim.stepWallClock(dt, autoLedger, mode === 'play' && gameKind === 'practice', shouldAutoRevealStealth())) {
      if (mode === 'play') {
        runAdmiralKeeperTick();
        drainSimEvents();
      } else if (mode === 'spectate') {
        drainSimEvents();
      } else {
        sim.events.length = 0;
      }
    }
  }

  // Ensure #global-tip never lingers if its target became hidden, detached, or disabled
  checkGlobalTipTarget();

  // Wall-clock banner/toast expiry at frame top so notifications can never stick
  if (toastUntilMs > 0 && now >= toastUntilMs) {
    toastUntilMs = 0;
    $('#toast').classList.remove('on');
  }
  if (bannerUntilMs > 0 && now >= bannerUntilMs) {
    bannerUntilMs = 0;
    $('#banner').classList.remove('on');
  }

  view.update(sim, dt, mode === 'spectate' ? 'play' : mode, selected, hovered);
  if (mode === 'play' || mode === 'spectate') updateHudFrame();
}

// Gentle background Cloud 24/7 AI Admiral Keeper ping (every 45s in Persistent or Spectator mode)
let cloudPingBusy = false;
async function triggerCloudKeeperPing(): Promise<void> {
  if (cloudPingBusy || stellar.practiceLocalOnly || !stellar.cloudKeeperAddress) return;
  if (mode !== 'spectate' && !(mode === 'play' && gameKind === 'persistent')) return;
  cloudPingBusy = true;
  try {
    const res = await stellar.pingCloudKeeper();
    if (res?.ok && Array.isArray(res.executed) && res.executed.length > 0) {
      for (const item of res.executed) {
        if (mode === 'play' && item.owner === myAddr()) {
          pushFeed(`Cloud AI: ${item.action}`, item.url);
          recordAdmiralActivity(
            `On-Chain Soroban Neural Admiral (8→8→4 Integer MLP) — Cloud 24/7 Keeper cranks it even when your tab is closed! (${item.action})`,
            true,
          );
        } else {
          pushFeed(`Cloud AI [${shortAddr(item.owner)}]: ${item.action}`, item.url);
        }
      }
      if (stellar.status.contractId) {
        void stellar.fetchContractGalaxy();
        if (mode === 'play') void syncOnChainDoctrine();
      }
    }
  } finally {
    cloudPingBusy = false;
  }
}

if (stellar.cloudKeeperAddress) {
  setInterval(() => {
    void triggerCloudKeeperPing();
  }, 45_000);
}

setInterval(() => {
  if (mode === 'spectate') void loadSpectatorEvents();
}, 15_000);

(window as any).qa = {
  get sim() {
    return sim;
  },
  get view() {
    return view;
  },
  get stellar() {
    return stellar;
  },
  get selected() {
    return selected;
  },
  enterShipBridge,
  exitShipBridge,
  issueRevealStealth,
};

document.body.classList.toggle('calm', view.calm);
buildActionButtons();
stellar.startPolling(2500);
showTitleMenu();
requestAnimationFrame(frame);
