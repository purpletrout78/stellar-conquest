/**
 * Visual, icon-driven "How to Play" modal component for Stellar Conquest.
 * Self-contained inline SVG illustrations and compact visual cards.
 */

interface ControlSpec {
  keys: string[];
  label: string;
  icon: string;
}

interface ResourceSpec {
  id: 'alloy' | 'crystal' | 'flux' | 'astral';
  name: string;
  role: string;
  icon: string;
}

interface UpgradeSpec {
  key: string;
  name: string;
  effect: string;
  accent: string;
  icon: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(viewBox: string, inner: string, cls = 'help-svg'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = inner;
  return svg;
}

function div(cls: string, text?: string): HTMLDivElement {
  const node = document.createElement('div');
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const CONTROLS: ControlSpec[] = [
  {
    keys: ['W', 'A', 'S', 'D'],
    label: 'Pan Galaxy / Fly',
    icon: `<path d="M12 3l3 3h-2v4h4V8l3 3-3 3v-2h-4v4h2l-3 3-3-3h2v-4H7v2l-3-3 3-3v2h4V6H9l3-3z" fill="#38bdf8"/>`,
  },
  {
    keys: ['L-Drag'],
    label: 'Select & Launch',
    icon: `<circle cx="9" cy="12" r="4" fill="none" stroke="#38bdf8" stroke-width="1.8"/><path d="M13 12h7m-3-3l3 3-3 3" stroke="#ffd166" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  },
  {
    keys: ['R-Drag'],
    label: 'Orbit Camera',
    icon: `<ellipse cx="12" cy="12" rx="8" ry="4" fill="none" stroke="#9db0d9" stroke-width="1.6"/><path d="M17 9l2 3-3 1" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    keys: ['Scroll'],
    label: 'Zoom View',
    icon: `<circle cx="11" cy="11" r="5" fill="none" stroke="#9db0d9" stroke-width="1.8"/><path d="M15 15l4 4M11 8.5v5M8.5 11h5" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round"/>`,
  },
  {
    keys: ['Double-Click'],
    label: 'Planet Surface',
    icon: `<circle cx="12" cy="12" r="6.5" fill="rgba(56,189,248,0.2)" stroke="#38bdf8" stroke-width="1.6"/><circle cx="12" cy="12" r="2.2" fill="#ffd166"/>`,
  },
  {
    keys: ['Space'],
    label: 'Stealth Mode',
    icon: `<path d="M12 3l7 4v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V7l7-4z" fill="rgba(167,139,250,0.2)" stroke="#c084fc" stroke-width="1.6"/><text x="12" y="15" text-anchor="middle" font-size="8" font-weight="700" fill="#e9d5ff">?</text>`,
  },
  {
    keys: ['1–6'],
    label: 'Quick Build',
    icon: `<rect x="4" y="4" width="7" height="7" rx="1.5" fill="rgba(255,209,102,0.25)" stroke="#ffd166" stroke-width="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5" fill="rgba(56,189,248,0.2)" stroke="#38bdf8" stroke-width="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5" fill="rgba(74,222,128,0.2)" stroke="#4ade80" stroke-width="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5" fill="rgba(251,146,60,0.2)" stroke="#fb923c" stroke-width="1.5"/>`,
  },
];

const RESOURCES: ResourceSpec[] = [
  {
    id: 'alloy',
    name: 'Alloy',
    role: 'Builds fleets & shipyards',
    icon: `<polygon points="6,17 10,8 22,8 18,17" fill="#fb923c" stroke="#fed7aa" stroke-width="1.3"/><polygon points="10,8 22,8 26,13 18,17" fill="#ea580c" opacity="0.7"/><line x1="9" y1="12" x2="17" y2="12" stroke="#ffedd5" stroke-width="1.2" stroke-linecap="round"/>`,
  },
  {
    id: 'crystal',
    name: 'Crystal',
    role: 'Powers shields & warp tech',
    icon: `<polygon points="14,3 22,10 14,25 6,10" fill="#38bdf8" stroke="#bae6fd" stroke-width="1.3"/><polygon points="14,3 22,10 14,14" fill="#e0f2fe" opacity="0.55"/><polygon points="14,14 22,10 14,25" fill="#0284c7" opacity="0.75"/>`,
  },
  {
    id: 'flux',
    name: 'Flux',
    role: 'Fuels surge & overdrive',
    icon: `<circle cx="14" cy="14" r="7" fill="#fde047" stroke="#fef9c3" stroke-width="1.4"/><circle cx="14" cy="14" r="10.5" fill="none" stroke="#fde047" stroke-width="1" stroke-dasharray="3 3" opacity="0.75"/><circle cx="11.5" cy="11.5" r="2.2" fill="#ffffff" opacity="0.8"/>`,
  },
  {
    id: 'astral',
    name: '$ASTRAL',
    role: 'On-chain stakes & AI caps',
    icon: `<path d="M14 3l2.9 6.6 7.1.8-5.3 4.8 1.4 7-6.1-3.5-6.1 3.5 1.4-7-5.3-4.8 7.1-.8z" fill="#c084fc" stroke="#f5d0fe" stroke-width="1.3"/><circle cx="14" cy="14" r="2.5" fill="#fdf4ff"/>`,
  },
];

const UPGRADES: UpgradeSpec[] = [
  {
    key: '1',
    name: 'Extractor',
    effect: 'More Alloy / Crystal / Flux',
    accent: '#fb923c',
    icon: `<path d="M8 22h12M11 22l1.5-8h3L17 22M14 4v10M10 8h8l-4 5z" fill="none" stroke="#fb923c" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="14" cy="18" r="1.4" fill="#fed7aa"/>`,
  },
  {
    key: '2',
    name: 'Shipyard',
    effect: 'Faster Ship Production',
    accent: '#38bdf8',
    icon: `<circle cx="14" cy="14" r="8.5" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="6 3"/><path d="M14 8l3.5 7-3.5-1.5L10.5 15 14 8z" fill="#bae6fd"/><rect x="11" y="18" width="6" height="2" rx="1" fill="#38bdf8"/>`,
  },
  {
    key: '3',
    name: 'Aegis Shield',
    effect: '+28% Planet Armor',
    accent: '#4ade80',
    icon: `<path d="M14 4l8 3.5v6c0 5-3.4 8.8-8 10.5-4.6-1.7-8-5.5-8-10.5v-6L14 4z" fill="rgba(74,222,128,0.18)" stroke="#4ade80" stroke-width="1.7"/><path d="M10.5 14l2.5 2.5 4.8-5" fill="none" stroke="#bbf7d0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    key: '4',
    name: 'Warp Gate',
    effect: '2× Fleet Speed',
    accent: '#c084fc',
    icon: `<circle cx="14" cy="14" r="8" fill="none" stroke="#c084fc" stroke-width="1.8"/><circle cx="14" cy="14" r="4.2" fill="none" stroke="#f5d0fe" stroke-width="1.4" stroke-dasharray="2.5 2"/><path d="M4 14h4m12 0h4" stroke="#38bdf8" stroke-width="1.7" stroke-linecap="round"/>`,
  },
  {
    key: '5',
    name: 'Fleet Surge',
    effect: 'Instant Reinforcements',
    accent: '#ffd166',
    icon: `<path d="M6 15h6m-3-3v6" stroke="#ffd166" stroke-width="2" stroke-linecap="round"/><text x="18" y="18" text-anchor="middle" font-size="9.5" font-weight="800" fill="#fef08a">12</text><path d="M14 5l3 4h-2v2h-2V9h-2l3-4z" fill="#ffd166"/>`,
  },
  {
    key: '6',
    name: 'Overdrive',
    effect: 'Heavy Surge',
    accent: '#fb7185',
    icon: `<path d="M5.5 15h5.5m-2.75-2.75v5.5" stroke="#fb7185" stroke-width="2" stroke-linecap="round"/><text x="17.5" y="18" text-anchor="middle" font-size="9.5" font-weight="800" fill="#fecdd3">20</text><path d="M13 4l4 4.5-2 .5 2.5 3.5-4.5-2.5.5-2-2.5-.5L13 4z" fill="#ffd166"/>`,
  },
];

function buildHeader(onClose: () => void): HTMLElement {
  const head = div('help-head');
  const titleWrap = div('help-title-wrap');

  const h2 = document.createElement('h2');
  h2.textContent = 'How to Play';

  const sub = div('help-sub', '42-world spiral galaxy anchored to Stellar Soroban ledgers');
  titleWrap.append(h2, sub);

  const goals = div('help-goals');
  const winBadge = div('goal-badge gold');
  winBadge.append(
    svgEl(
      '0 0 20 20',
      `<path d="M6 4h8v4a4 4 0 01-8 0V4z" fill="#ffd166"/><path d="M4 5h2v3a2 2 0 01-2-2V5zm10 0h2v1a2 2 0 01-2 2V5zM10 12v3m-3 2h6" stroke="#ffd166" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
      'help-badge-ico',
    ),
    document.createTextNode('55% Worlds'),
  );

  const orSpan = div('goal-or', 'OR');

  const relicBadge = div('goal-badge cyan');
  relicBadge.append(
    svgEl(
      '0 0 20 20',
      `<path d="M10 2l2.2 5.4L18 8l-4.2 3.8 1.2 5.7L10 14.6 5 17.5l1.2-5.7L2 8l5.8-.6z" fill="#38bdf8"/>`,
      'help-badge-ico',
    ),
    document.createTextNode('4 Core Relics'),
  );

  goals.append(winBadge, orSpan, relicBadge);

  const closeX = document.createElement('button');
  closeX.type = 'button';
  closeX.className = 'help-close-x';
  closeX.setAttribute('aria-label', 'Close How to Play');
  closeX.textContent = '×';
  closeX.onclick = onClose;

  head.append(titleWrap, goals, closeX);
  return head;
}

function buildControlsSection(): HTMLElement {
  const sec = div('help-sec help-controls');
  const h4 = document.createElement('h4');
  h4.textContent = '1 · Controls & Camera';

  const row = div('keycap-row');
  for (const ctrl of CONTROLS) {
    const item = div('keycap-item');
    const top = div('keycap-top');
    top.append(svgEl('0 0 24 24', ctrl.icon, 'help-ico'));
    const keysWrap = div('keycap-keys');
    for (const k of ctrl.keys) {
      const chip = document.createElement('kbd');
      chip.className = 'kbd-chip';
      chip.textContent = k;
      keysWrap.append(chip);
    }
    top.append(keysWrap);
    const cap = div('keycap-cap', ctrl.label);
    item.append(top, cap);
    row.append(item);
  }

  sec.append(h4, row);
  return sec;
}

function buildResourcesSection(): HTMLElement {
  const sec = div('help-sec help-resources');
  const h4 = document.createElement('h4');
  h4.textContent = '2 · Resources & Economy';

  const strip = div('res-legend');
  for (const res of RESOURCES) {
    const card = div(`res-chip ${res.id}`);
    const ico = svgEl('0 0 28 28', res.icon, 'help-res-ico');
    const info = div('res-chip-info');
    const name = div('res-chip-name', res.name);
    const role = div('res-chip-role', res.role);
    info.append(name, role);
    card.append(ico, info);
    strip.append(card);
  }

  sec.append(h4, strip);
  return sec;
}

function buildRoutesDiagramSection(): HTMLElement {
  const sec = div('help-sec help-routes');
  const h4 = document.createElement('h4');
  h4.textContent = '3 · Fleet Routes & Hazards';

  const diagram = svgEl(
    '0 0 640 164',
    `
    <defs>
      <radialGradient id="hp-ally" cx="35%" cy="35%" r="65%">
        <stop offset="0%" stop-color="#bae6fd"/>
        <stop offset="60%" stop-color="#0ea5e9"/>
        <stop offset="100%" stop-color="#0c4a6e"/>
      </radialGradient>
      <radialGradient id="hp-target" cx="35%" cy="35%" r="65%">
        <stop offset="0%" stop-color="#fed7aa"/>
        <stop offset="60%" stop-color="#f97316"/>
        <stop offset="100%" stop-color="#7c2d12"/>
      </radialGradient>
      <radialGradient id="hp-bh" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#020308"/>
        <stop offset="65%" stop-color="#1e1b4b"/>
        <stop offset="100%" stop-color="#f43f5e" stop-opacity="0"/>
      </radialGradient>
      <marker id="arr-cyan" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M1 1l8 4-8 4z" fill="#ffd166"/>
      </marker>
      <marker id="arr-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M1 1l8 4-8 4z" fill="#fb7185"/>
      </marker>
      <marker id="arr-purple" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M1 1l8 4-8 4z" fill="#c084fc"/>
      </marker>
    </defs>

    <!-- Background grid dots -->
    <rect x="0" y="0" width="640" height="164" rx="10" fill="rgba(4,8,24,0.65)" stroke="rgba(148,197,255,0.16)"/>

    <!-- Assault / Scout Route (Top) -->
    <path d="M 105 56 Q 320 14 516 56" fill="none" stroke="url(#hp-ally)" stroke-width="2.6" opacity="0.25"/>
    <path d="M 105 56 Q 320 14 516 56" fill="none" stroke="#38bdf8" stroke-width="2.4" marker-end="url(#arr-cyan)"/>
    <rect x="248" y="13" width="144" height="22" rx="11" fill="rgba(14,32,68,0.94)" stroke="#38bdf8" stroke-width="1.2"/>
    <text x="320" y="28" text-anchor="middle" font-size="11" font-weight="700" fill="#e0f2fe">Assault / Scout</text>

    <!-- Black Hole Hazard (Center) -->
    <circle cx="320" cy="86" r="28" fill="url(#hp-bh)"/>
    <ellipse cx="320" cy="86" rx="26" ry="9" transform="rotate(-18 320 86)" fill="none" stroke="#fb7185" stroke-width="1.6" opacity="0.85"/>
    <ellipse cx="320" cy="86" rx="19" ry="6.5" transform="rotate(-18 320 86)" fill="none" stroke="#ffd166" stroke-width="1.1" opacity="0.75"/>
    <circle cx="320" cy="86" r="10.5" fill="#02030a" stroke="#fb7185" stroke-width="1.2"/>

    <!-- Red Warning Arc near Black Hole -->
    <path d="M 105 84 Q 245 86 300 86" fill="none" stroke="#fb7185" stroke-width="2.2" stroke-dasharray="5 4" marker-end="url(#arr-red)"/>
    <rect x="148" y="64" width="120" height="21" rx="10" fill="rgba(60,12,24,0.92)" stroke="#fb7185" stroke-width="1.2"/>
    <text x="208" y="78.5" text-anchor="middle" font-size="10.5" font-weight="700" fill="#fecdd3">⚠ Gravity Loss!</text>

    <!-- Stealth Commit-Reveal Route (Bottom) -->
    <path d="M 105 114 Q 320 156 516 114" fill="none" stroke="#c084fc" stroke-width="2.4" stroke-dasharray="6 5" marker-end="url(#arr-purple)"/>
    <rect x="195" y="124" width="76" height="22" rx="11" fill="rgba(46,16,78,0.94)" stroke="#c084fc" stroke-width="1.2"/>
    <text x="233" y="139" text-anchor="middle" font-size="11" font-weight="700" fill="#f3e8ff">◈ ???</text>
    <path d="M 278 135h32" stroke="#c084fc" stroke-width="1.6" stroke-dasharray="3 3" marker-end="url(#arr-purple)"/>
    <rect x="316" y="124" width="124" height="22" rx="11" fill="rgba(46,16,78,0.94)" stroke="#a855f7" stroke-width="1.2"/>
    <text x="378" y="139" text-anchor="middle" font-size="10.5" font-weight="700" fill="#e9d5ff">◈ Reveal (Stealth)</text>

    <!-- Friendly Planet (Left) -->
    <circle cx="72" cy="84" r="30" fill="url(#hp-ally)" stroke="#7dd3fc" stroke-width="2"/>
    <ellipse cx="72" cy="84" rx="40" ry="11" transform="rotate(-14 72 84)" fill="none" stroke="rgba(125,211,252,0.5)" stroke-width="1.2"/>
    <text x="72" y="134" text-anchor="middle" font-size="11" font-weight="700" fill="#bae6fd">Friendly Planet</text>

    <!-- Target Planet (Right) -->
    <circle cx="566" cy="84" r="28" fill="url(#hp-target)" stroke="#fdba74" stroke-width="2"/>
    <text x="566" y="134" text-anchor="middle" font-size="11" font-weight="700" fill="#fed7aa">Target Planet</text>
    `,
    'help-svg help-routes-svg',
  );

  sec.append(h4, diagram);
  return sec;
}

function buildUpgradesSection(): HTMLElement {
  const sec = div('help-sec help-upgrades');
  const h4 = document.createElement('h4');
  h4.textContent = '4 · Planetary Buildings & Upgrades (1–6)';

  const grid = div('upg-mini-grid');
  for (const upg of UPGRADES) {
    const card = div('upg-mini');
    card.style.setProperty('--upg-accent', upg.accent);

    const key = document.createElement('kbd');
    key.className = 'kbd-chip upg-key';
    key.textContent = upg.key;

    const ico = svgEl('0 0 28 28', upg.icon, 'help-upg-ico');
    const txt = div('upg-mini-txt');
    const name = div('upg-mini-name', upg.name);
    const eff = div('upg-mini-eff', upg.effect);
    txt.append(name, eff);

    card.append(key, ico, txt);
    grid.append(card);
  }

  sec.append(h4, grid);
  return sec;
}

function buildSurfaceAndAdmiralSection(): HTMLElement {
  const wrap = div('help-dual');

  // Card A: Planet Surface View
  const surfaceSec = div('help-sec help-feature');
  const sh4 = document.createElement('h4');
  sh4.textContent = '5A · Planet Surface View';

  const surfaceBody = div('feature-body');
  const globeSvg = svgEl(
    '0 0 130 90',
    `
    <defs>
      <linearGradient id="hp-daynight" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#38bdf8"/>
        <stop offset="48%" stop-color="#0284c7"/>
        <stop offset="56%" stop-color="#0f172a"/>
        <stop offset="100%" stop-color="#020617"/>
      </linearGradient>
    </defs>
    <!-- Sun on left -->
    <circle cx="18" cy="24" r="9" fill="#fde047"/>
    <path d="M18 10v4m0 20v4M4 24h4m20 0h4M8 14l3 3m14 14l3 3M28 14l-3 3M11 31l-3 3" stroke="#fde047" stroke-width="1.5" stroke-linecap="round"/>
    <!-- Stars & Moon on right -->
    <path d="M112 16a7 7 0 107 9 5.5 5.5 0 01-7-9z" fill="#e2e8f0"/>
    <circle cx="101" cy="18" r="1.2" fill="#fff"/>
    <circle cx="118" cy="36" r="1" fill="#93c5fd"/>
    <circle cx="106" cy="48" r="1.3" fill="#fff"/>
    <!-- Planet Globe -->
    <circle cx="65" cy="48" r="28" fill="url(#hp-daynight)" stroke="#7dd3fc" stroke-width="1.6"/>
    <path d="M46 42c6-4 12-1 15 5s-4 12-10 10-8-10-5-15z" fill="#4ade80" opacity="0.65"/>
    <circle cx="78" cy="54" r="2.2" fill="#ffd166"/>
    <circle cx="84" cy="44" r="1.6" fill="#38bdf8"/>
    <text x="34" y="85" text-anchor="middle" font-size="9" font-weight="700" fill="#fde047">DAY</text>
    <text x="96" y="85" text-anchor="middle" font-size="9" font-weight="700" fill="#9db0d9">NIGHT</text>
    `,
    'help-svg help-feature-svg',
  );

  const sMeta = div('feature-meta');
  sMeta.append(
    div('feature-tag', 'Double-Click Any Planet'),
    div('feature-desc', 'Fly around day & night sides with WASD and inspect terrain.'),
  );
  surfaceBody.append(globeSvg, sMeta);
  surfaceSec.append(sh4, surfaceBody);

  // Card B: AI Admiral
  const aiSec = div('help-sec help-feature');
  const ah4 = document.createElement('h4');
  ah4.textContent = '5B · AI Admiral';

  const aiBody = div('feature-body');
  const aiSvg = svgEl(
    '0 0 130 90',
    `
    <path d="M65 10l28 11v21c0 17-12 30-28 36-16-6-28-19-28-36V21l28-11z" fill="rgba(56,189,248,0.14)" stroke="#38bdf8" stroke-width="2"/>
    <circle cx="65" cy="41" r="13" fill="rgba(192,132,252,0.2)" stroke="#c084fc" stroke-width="1.6"/>
    <path d="M58 41h14M65 34v14M60 36l10 10M70 36l-10 10" stroke="#e9d5ff" stroke-width="1.4" stroke-linecap="round"/>
    <rect x="20" y="64" width="38" height="16" rx="8" fill="rgba(251,146,60,0.2)" stroke="#fb923c" stroke-width="1.2"/>
    <text x="39" y="75" text-anchor="middle" font-size="8.5" font-weight="700" fill="#fed7aa">Alloy Cap</text>
    <rect x="72" y="64" width="42" height="16" rx="8" fill="rgba(192,132,252,0.2)" stroke="#c084fc" stroke-width="1.2"/>
    <text x="93" y="75" text-anchor="middle" font-size="8.5" font-weight="700" fill="#f5d0fe">$ASTRAL</text>
    `,
    'help-svg help-feature-svg',
  );

  const aMeta = div('feature-meta');
  aMeta.append(
    div('feature-tag mint', 'Armed On-Chain Defense'),
    div('feature-desc', 'Enforces Alloy & $ASTRAL limits in-game or offline via pnpm agent.'),
  );
  aiBody.append(aiSvg, aMeta);
  aiSec.append(ah4, aiBody);

  wrap.append(surfaceSec, aiSec);
  return wrap;
}

export function buildHowToPlayCard(onClose: () => void): HTMLElement {
  const card = div('card wide help-card help-visual');

  const body = div('help-body');
  body.append(
    buildControlsSection(),
    buildResourcesSection(),
    buildRoutesDiagramSection(),
    buildUpgradesSection(),
    buildSurfaceAndAdmiralSection(),
  );

  const foot = div('btns help-foot');
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'btn go';
  backBtn.textContent = 'Got It — Back';
  backBtn.onclick = onClose;
  foot.append(backBtn);

  card.append(buildHeader(onClose), body, foot);
  return card;
}
