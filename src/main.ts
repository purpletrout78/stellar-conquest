import '@fontsource-variable/rubik';
import '@fontsource-variable/unbounded';
import './style.css';
import {
  ACTIONS,
  BIOMES,
  DIFFICULTIES,
  FACTIONS,
  RELIC_HOLD_LEDGERS,
  upgradeCost,
  type FactionId,
  type UpgradeKind,
} from './defs';
import { calcTravelLedgers, effectiveDefense } from './galaxy';
import { SpaceSound } from './audio';
import { SectorNet } from './net';
import { Sim, type SimEvent } from './sim';
import {
  StellarBridge,
  explorerAccountUrl,
  explorerContractUrl,
  shortAddr,
  type TxRecord,
} from './stellar';
import { GalaxyView } from './view';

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

const snd = new SpaceSound();
const stellar = new StellarBridge();
const net = new SectorNet();

let sim = new Sim(2026, 1_845_000, 1);
const view = new GalaxyView(canvas, sim);

let mode: 'title' | 'play' = 'title';
let paused = false;
let playerFaction: FactionId = 1;
let difficulty = 1;
let dispatchRatio = 0.5;
let targetMode = false;
let selected = new Set<number>();
let hovered = -1;

// Pointer drag state: pan on empty space, drag-to-dispatch when starting on an owned planet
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

interface FeedItem {
  text: string;
  url?: string;
  linkText?: string;
}
const feedItems: FeedItem[] = [];
function pushFeed(text: string, url?: string, linkText?: string): void {
  feedItems.unshift({ text, url, linkText });
  if (feedItems.length > 7) feedItems.length = 7;
  renderFeed();
}

function renderFeed(): void {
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

let toastTimer = 0;
function toast(msg: string, sec = 2.8): void {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  toastTimer = sec;
}

let bannerTimer = 0;
function banner(title: string, sub = '', sec = 3.8): void {
  const b = $('#banner');
  b.children[0].textContent = title;
  b.children[1].textContent = sub;
  b.classList.add('on');
  bannerTimer = sec;
}

function myAddr(): string {
  return stellar.activePlayerAddress;
}

function myHomePlanetId(): number {
  const mine = sim.planets.find((p) => p.owner === myAddr());
  return mine ? mine.id : 10;
}

// ---- Stellar Testnet Bridge Wiring ----
stellar.onLedger = (seq, avgSec) => {
  sim.ledgerSeconds = avgSec;
  if (mode === 'play' && !paused && net.role !== 'client') {
    if (Math.abs(seq - sim.ledger) > 20) {
      sim.rebaseLedger(seq);
    } else if (seq > sim.ledger) {
      sim.advanceToLedger(seq, true);
      drainSimEvents();
      broadcastState();
    }
  } else if (mode === 'title') {
    sim.rebaseLedger(seq);
  }
  updateLedgerHud();
  if (mode === 'title' && menu.classList.contains('on') && !menu.classList.contains('mid')) {
    refreshTitleStatus();
  }
};

stellar.onStatus = () => {
  updateLedgerHud();
  if (mode === 'title' && menu.classList.contains('on') && !menu.classList.contains('mid')) {
    refreshTitleStatus();
  }
};

stellar.onTxUpdate = (tx: TxRecord) => {
  if (tx.status === 'confirmed' && tx.url) {
    pushFeed(`${tx.action}`, tx.url, `L#${tx.ledger} ↗`);
  } else if (tx.status === 'failed' && tx.error) {
    pushFeed(`TX note: ${tx.error.slice(0, 34)}`);
  }
};

stellar.onChainSnapshot = (snap) => {
  if (mode === 'play' && stellar.status.mode === 'contract') {
    sim.applyOnChainSnapshot(snap.ledger, snap.planets, snap.fleets);
    updateDock();
  }
};

// ---- Multiplayer PeerJS Wiring ----
net.onJoin = (id, name, addr) => {
  const used = new Set([...sim.commanders.values()].filter((c) => !c.isBot).map((c) => c.faction));
  let fac: FactionId = 2;
  for (let f = 1 as FactionId; f <= 4; f = (f + 1) as FactionId) {
    if (!used.has(f)) {
      fac = f;
      break;
    }
  }
  // Replace a bot slot if needed
  const botOfFaction = [...sim.commanders.values()].find((c) => c.isBot && c.faction === fac);
  if (botOfFaction) {
    for (const p of sim.planets) {
      if (p.owner === botOfFaction.address) p.owner = addr;
    }
    sim.commanders.delete(botOfFaction.address);
    sim.commanders.set(addr, { ...botOfFaction, address: addr, name, isBot: false });
  } else {
    sim.joinCommander(addr, name, fac, false);
  }
  toast(`${name} joined as ${FACTIONS[fac].name}`);
  pushFeed(`${name} joined sector (${FACTIONS[fac].short})`);
  broadcastState(id);
};

net.onLeave = (id) => {
  toast('A rival commander disconnected; AI assumes command.');
  void id;
};

net.onMsg = (_id, msg) => {
  if (net.role === 'client') {
    if (msg.t === 'snap') {
      sim.applyWireSnapshot(msg.s);
      updateDock();
    }
    return;
  }
  // Host receives orders from guest clients
  if (msg.t === 'dispatch') {
    const res = sim.dispatchFleet(msg.owner, msg.from, msg.to, msg.ships);
    if (res.fleet) {
      drainSimEvents();
      broadcastState();
    }
  } else if (msg.t === 'upgrade') {
    const err = sim.upgradePlanet(msg.owner, msg.planetId, msg.kind);
    if (!err) {
      drainSimEvents();
      broadcastState();
    }
  }
};

net.onLost = () => {
  toast('Host disconnected — continuing in solo sector.');
};

function broadcastState(targetId?: string): void {
  if (net.role === 'host' && net.count > 0) {
    net.send({ t: 'snap', s: sim.snapshot() }, targetId);
  }
}

// ---- Core Match Lifecycle ----
function startNewMatch(): void {
  snd.start();
  snd.playing = true;
  paused = false;
  mode = 'play';
  targetMode = false;
  selected.clear();
  feedItems.length = 0;

  const startL = stellar.status.latestLedger || 1_845_000;
  sim = new Sim(2026, startL, difficulty);
  const homeSlotOrder = [10, 12, 14, 16];
  const preferredHome = homeSlotOrder[playerFaction - 1] ?? 10;

  const addr = myAddr();
  const cmdName =
    stellar.status.walletKind !== 'none'
      ? `${FACTIONS[playerFaction].short} (${shortAddr(addr)})`
      : FACTIONS[playerFaction].name;

  sim.joinCommander(addr, cmdName, playerFaction, false, preferredHome);
  sim.populateBots(4);
  sim.events.length = 0;

  if (stellar.status.contractId && stellar.status.rpcConnected) {
    stellar.submitJoinGalaxy(playerFaction, preferredHome);
  }

  selected.add(preferredHome);
  view.focusPlanet(sim, preferredHome, 175);
  hud.hidden = false;
  closeMenu();
  updateLedgerHud();
  updateDock();
  pushFeed(`Deployed at ${sim.planets[preferredHome].def.name} (L#${sim.ledger})`);
  banner('Full Orbit Initiated', 'Occupy 12 worlds or hold all 3 central Pulsar Relics for 12 ledgers.', 4.5);
  snd.fx('capture');
}

function returnToTitle(): void {
  net.close();
  mode = 'title';
  paused = false;
  snd.playing = false;
  hud.hidden = true;
  selected.clear();
  showTitleMenu();
}

// ---- Orders (Point-and-Click & Keyboard) ----
function issueDispatch(fromIds: number[], toId: number): void {
  const owner = myAddr();
  const validSources = fromIds.filter((id) => id !== toId && sim.planets[id]?.owner === owner);
  if (!validSources.length) return;

  if (net.role === 'client') {
    for (const fromId of validSources) {
      const p = sim.planets[fromId];
      const count = Math.max(1, Math.min(p.ships - 1, Math.round((p.ships - 1) * dispatchRatio)));
      if (count > 0) net.send({ t: 'dispatch', owner, from: fromId, to: toId, ships: count });
    }
    snd.fx('launch');
    return;
  }

  const launched = sim.dispatchRatio(owner, validSources, toId, dispatchRatio);
  if (!launched.length) {
    snd.fx('no');
    toast('Need at least 2 ships in garrison to launch a fleet');
    return;
  }
  drainSimEvents();
  broadcastState();

  const f = launched[0];
  const eta = f.arriveLedger - f.startLedger;
  toast(
    `Launched ${launched.reduce((s, q) => s + q.ships, 0)} ships → ${sim.planets[toId].def.name} (ETA ${eta}L · L#${f.arriveLedger})`,
    2.4,
  );
  for (const fl of launched) {
    stellar.submitDispatch(fl.fromPlanet, fl.toPlanet, fl.ships, fl.arriveLedger);
  }
}

function issueUpgrade(planetId: number, kind: UpgradeKind): void {
  const owner = myAddr();
  if (net.role === 'client') {
    net.send({ t: 'upgrade', owner, planetId, kind });
    snd.fx('upgrade');
    return;
  }
  const err = sim.upgradePlanet(owner, planetId, kind);
  if (err) {
    snd.fx('no');
    toast(err, 2);
    return;
  }
  drainSimEvents();
  broadcastState();
  const act = ACTIONS[kind];
  toast(`${act.name} online at ${sim.planets[planetId].def.name}`);
  stellar.submitUpgrade(planetId, kind, act.name);
  updateDock();
}

function drainSimEvents(): void {
  const evs = sim.events.splice(0, sim.events.length);
  for (const ev of evs) {
    handleEvent(ev);
  }
}

function handleEvent(ev: SimEvent): void {
  view.handleSimEvent(sim, ev);
  switch (ev.type) {
    case 'ledger':
      snd.fx('ledger');
      break;
    case 'dispatch':
      if (ev.fleet.faction === playerFaction) snd.fx('launch');
      break;
    case 'upgrade':
      if (ev.faction === playerFaction) snd.fx('upgrade');
      break;
    case 'reinforce':
      if (ev.faction === playerFaction) snd.fx('reinforce');
      break;
    case 'battle': {
      const pname = sim.planets[ev.planetId].def.name;
      const atkName = FACTIONS[ev.attackerFaction].short;
      if (ev.captured) {
        pushFeed(`${atkName} captured ${pname} (${ev.survivors} left)`);
        if (ev.attackerFaction === playerFaction) {
          snd.fx('capture');
          banner(`${pname} Captured`, `+12 Astral Flux · Settled on Ledger #${ev.ledger}`, 3.0);
        } else if (ev.defenderFaction === playerFaction) {
          snd.fx('battle');
          banner(`${pname} Lost!`, `${FACTIONS[ev.attackerFaction].name} overran our garrison`, 3.2);
        } else {
          snd.fx('battle');
        }
      } else {
        pushFeed(`${pname} repelled ${atkName} assault`);
        if (ev.defenderFaction === playerFaction) snd.fx('repel');
        else if (ev.attackerFaction === playerFaction) snd.fx('battle');
      }
      break;
    }
    case 'win': {
      const won = ev.faction === playerFaction;
      snd.fx(won ? 'win' : 'lose');
      showVictoryMenu(ev.faction, ev.reason);
      break;
    }
  }
}

// ---- Menus & Stellar Wallet Modal ----
function openMenu(mid: boolean, card: HTMLElement): void {
  menu.className = mid ? 'on mid' : 'on';
  menu.replaceChildren(card);
}

function closeMenu(): void {
  menu.className = '';
  menu.replaceChildren();
}

function buildStatusSummary(): string {
  const st = stellar.status;
  const netLabel =
    st.mode === 'contract'
      ? `Soroban Contract Live (${shortAddr(st.contractId)})`
      : st.mode === 'testnet-live'
        ? `Stellar Testnet Live · Ledger #${st.latestLedger.toLocaleString()}`
        : 'Local Ledger Simulator (4.0s/block)';
  const walLabel =
    st.walletKind === 'varial'
      ? `Varial Wallet ${shortAddr(st.ownerAddress)} (${st.xlmBalance} XLM)`
      : st.walletKind === 'session'
        ? `Testnet Session Key ${shortAddr(st.ownerAddress)} (${st.xlmBalance} XLM)`
        : 'Guest Commander (click Stellar Wallet to fund on Testnet)';
  return `<b>${netLabel}</b><br>${walLabel}`;
}

function refreshTitleStatus(): void {
  const box = menu.querySelector('.status-box');
  if (box) box.innerHTML = buildStatusSummary();
}

function showTitleMenu(): void {
  const card = el('div', 'card');
  const h1 = el('h1', '', 'Stellar Conquest');
  h1.append(el('em', '', 'Full Orbit · Ledger-Clocked 3D RTS'));

  const lead = el(
    'p',
    '',
    'Occupy sculpted worlds across a living 3D galaxy, harvest Alloy, Crystals & Astral Flux every Stellar ledger, and watch fleets cross space in real time.',
  );

  const statusBox = el('div', 'status-box');
  statusBox.innerHTML = buildStatusSummary();

  const facLabel = el('span', 'field-label', 'Choose Empire Faction');
  const facSeg = el('div', 'seg');
  FACTIONS.slice(1).forEach((f) => {
    const b = el('button', f.id === playerFaction ? 'on' : '', f.short);
    b.onclick = () => {
      snd.start();
      snd.fx('ui');
      playerFaction = f.id;
      [...facSeg.children].forEach((c, idx) => c.classList.toggle('on', idx + 1 === playerFaction));
    };
    facSeg.append(b);
  });

  const diffLabel = el('span', 'field-label', 'AI Rival Intensity');
  const diffSeg = el('div', 'seg');
  DIFFICULTIES.forEach((d) => {
    const b = el('button', d.id === difficulty ? 'on' : '', d.name);
    b.onclick = () => {
      snd.start();
      snd.fx('ui');
      difficulty = d.id;
      [...diffSeg.children].forEach((c, idx) => c.classList.toggle('on', idx === difficulty));
    };
    diffSeg.append(b);
  });

  const playBtn = el('button', 'btn go', 'Launch Conquest');
  playBtn.onclick = () => startNewMatch();

  const walletBtn = el('button', 'btn', 'Stellar Wallet & Contract');
  walletBtn.onclick = () => {
    snd.start();
    snd.fx('ui');
    showWalletModal(() => showTitleMenu());
  };

  const mpBtn = el('button', 'btn', 'Multiplayer PvP');
  mpBtn.onclick = () => {
    snd.start();
    snd.fx('ui');
    showMultiplayerModal(() => showTitleMenu());
  };

  const btns = el('div', 'btns');
  btns.append(playBtn, walletBtn, mpBtn);

  card.append(h1, lead, statusBox, facLabel, facSeg, diffLabel, diffSeg, btns);
  openMenu(false, card);
}

function showPauseMenu(): void {
  paused = true;
  const card = el('div', 'card');
  card.append(
    el('h2', '', 'Command Paused'),
    el(
      'p',
      '',
      stellar.status.rpcConnected
        ? 'Connected to Stellar Testnet. Resume to stay synchronized with incoming blocks.'
        : 'Local ledger simulation is paused.',
    ),
  );
  const btns = el('div', 'btns');
  const resume = el('button', 'btn go', 'Resume Command');
  resume.onclick = () => {
    paused = false;
    closeMenu();
  };
  const wallet = el('button', 'btn', 'Stellar Wallet & TX Log');
  wallet.onclick = () => showWalletModal(() => showPauseMenu());
  const restart = el('button', 'btn', 'Restart Sector');
  restart.onclick = () => startNewMatch();
  const quit = el('button', 'btn', 'Title Screen');
  quit.onclick = () => returnToTitle();
  btns.append(resume, wallet, restart, quit);
  card.append(btns);
  openMenu(true, card);
}

function showWalletModal(back: () => void): void {
  const st = stellar.status;
  const card = el('div', 'card');
  card.append(el('h2', '', 'Stellar Testnet & Soroban'));

  const box = el('div', 'status-box');
  box.innerHTML =
    `<b>Network:</b> ${st.rpcConnected ? `Stellar Testnet Live (Ledger #${st.latestLedger.toLocaleString()}, ~${st.avgLedgerSec.toFixed(1)}s/block)` : 'Offline / Local Emulator'}<br>` +
    `<b>Commander:</b> ${st.ownerAddress ? `<a href="${explorerAccountUrl(st.ownerAddress)}" target="_blank" rel="noopener">${shortAddr(st.ownerAddress)}</a> (${st.xlmBalance} XLM)` : 'Not connected'}<br>` +
    `<b>Contract:</b> ${st.contractId ? `<a href="${explorerContractUrl(st.contractId)}" target="_blank" rel="noopener">${shortAddr(st.contractId)}</a>` : 'Not set (Testnet Action Proofs active when funded)'}`;

  const walletBtns = el('div', 'btns');
  const varialBtn = el('button', 'btn', 'Connect Varial Wallet');
  varialBtn.onclick = async () => {
    varialBtn.textContent = 'Connecting…';
    const res = await stellar.connectVarial();
    if (res.error) toast(res.error, 4);
    else toast(`Connected Varial: ${shortAddr(res.address!)}`);
    showWalletModal(back);
  };

  const sessionBtn = el('button', 'btn go', 'Instant Testnet Session Key (Friendbot)');
  sessionBtn.onclick = async () => {
    sessionBtn.textContent = 'Funding via Friendbot…';
    const res = await stellar.ensureTestnetSession(true);
    if (res.error) toast(`Session key ready (offline): ${shortAddr(res.address)}`, 3.5);
    else toast(`Funded Testnet Commander ${shortAddr(res.address)}!`, 3.5);
    showWalletModal(back);
  };
  walletBtns.append(sessionBtn, varialBtn);

  if (st.walletKind === 'varial' && st.contractId) {
    const delBtn = el('button', 'btn small', 'Delegate Popup-Free Session (2000L)');
    delBtn.onclick = async () => {
      delBtn.textContent = 'Signing delegation…';
      await stellar.delegateSessionOnChain(2000);
      showWalletModal(back);
    };
    walletBtns.append(delBtn);
  }

  // Contract ID input
  const cidLabel = el('span', 'field-label', 'Soroban Contract ID (optional — from scripts/deploy-testnet.sh)');
  const row = el('div', 'row');
  const input = el('input') as HTMLInputElement;
  input.placeholder = 'C... (56-char Stellar Soroban Contract ID)';
  input.value = st.contractId;
  const saveCid = el('button', 'btn small', 'Apply');
  saveCid.onclick = () => {
    const err = stellar.setContractId(input.value);
    if (err) toast(err, 3.5);
    else {
      toast(input.value.trim() ? 'Soroban Contract bound!' : 'Cleared Contract ID');
      showWalletModal(back);
    }
  };
  row.append(input, saveCid);

  // Recent Testnet Transactions
  const txHead = el('span', 'field-label', `Recent Stellar Testnet Transactions (${stellar.txLog.length})`);
  const txList = el('div', 'tx-list');
  if (!stellar.txLog.length) {
    txList.append(el('div', 'tx-item', 'No transactions yet — fund a Testnet Session Key and launch a fleet!'));
  } else {
    for (const tx of stellar.txLog.slice(0, 8)) {
      const item = el('div', 'tx-item');
      item.append(el('span', '', `${tx.action} · ${tx.status}`));
      if (tx.url) {
        const a = el('a', '', `${tx.hash.slice(0, 8)}… ↗`) as HTMLAnchorElement;
        a.href = tx.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        item.append(a);
      }
      txList.append(item);
    }
  }

  const backRow = el('div', 'btns');
  const backBtn = el('button', 'btn', 'Back');
  backBtn.onclick = back;
  backRow.append(backBtn);

  card.append(box, walletBtns, cidLabel, row, txHead, txList, backRow);
  openMenu(true, card);
}

function showMultiplayerModal(back: () => void): void {
  const card = el('div', 'card');
  card.append(
    el('h2', '', 'Multiplayer Sector (P2P + Stellar Ledger)'),
    el(
      'p',
      '',
      'Host a live galaxy sector for up to 4 human commanders. Both browsers share the same Stellar Testnet ledger clock and see fleets crossing space in real time.',
    ),
  );

  const hostBtn = el('button', 'btn go', 'Host New Sector');
  hostBtn.onclick = async () => {
    hostBtn.textContent = 'Opening sector…';
    try {
      const code = await net.host();
      startNewMatch();
      toast(`Hosting sector ${code} — share this code with friends!`, 6);
      pushFeed(`Hosting PvP sector code: ${code}`);
    } catch {
      toast('Could not open PeerJS signaling right now. Solo vs AI still works!', 4);
      showMultiplayerModal(back);
    }
  };

  const row = el('div', 'row');
  const codeIn = el('input') as HTMLInputElement;
  codeIn.placeholder = 'Enter 6-letter Sector Code';
  codeIn.maxLength = 6;
  const joinBtn = el('button', 'btn', 'Join Sector');
  joinBtn.onclick = async () => {
    const code = codeIn.value.trim().toUpperCase();
    if (code.length < 4) {
      codeIn.focus();
      return;
    }
    joinBtn.textContent = 'Joining…';
    try {
      await net.join(code, shortAddr(myAddr()), myAddr());
      startNewMatch();
      toast(`Joined sector ${code}!`, 3.5);
    } catch {
      toast('Sector not found or unreachable.', 3.5);
      showMultiplayerModal(back);
    }
  };
  row.append(codeIn, joinBtn);

  const backBtns = el('div', 'btns');
  const backBtn = el('button', 'btn', 'Back');
  backBtn.onclick = back;
  backBtns.append(hostBtn, backBtn);

  card.append(row, backBtns);
  openMenu(true, card);
}

function showVictoryMenu(winnerFaction: FactionId, reason: 'supremacy' | 'relics'): void {
  paused = true;
  const won = winnerFaction === playerFaction;
  const card = el('div', 'card');
  card.append(
    el('h2', '', won ? 'Full Orbit Achieved!' : `${FACTIONS[winnerFaction].name} Prevails`),
    el(
      'p',
      '',
      reason === 'relics'
        ? `${FACTIONS[winnerFaction].name} held all three central Pulsar Relics for ${RELIC_HOLD_LEDGERS} Stellar ledgers.`
        : `${FACTIONS[winnerFaction].name} conquered over 65% of the galaxy by Ledger #${sim.ledger.toLocaleString()}.`,
    ),
  );
  const btns = el('div', 'btns');
  const again = el('button', 'btn go', 'Play Another Sector');
  again.onclick = () => startNewMatch();
  const title = el('button', 'btn', 'Title Screen');
  title.onclick = () => returnToTitle();
  btns.append(again, title);
  card.append(btns);
  openMenu(true, card);
}

// ---- HUD & Planetary Dock Rendering ----
function updateLedgerHud(): void {
  const st = stellar.status;
  const pill = $('#ledger-pill');
  pill.className = st.mode === 'contract' ? 'contract' : st.mode === 'testnet-live' ? 'live' : '';
  $('#ledger-mode').textContent =
    st.mode === 'contract' ? 'SOROBAN' : st.mode === 'testnet-live' ? 'TESTNET' : 'LOCAL';
  $('#ledger-num').textContent = `L#${sim.ledger.toLocaleString()}`;
  $('#ledger-sec').textContent = `${sim.ledgerSeconds.toFixed(1)}s`;
}

function buildActionButtons(): void {
  const wrap = $('#actions');
  wrap.replaceChildren();
  for (const act of ACTIONS) {
    const btn = el('button', 'act-btn') as HTMLButtonElement;
    btn.dataset.kind = String(act.kind);
    btn.title = act.desc;
    btn.innerHTML = `<div class="act-top"><span>${act.name}</span><kbd>${act.key}</kbd></div><div class="act-cost"></div><div class="act-lvl"></div>`;
    btn.onclick = () => {
      const pid = [...selected][0];
      if (pid !== undefined) issueUpgrade(pid, act.kind);
    };
    wrap.append(btn);
  }
}

function updateDock(): void {
  const dock = $('#dock');
  const pid = [...selected][0];
  if (pid === undefined || mode !== 'play') {
    dock.hidden = true;
    return;
  }
  const p = sim.planets[pid];
  if (!p) {
    dock.hidden = true;
    return;
  }
  dock.hidden = false;

  const b = BIOMES[p.def.biome];
  const rates = sim.planetRates(p);
  const isMine = p.owner === myAddr();

  $('#p-name').textContent = p.def.name;
  const pBiome = $('#p-biome');
  pBiome.textContent = b.name;
  pBiome.style.color = b.palette.css;

  const pOwner = $('#p-owner');
  pOwner.textContent = p.faction === 0 ? 'Unclaimed Frontier' : FACTIONS[p.faction].name;
  pOwner.style.color = FACTIONS[p.faction].color;

  $('#p-ships').textContent = `${p.ships} / ${sim.planetCap(p)} ships`;
  $('#p-rates').textContent = `+${rates.alloy}A +${rates.crystal}C +${rates.flux}F /L`;
  const defPct = 100 + p.shield * 28 + b.defenseBonus;
  $('#p-def').textContent = `DEF ${defPct}%`;

  const controls = $('#dock-controls');
  controls.hidden = !isMine;
  if (!isMine) return;

  const targetBtn = $('#btn-target');
  targetBtn.classList.toggle('armed', targetMode);
  targetBtn.textContent = targetMode ? 'Click Target Planet…' : 'Send Fleet';

  const cmd = sim.commanders.get(myAddr());
  const btns = $('#actions').querySelectorAll<HTMLButtonElement>('.act-btn');
  btns.forEach((btn) => {
    const kind = Number(btn.dataset.kind) as UpgradeKind;
    const act = ACTIONS[kind];
    const lvl =
      kind === 0
        ? p.extractor
        : kind === 1
          ? p.shipyard
          : kind === 2
            ? p.shield
            : kind === 3
              ? p.warpGate
              : 0;
    const maxed = act.maxLvl > 0 && lvl >= act.maxLvl;
    const cost = upgradeCost(kind, lvl);
    const canAfford =
      Boolean(cmd) &&
      !maxed &&
      cmd!.alloy >= cost.alloy &&
      cmd!.crystal >= cost.crystal &&
      cmd!.flux >= cost.flux;

    btn.disabled = !canAfford;
    const costParts = [
      cost.alloy ? `${cost.alloy}A` : '',
      cost.crystal ? `${cost.crystal}C` : '',
      cost.flux ? `${cost.flux}F` : '',
    ].filter(Boolean);
    btn.querySelector('.act-cost')!.textContent = maxed ? 'MAXED' : costParts.join(' · ');
    btn.querySelector('.act-lvl')!.textContent =
      act.maxLvl > 0 ? `Tier ${lvl}/${act.maxLvl}` : kind === 4 ? '+12 Ships' : '+20 Ships';
  });
}

// Projected 3D planet & fleet labels
const planetTags: HTMLElement[] = [];
function ensurePlanetTags(): void {
  if (planetTags.length === sim.planets.length) return;
  const wrap = $('#labels');
  wrap.replaceChildren();
  planetTags.length = 0;
  for (const p of sim.planets) {
    const d = el('div', 'p-tag');
    d.innerHTML = `<div class="p-pill"><span class="p-cnt"></span><span class="p-pips"></span></div><span class="p-sub">${p.def.name}</span>`;
    wrap.append(d);
    planetTags.push(d);
  }
}

function updateHudFrame(): void {
  const cmd = sim.commanders.get(myAddr());
  const inc = sim.empireIncome(myAddr());
  if (cmd) {
    $('#r-alloy').textContent = String(Math.floor(cmd.alloy));
    $('#r-crystal').textContent = String(Math.floor(cmd.crystal));
    $('#r-flux').textContent = String(Math.floor(cmd.flux));
    $('#ri-alloy').textContent = `+${inc.alloy}/L`;
    $('#ri-crystal').textContent = `+${inc.crystal}/L`;
    $('#ri-flux').textContent = `+${inc.flux}/L`;
  }

  $('#ledger-fill').style.transform = `scaleX(${Math.max(0.02, sim.subLedger).toFixed(3)})`;
  $('#ledger-num').textContent = `L#${sim.ledger.toLocaleString()}`;

  // Galaxy Dominance Bar
  const dom = $('#dom-bar');
  const counts = [0, 0, 0, 0, 0];
  for (const p of sim.planets) counts[p.faction]++;
  if (dom.children.length !== 5) {
    dom.replaceChildren(
      ...FACTIONS.map((f) => {
        const s = el('span');
        s.style.background = f.color;
        return s;
      }),
    );
  }
  for (let i = 0; i < 5; i++) {
    (dom.children[i] as HTMLElement).style.width = `${((counts[i] / sim.planets.length) * 100).toFixed(1)}%`;
  }
  $('#dom-score').textContent = `Worlds: ${counts[playerFaction]} / ${sim.planets.length}`;

  const relicsOwned = sim.planets.filter((p) => p.def.orbitRing === 0 && p.faction === playerFaction).length;
  const rEl = $('#relic-status');
  if (sim.relicHolder !== 0) {
    const left = Math.max(0, RELIC_HOLD_LEDGERS - sim.relicHoldLedgers);
    rEl.textContent = `${FACTIONS[sim.relicHolder].short} Relics 3/3 · ${left}L left`;
    rEl.classList.add('hot');
  } else {
    rEl.textContent = `Pulsar Relics: ${relicsOwned} / 3`;
    rEl.classList.remove('hot');
  }

  // Planet projected tags
  ensurePlanetTags();
  for (let i = 0; i < sim.planets.length; i++) {
    const p = sim.planets[i];
    const tag = planetTags[i];
    const proj = view.project(p.def.x, p.def.y + p.def.radius * 1.45, p.def.z);
    if (!proj.visible || proj.x < -60 || proj.x > innerWidth + 60 || proj.y < -40 || proj.y > innerHeight + 40) {
      tag.style.display = 'none';
      continue;
    }
    tag.style.display = 'flex';
    tag.style.transform = `translate(${proj.x | 0}px, ${proj.y | 0}px) translate(-50%, -100%)`;
    tag.classList.toggle('sel', selected.has(p.id));
    const pill = tag.firstElementChild as HTMLElement;
    pill.style.setProperty('--c', FACTIONS[p.faction].color);
    pill.firstElementChild!.textContent = String(p.ships);
    const pips =
      (p.extractor ? `E${p.extractor}` : '') +
      (p.shipyard ? ` S${p.shipyard}` : '') +
      (p.shield ? ` D${p.shield}` : '') +
      (p.warpGate ? ' W' : '');
    pill.lastElementChild!.textContent = pips.trim();
    const sub = tag.lastElementChild as HTMLElement;
    sub.style.display = selected.has(p.id) || hovered === p.id || p.def.orbitRing === 0 ? 'block' : 'none';
  }

  // Fleet projected ETA tags
  const fWrap = $('#fleet-labels');
  while (fWrap.children.length < sim.fleets.length) {
    fWrap.append(el('div', 'f-tag'));
  }
  while (fWrap.children.length > sim.fleets.length) {
    fWrap.lastElementChild!.remove();
  }
  for (let i = 0; i < sim.fleets.length; i++) {
    const f = sim.fleets[i];
    const node = fWrap.children[i] as HTMLElement;
    const proj = view.fleetScreenPos(sim, f);
    if (!proj.visible) {
      node.style.display = 'none';
      continue;
    }
    const rem = Math.max(1, Math.ceil(f.arriveLedger - sim.smoothLedger));
    node.style.display = 'block';
    node.style.transform = `translate(${proj.x | 0}px, ${proj.y | 0}px) translate(-50%, -100%)`;
    node.style.setProperty('--c', FACTIONS[f.faction].color);
    node.textContent = `${f.ships} · ${rem}L`;
  }

  // Route preview arc & tactical ETA tooltip
  const previewSrc =
    ptr.dragOriginPlanet >= 0
      ? ptr.dragOriginPlanet
      : targetMode && selected.size > 0
        ? [...selected][0]
        : -1;
  const routeTip = $('#route-tip');
  if (previewSrc >= 0 && hovered >= 0 && hovered !== previewSrc) {
    const src = sim.planets[previewSrc];
    const dst = sim.planets[hovered];
    view.setPreviewRoute(sim, previewSrc, hovered, FACTIONS[playerFaction].hex);
    const eta = calcTravelLedgers(src.def.x, src.def.z, dst.def.x, dst.def.z, src.warpGate > 0);
    const send = Math.max(1, Math.min(src.ships - 1, Math.round((src.ships - 1) * dispatchRatio)));
    const def = effectiveDefense(dst.ships, dst.shield, dst.def.biome);
    const verdict =
      dst.owner === myAddr()
        ? 'Reinforce Ally'
        : send > def * 1.15
          ? 'Victory Likely'
          : send > def * 0.85
            ? 'Close Battle'
            : 'Heavy Resistance';
    routeTip.hidden = false;
    routeTip.style.left = `${Math.min(innerWidth - 230, ptr.x + 18)}px`;
    routeTip.style.top = `${Math.max(18, ptr.y - 16)}px`;
    routeTip.innerHTML = `<b>${send} ships</b> → ${dst.def.name}<br>ETA: <b>${eta} Ledgers</b> (~${Math.round(eta * sim.ledgerSeconds)}s) · ${verdict}`;
  } else {
    view.setPreviewRoute(sim, -1, -1, 0);
    routeTip.hidden = true;
  }

  updateDock();
}

// ---- Input Handling (Point-and-Click, Drag-to-Dispatch, Camera) ----
canvas.addEventListener('pointerdown', (e) => {
  snd.start();
  if (mode !== 'play' || paused) return;
  ptr.down = true;
  ptr.button = e.button;
  ptr.sx = ptr.x = e.clientX;
  ptr.sy = ptr.y = e.clientY;
  ptr.moved = false;
  ptr.dragOriginPlanet = -1;

  const hit = view.pickPlanet(e.clientX, e.clientY);
  if (e.button === 0 && hit >= 0 && sim.planets[hit]?.owner === myAddr() && !targetMode) {
    ptr.dragOriginPlanet = hit;
  }
});

addEventListener('pointermove', (e) => {
  const dx = e.clientX - ptr.x;
  const dy = e.clientY - ptr.y;
  ptr.x = e.clientX;
  ptr.y = e.clientY;

  if (mode !== 'play' || paused) return;
  hovered = view.pickPlanet(e.clientX, e.clientY);
  canvas.style.cursor = hovered >= 0 ? 'pointer' : ptr.down ? 'grabbing' : 'grab';

  if (!ptr.down) return;
  if (Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) > 6) ptr.moved = true;

  if (ptr.button === 2) {
    view.orbitCamera(dx, dy);
  } else if (ptr.button === 0 && ptr.dragOriginPlanet < 0) {
    view.panCamera(dx, dy);
  }
});

addEventListener('pointerup', (e) => {
  if (!ptr.down) return;
  const wasMoved = ptr.moved;
  const dragOrigin = ptr.dragOriginPlanet;
  const btn = ptr.button;
  ptr.down = false;
  ptr.dragOriginPlanet = -1;

  if (mode !== 'play' || paused) return;
  const hit = view.pickPlanet(e.clientX, e.clientY);

  // 1. Drag from owned planet -> target planet dispatches fleet!
  if (btn === 0 && dragOrigin >= 0 && hit >= 0 && hit !== dragOrigin) {
    const sources = selected.has(dragOrigin) ? [...selected] : [dragOrigin];
    issueDispatch(sources, hit);
    return;
  }

  // 2. Right-click on any planet dispatches from selected owned planets!
  if (btn === 2 && !wasMoved && hit >= 0 && selected.size > 0) {
    issueDispatch([...selected], hit);
    return;
  }

  // 3. Left-click select or armed target-mode dispatch
  if (btn === 0 && !wasMoved) {
    if (targetMode && hit >= 0 && selected.size > 0) {
      targetMode = false;
      issueDispatch([...selected], hit);
      updateDock();
      return;
    }
    targetMode = false;
    if (hit >= 0) {
      if (e.shiftKey && sim.planets[hit].owner === myAddr()) {
        if (selected.has(hit)) selected.delete(hit);
        else selected.add(hit);
      } else {
        selected.clear();
        selected.add(hit);
      }
      snd.fx('select');
      updateDock();
    } else if (!e.shiftKey) {
      selected.clear();
      updateDock();
    }
  }
});

canvas.addEventListener('dblclick', (e) => {
  if (mode !== 'play' || paused) return;
  const hit = view.pickPlanet(e.clientX, e.clientY);
  if (hit >= 0) view.focusPlanet(sim, hit, 130);
});

canvas.addEventListener(
  'wheel',
  (e) => {
    if (mode !== 'play' || paused) return;
    e.preventDefault();
    view.zoomCamera(e.deltaY);
  },
  { passive: false },
);

addEventListener('contextmenu', (e) => {
  if (mode === 'play') e.preventDefault();
});

addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === 'Escape') {
    if (targetMode) {
      targetMode = false;
      updateDock();
    } else if (mode === 'play') {
      if (paused) {
        paused = false;
        closeMenu();
      } else {
        showPauseMenu();
      }
    }
    return;
  }
  if (mode !== 'play' || paused) return;
  keys.add(e.code);

  if (e.code === 'Space' || e.code === 'Home') {
    e.preventDefault();
    view.focusPlanet(sim, [...selected][0] ?? myHomePlanetId(), 165);
  } else if (e.code === 'KeyM') {
    snd.muted = !snd.muted;
    snd.applyLevels();
    $('#btn-mute').textContent = snd.muted ? 'Muted' : 'Audio';
  } else if (e.code === 'KeyZ') setRatio(0.25);
  else if (e.code === 'KeyX') setRatio(0.5);
  else if (e.code === 'KeyC') setRatio(0.75);
  else if (e.code === 'KeyV') setRatio(1);
  else if (e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5));
    const pid = [...selected][0];
    if (n >= 1 && n <= 6 && pid !== undefined) {
      issueUpgrade(pid, (n - 1) as UpgradeKind);
    }
  }
});

addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
addEventListener('resize', () => view.resize());

// HUD button hooks
function setRatio(r: number): void {
  dispatchRatio = r;
  $('#ratio-bar')
    .querySelectorAll<HTMLButtonElement>('button[data-r]')
    .forEach((b) => b.classList.toggle('on', Number(b.dataset.r) === r));
}

$('#ratio-bar')
  .querySelectorAll<HTMLButtonElement>('button[data-r]')
  .forEach((b) => {
    b.onclick = () => {
      snd.fx('ui');
      setRatio(Number(b.dataset.r));
    };
  });

$('#btn-target').onclick = () => {
  snd.fx('ui');
  targetMode = !targetMode;
  updateDock();
};
$('#btn-home').onclick = () => view.focusPlanet(sim, myHomePlanetId(), 170);
$('#btn-wallet').onclick = () => {
  paused = true;
  showWalletModal(() => {
    paused = false;
    closeMenu();
  });
};
$('#ledger-pill').onclick = () => {
  paused = true;
  showWalletModal(() => {
    paused = false;
    closeMenu();
  });
};
$('#btn-mute').onclick = () => {
  snd.start();
  snd.muted = !snd.muted;
  snd.applyLevels();
  $('#btn-mute').textContent = snd.muted ? 'Muted' : 'Audio';
};
$('#btn-pause').onclick = () => showPauseMenu();

// ---- Main Animation Loop ----
let lastNow = performance.now();
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;

  if (mode === 'play' && !paused) {
    // Keyboard camera pan & orbit
    const panSpd = 380 * dt;
    if (keys.has('KeyW') || keys.has('ArrowUp')) view.panCamera(0, panSpd);
    if (keys.has('KeyS') || keys.has('ArrowDown')) view.panCamera(0, -panSpd);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) view.panCamera(panSpd, 0);
    if (keys.has('KeyD') || keys.has('ArrowRight')) view.panCamera(-panSpd, 0);
    if (keys.has('KeyQ')) view.orbitCamera(-210 * dt, 0);
    if (keys.has('KeyE')) view.orbitCamera(210 * dt, 0);

    // Advance smooth sub-ledger progress; auto-advance ledger if offline or local host
    const autoLedger = !stellar.status.rpcConnected && net.role !== 'client';
    if (sim.stepWallClock(dt, autoLedger)) {
      drainSimEvents();
      broadcastState();
    }
  }

  view.update(sim, dt, mode, selected, hovered);

  if (mode === 'play') {
    updateHudFrame();
  }

  if (toastTimer > 0 && (toastTimer -= dt) <= 0) $('#toast').classList.remove('on');
  if (bannerTimer > 0 && (bannerTimer -= dt) <= 0) $('#banner').classList.remove('on');
}

// Expose deterministic QA hooks for Playwright E2E verification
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
  startNewMatch,
  issueDispatch,
  issueUpgrade,
};

buildActionButtons();
stellar.startPolling(2500);
showTitleMenu();
requestAnimationFrame(frame);
