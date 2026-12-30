import {
  BIOMES,
  DEFAULT_LEDGER_MS,
  DEFAULT_LEDGER_SECONDS,
  DIFFICULTIES,
  FACTIONS,
  RELIC_HOLD_LEDGERS,
  STATION_COST,
  STATION_MAX_RANGE,
  SUPREMACY_RATIO,
  maxStationsForPlanets,
  upgradeCost,
  type FactionId,
  type FleetMission,
  type UpgradeKind,
} from './defs';
import {
  buildGalaxyLayout,
  calcTravelLedgers,
  checkBlackHoleHazard,
  effectiveDefense,
  type BlackHoleBlueprint,
  type PlanetBlueprint,
  type StarSystemBlueprint,
} from './galaxy';
import { rng } from './rng';

export interface CommanderState {
  address: string;
  name: string;
  faction: FactionId;
  shardId: number; // On-chain Commander Shard ID
  alloy: number;
  crystal: number;
  flux: number;
  astral: number; // Internal in-contract $ASTRAL game currency
  isBot: boolean;
  joinedLedger: number;
  planetsCaptured: number;
  planetsExplored: number;
  shipsLaunched: number;
}

export interface PlanetSim {
  id: number;
  def: PlanetBlueprint;
  owner: string | null;
  faction: FactionId;
  ships: number;
  extractor: number;
  shipyard: number;
  shield: number;
  warpGate: number;
  exploredBy: string | null;
  lastLedger: number;
  contestedLedger: number;
}

export interface MothershipSim {
  owner: string;
  faction: FactionId;
  x: number;
  z: number;
  ships: number;
  lastSpawnLedger: number;
  alive: boolean;
}

export interface FleetSim {
  id: number;
  owner: string;
  faction: FactionId;
  fromPlanet: number;
  toPlanet: number;
  ships: number;
  mission: FleetMission; // 0 = Attack/Reinforce, 1 = Explore/Scout
  startLedger: number;
  arriveLedger: number;
  startMs: number;
  arriveMs: number;
  hazardBhId: number; // -1 = safe route, >= 0 = crosses black hole gravity well
  hazardLoss: number; // fraction [0..1] lost to gravitational pull
  isStealth: boolean; // Feature #2: ZK-ready hidden ship count until arrival reveal
  commitHash?: string; // 64-char hex SHA-256 commitment
  saltHex?: string;    // kept client-side until reveal ledger
  revealed?: boolean;
  readyNotified?: boolean; // prevents duplicate arrival notifications while awaiting on-chain reveal
  txHash?: string;
  recalledFromPos?: { x: number; y: number; z: number };
}

export type SimEvent =
  | { type: 'ledger'; ledger: number }
  | { type: 'dispatch'; fleet: FleetSim }
  | { type: 'stealth_ready'; fleetId: number; planetId: number; owner: string; faction: FactionId }
  | { type: 'stealth_reveal'; fleetId: number; planetId: number; owner?: string; faction: FactionId; ships: number }
  | { type: 'reinforce'; planetId: number; faction: FactionId; ships: number; total: number }
  | { type: 'explore'; planetId: number; owner?: string; faction: FactionId; firstTime: boolean; bonusA: number; bonusC: number; bonusF: number }
  | { type: 'blackhole'; blackHoleName: string; faction: FactionId; lost: number; survived: number; bhId: number }
  | {
      type: 'battle';
      planetId: number;
      attackerOwner?: string;
      defenderOwner?: string | null;
      attackerFaction: FactionId;
      defenderFaction: FactionId;
      captured: boolean;
      attackers: number;
      survivors: number;
      ledger: number;
    }
  | { type: 'upgrade'; planetId: number; owner?: string; faction: FactionId; kind: UpgradeKind; level: number }
  | { type: 'harvest'; planetId: number; faction: FactionId; alloy: number; crystal: number; flux: number }
  | { type: 'win'; faction: FactionId; reason: 'supremacy' | 'relics'; ledger: number };

export interface StationSim {
  id: number;
  owner: string;
  faction: FactionId;
  originPlanet: number;
  x: number;
  z: number;
  hp: number;
  power: number;
  radius: number;
  readyLedger: number;
}

export function segmentIntersectsCircle(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  r: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq === 0) return (cx - ax) ** 2 + (cz - az) ** 2 <= r * r;
  const t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cz - az) * dz) / lenSq));
  const px = ax + t * dx;
  const pz = az + t * dz;
  return (cx - px) ** 2 + (cz - pz) ** 2 <= r * r;
}

export class Sim {
  readonly systems: StarSystemBlueprint[];
  readonly blueprints: PlanetBlueprint[];
  readonly blackHoles: BlackHoleBlueprint[];
  planets: PlanetSim[] = [];
  fleets: FleetSim[] = [];
  motherships: MothershipSim[] = [];
  stations: StationSim[] = [];
  commanders = new Map<string, CommanderState>();
  events: SimEvent[] = [];

  ledger: number;
  ledgerMs = Date.now();
  protocolVersion = 30;
  subLedger = 0;
  ledgerSeconds = DEFAULT_LEDGER_SECONDS;
  nextFleetId = 1;
  private nextStationId = 1;
  difficulty = 1;
  totalBattles = 0;

  winner: FactionId = 0;
  winReason: 'supremacy' | 'relics' | '' = '';
  relicHolder: FactionId = 0;
  relicHoldLedgers = 0;

  private rand: () => number;
  private hasChainBaseline = false;

  constructor(
    public seed = 2026,
    startLedger = 6_394_500,
    difficulty = 1,
  ) {
    this.ledger = startLedger;
    this.difficulty = Math.max(0, Math.min(2, difficulty));
    this.rand = rng(seed ^ 0x9e3779b9);
    const layout = buildGalaxyLayout(seed);
    this.systems = layout.systems;
    this.blueprints = layout.planets;
    this.blackHoles = layout.blackHoles;
    this.planets = this.blueprints.map((def) => ({
      id: def.id,
      def,
      owner: null,
      faction: 0,
      ships: def.neutralShips,
      extractor: 0,
      shipyard: 0,
      shield: 0,
      warpGate: 0,
      exploredBy: null,
      lastLedger: startLedger,
      contestedLedger: -99,
    }));
  }

  get smoothLedger(): number {
    return this.ledger + Math.max(0, Math.min(0.995, this.subLedger));
  }

  fleetProgress(f: FleetSim): number {
    const span = Math.max(1, f.arriveLedger - f.startLedger);
    return Math.max(0, Math.min(1, (this.smoothLedger - f.startLedger) / span));
  }

  planetCap(p: PlanetSim): number {
    return 140 + p.shipyard * 50;
  }

  private richMult(r: 1 | 2 | 3): number {
    return r === 3 ? 1.5 : r === 2 ? 1.25 : 1.0;
  }

  planetRates(p: PlanetSim): { alloy: number; crystal: number; flux: number; shipsPerLedger: number } {
    const b = BIOMES[p.def.biome];
    const rm = this.richMult(p.def.richness);
    const extBonus = 1 + p.extractor * 0.45;
    const fluxBonus = 1 + p.extractor * 0.25;
    return {
      alloy: Math.floor(b.alloy * rm * extBonus),
      crystal: Math.floor(b.crystal * rm * extBonus),
      flux: Math.floor(b.flux * rm * fluxBonus),
      shipsPerLedger: (b.shipsPer2L + p.shipyard * 2) / 2,
    };
  }

  empireIncome(owner: string): { alloy: number; crystal: number; flux: number; planets: number; ships: number } {
    let alloy = 0;
    let crystal = 0;
    let flux = 0;
    let planets = 0;
    let ships = 0;
    for (const p of this.planets) {
      if (p.owner === owner) {
        const r = this.planetRates(p);
        alloy += r.alloy;
        crystal += r.crystal;
        flux += r.flux;
        planets++;
        ships += p.ships;
      }
    }
    for (const f of this.fleets) {
      if (f.owner === owner) ships += f.ships;
    }
    return { alloy, crystal, flux, planets, ships };
  }

  incomingFleets(planetId: number): FleetSim[] {
    return this.fleets.filter((f) => f.toPlanet === planetId);
  }

  homeworldForFaction(faction: FactionId): number {
    const slot = Math.max(0, Math.min(3, faction - 1));
    const found = this.planets.find((p) => p.def.homeSlot === slot);
    return found ? found.id : 10;
  }

  joinCommander(
    address: string,
    name: string,
    faction: FactionId,
    isBot = false,
    preferredHome?: number,
  ): CommanderState | null {
    const existing = this.commanders.get(address);
    if (existing) return existing;

    const homes = this.planets.filter((p) => p.def.homeSlot >= 0 && p.owner === null);
    const home =
      (preferredHome !== undefined
        ? this.planets.find((p) => p.id === preferredHome && p.owner === null)
        : undefined) || homes[0] || this.planets.find((p) => p.owner === null && p.def.orbitRing === 2);
    if (!home) return null;

    const diffBonus = isBot ? DIFFICULTIES[this.difficulty].startBonus : 0;
    home.owner = address;
    home.faction = faction;
    home.ships = 30 + diffBonus;
    home.extractor = 1;
    home.shipyard = 1;
    home.exploredBy = address;
    home.lastLedger = this.ledger;

    const cmd: CommanderState = {
      address,
      name: name || FACTIONS[faction].short,
      faction,
      shardId: this.commanders.size + 1,
      alloy: 140 + diffBonus * 5,
      crystal: 110 + diffBonus * 4,
      flux: 35,
      astral: 40, // Welcome in-contract $ASTRAL grant
      isBot,
      joinedLedger: this.ledger,
      planetsCaptured: 1,
      planetsExplored: 1,
      shipsLaunched: 0,
    };
    this.commanders.set(address, cmd);
    return cmd;
  }

  populateBots(maxEmpires = 4): void {
    const used = new Set<FactionId>();
    for (const c of this.commanders.values()) used.add(c.faction);

    const botNames: Record<number, string> = {
      1: 'AI Admiral Vega',
      2: 'AI Archon Kael',
      3: 'AI Corsair Nyx',
      4: 'AI Oracle Sol',
    };

    for (let f = 1 as FactionId; f <= 4 && this.commanders.size < maxEmpires; f = (f + 1) as FactionId) {
      if (used.has(f)) continue;
      const homeId = this.homeworldForFaction(f);
      this.joinCommander(`BOT_${FACTIONS[f].short.toUpperCase()}`, botNames[f], f, true, homeId);
    }
  }

  stepWallClock(
    dtSeconds: number,
    autoAdvanceLedger: boolean,
    runBots = false,
    autoRevealStealth = true,
  ): boolean {
    if (this.winner !== 0) return false;
    this.subLedger += dtSeconds / Math.max(0.5, this.ledgerSeconds);
    if (autoAdvanceLedger && this.subLedger >= 1) {
      const steps = Math.min(4, Math.floor(this.subLedger));
      this.subLedger -= steps;
      this.advanceToLedger(this.ledger + steps, runBots, autoRevealStealth);
      return true;
    }
    if (!autoAdvanceLedger && this.subLedger > 0.98) {
      this.subLedger = 0.98;
    }
    return false;
  }

  advanceToLedger(targetLedger: number, runBots = true, autoRevealStealth = true): void {
    if (targetLedger <= this.ledger) return;
    if (targetLedger - this.ledger > 25) {
      this.rebaseLedger(targetLedger);
      return;
    }

    while (this.ledger < targetLedger) {
      this.ledger += 1;
      this.subLedger = 0;

      for (const p of this.planets) this.settlePlanet(p, this.ledger);
      this.resolveArrivalsAt(this.ledger, autoRevealStealth);
      if (this.winner === 0) this.checkVictory();
      if (runBots && this.winner === 0) this.stepBots();
      this.events.push({ type: 'ledger', ledger: this.ledger });
    }
  }

  rebaseLedger(newLedger: number): void {
    const shift = newLedger - this.ledger;
    this.ledger = newLedger;
    this.subLedger = 0;
    for (const p of this.planets) {
      p.lastLedger += shift;
      if (p.contestedLedger > 0) p.contestedLedger += shift;
    }
    for (const f of this.fleets) {
      f.startLedger += shift;
      f.arriveLedger += shift;
    }
    for (const c of this.commanders.values()) c.joinedLedger += shift;
  }

  settlePlanet(p: PlanetSim, nowLedger = this.ledger): { alloy: number; crystal: number; flux: number } {
    if (nowLedger <= p.lastLedger) return { alloy: 0, crystal: 0, flux: 0 };
    const elapsed = nowLedger - p.lastLedger;
    p.lastLedger = nowLedger;
    if (!p.owner) return { alloy: 0, crystal: 0, flux: 0 };

    const cmd = this.commanders.get(p.owner);
    const b = BIOMES[p.def.biome];
    const rm = this.richMult(p.def.richness);
    const extBonus = 1 + p.extractor * 0.45;
    const fluxBonus = 1 + p.extractor * 0.25;

    const gainA = Math.floor(b.alloy * rm * extBonus * elapsed);
    const gainC = Math.floor(b.crystal * rm * extBonus * elapsed);
    const gainF = Math.floor(b.flux * rm * fluxBonus * elapsed);

    if (cmd) {
      cmd.alloy += gainA;
      cmd.crystal += gainC;
      cmd.flux += gainF;
    }

    const shipGain = Math.floor(((b.shipsPer2L + p.shipyard * 2) * elapsed) / 2);
    const oddCarry =
      elapsed === 1 && (b.shipsPer2L + p.shipyard * 2) % 2 === 1 && nowLedger % 2 === 0 ? 1 : 0;
    const cap = this.planetCap(p);
    if (p.ships < cap) p.ships = Math.min(cap, p.ships + shipGain + oddCarry);

    return { alloy: gainA, crystal: gainC, flux: gainF };
  }

  harvestPlanet(owner: string, planetId: number): string | null {
    const p = this.planets[planetId];
    const cmd = this.commanders.get(owner);
    if (!p || !cmd || p.owner !== owner) return 'You do not control this world';
    const gain = this.settlePlanet(p, this.ledger);
    // Grant a small orbital survey bonus on active blockchain harvest
    const bonusA = 4 * p.def.richness;
    const bonusC = 3 * p.def.richness;
    const bonusF = p.def.richness;
    cmd.alloy += bonusA;
    cmd.crystal += bonusC;
    cmd.flux += bonusF;
    cmd.astral += 5;
    this.events.push({
      type: 'harvest',
      planetId,
      faction: p.faction,
      alloy: gain.alloy + bonusA,
      crystal: gain.crystal + bonusC,
      flux: gain.flux + bonusF,
    });
    return null;
  }

  upgradePlanet(owner: string, planetId: number, kind: UpgradeKind): string | null {
    if (this.winner !== 0) return 'Match already concluded';
    const p = this.planets[planetId];
    const cmd = this.commanders.get(owner);
    if (!p || !cmd) return 'Unknown planet or commander';
    if (p.owner !== owner) return 'You do not control this world';

    this.settlePlanet(p, this.ledger);

    const currentLvl =
      kind === 0 ? p.extractor : kind === 1 ? p.shipyard : kind === 2 ? p.shield : kind === 3 ? p.warpGate : 0;
    if ((kind === 0 || kind === 1 || kind === 2) && currentLvl >= 3) return 'Maximum tier reached';
    if (kind === 3 && currentLvl >= 1) return 'Warp Gate already online';

    const cost = upgradeCost(kind, currentLvl);
    if (cmd.alloy < cost.alloy || cmd.crystal < cost.crystal || cmd.flux < cost.flux) {
      return 'Insufficient empire resources';
    }

    cmd.alloy -= cost.alloy;
    cmd.crystal -= cost.crystal;
    cmd.flux -= cost.flux;

    let newLvl = currentLvl + 1;
    if (kind === 0) p.extractor++;
    else if (kind === 1) p.shipyard++;
    else if (kind === 2) p.shield++;
    else if (kind === 3) p.warpGate = 1;
    else if (kind === 4) {
      p.ships += 12;
      newLvl = p.ships;
    } else if (kind === 5) {
      p.ships += 20;
      newLvl = p.ships;
    }

    this.events.push({ type: 'upgrade', planetId: p.id, owner, faction: p.faction, kind, level: newLvl });
    return null;
  }

  dispatchFleet(
    owner: string,
    fromId: number,
    toId: number,
    ships: number,
    mission: FleetMission = 0,
    txHash?: string,
    stealth?: { commitHash: string; saltHex: string },
  ): { fleet?: FleetSim; error?: string } {
    if (this.winner !== 0) return { error: 'Match already concluded' };
    if (fromId === toId) return { error: 'Select a different destination world' };
    const origin = this.planets[fromId];
    const target = this.planets[toId];
    const cmd = this.commanders.get(owner);
    if (!origin || !target || !cmd) return { error: 'Invalid origin or target' };
    if (origin.owner !== owner) return { error: 'Origin world is not under your command' };

    this.settlePlanet(origin, this.ledger);
    const sendCount = Math.min(Math.floor(ships), origin.ships - 1);
    if (sendCount <= 0) return { error: 'At least 1 ship must remain in garrison' };

    origin.ships -= sendCount;
    cmd.shipsLaunched += sendCount;

    const travel = calcTravelLedgers(
      origin.def.x,
      origin.def.z,
      target.def.x,
      target.def.z,
      origin.warpGate > 0,
      mission === 1,
    );
    const hazard = checkBlackHoleHazard(
      origin.def.x,
      origin.def.z,
      target.def.x,
      target.def.z,
      this.blackHoles,
    );
    const nowMs = this.ledgerMs + Math.round(this.subLedger * this.ledgerSeconds * 1000);
    const travelMs = Math.round(travel * Math.max(1500, this.ledgerSeconds * 1000 || DEFAULT_LEDGER_MS));

    const fleet: FleetSim = {
      id: this.nextFleetId++,
      owner,
      faction: origin.faction,
      fromPlanet: fromId,
      toPlanet: toId,
      ships: sendCount,
      mission,
      startLedger: this.ledger,
      arriveLedger: this.ledger + travel,
      startMs: nowMs,
      arriveMs: nowMs + travelMs,
      hazardBhId: hazard.hit ? hazard.hit.id : -1,
      hazardLoss: hazard.lossFraction,
      isStealth: Boolean(stealth),
      commitHash: stealth?.commitHash,
      saltHex: stealth?.saltHex,
      revealed: !stealth,
      txHash,
    };
    this.fleets.push(fleet);
    this.events.push({ type: 'dispatch', fleet });
    return { fleet };
  }

  deployStation(owner: string, originPlanet: number, x: number, z: number): { station?: StationSim; error?: string } {
    const cmd = this.commanders.get(owner);
    if (!cmd) return { error: 'Commander not found' };
    const origin = this.planets.find((p) => p.id === originPlanet && p.owner === owner);
    if (!origin) {
      return { error: 'Select one of your owned worlds to anchor the Station' };
    }
    if (cmd.alloy < STATION_COST.alloy || cmd.crystal < STATION_COST.crystal || cmd.flux < STATION_COST.flux) {
      return { error: `Need ${STATION_COST.alloy} Alloy, ${STATION_COST.crystal} Crystal, ${STATION_COST.flux} Flux` };
    }
    const ownedPlanets = this.planets.filter((p) => p.owner === owner);
    const maxStations = maxStationsForPlanets(ownedPlanets.length);
    const aliveCount = this.stations.filter((st) => st.owner === owner && st.hp > 0).length;
    if (aliveCount >= maxStations) {
      return { error: `Station limit reached (${aliveCount}/${maxStations} for ${ownedPlanets.length} worlds — conquer more planets)` };
    }
    const cx = Math.max(-400, Math.min(400, Math.round(x)));
    const cz = Math.max(-400, Math.min(400, Math.round(z)));
    if (Math.hypot(cx - origin.def.x, cz - origin.def.z) > STATION_MAX_RANGE) {
      return { error: `Too far from ${origin.def.name} — deploy within ${STATION_MAX_RANGE}u of your anchor world` };
    }
    cmd.alloy -= STATION_COST.alloy;
    cmd.crystal -= STATION_COST.crystal;
    cmd.flux -= STATION_COST.flux;
    const station: StationSim = {
      id: this.nextStationId++,
      owner,
      faction: cmd.faction,
      originPlanet,
      x: cx,
      z: cz,
      hp: 24,
      power: 12,
      radius: 46,
      readyLedger: this.ledger + 10,
    };
    this.stations.push(station);
    return { station };
  }

  cancelFleet(
    owner: string,
    fleetId: number,
    currentWorldPos?: { x: number; y: number; z: number },
  ): { fleet?: FleetSim; returnLedgers?: number; error?: string } {
    const fleet = this.fleets.find(
      (f) => f.id === fleetId && f.owner === owner && f.fromPlanet !== 0xffffffff && f.arriveLedger > this.ledger,
    );
    if (!fleet) return { error: 'Fleet not eligible for recall' };

    const returnLedgers = Math.max(1, this.ledger - fleet.startLedger);
    const prevFrom = fleet.fromPlanet;
    fleet.fromPlanet = fleet.toPlanet;
    fleet.toPlanet = prevFrom;
    fleet.mission = 0;
    fleet.isStealth = false;
    fleet.revealed = true;
    fleet.startLedger = this.ledger;
    fleet.arriveLedger = this.ledger + returnLedgers;
    const nowMs = this.ledgerMs + Math.round(this.subLedger * this.ledgerSeconds * 1000);
    const travelMs = Math.round(returnLedgers * Math.max(1500, this.ledgerSeconds * 1000 || DEFAULT_LEDGER_MS));
    fleet.startMs = nowMs;
    fleet.arriveMs = nowMs + travelMs;
    fleet.recalledFromPos = currentWorldPos;
    return { fleet, returnLedgers };
  }

  resolveArrivalsAt(nowLedger = this.ledger, autoRevealStealth = true): number {
    const remaining: FleetSim[] = [];
    const arriving: FleetSim[] = [];
    for (const f of this.fleets) {
      if (f.arriveLedger <= nowLedger) {
        const isBotFleet = Boolean(this.commanders.get(f.owner)?.isBot);
        if (f.isStealth && !f.revealed && !autoRevealStealth && !isBotFleet) {
          // In Persistent Soroban Contract mode, unrevealed stealth fleets wait in orbit
          // for reveal_stealth_fleet instead of repeating fake local battle animations.
          if (!f.readyNotified) {
            f.readyNotified = true;
            this.events.push({
              type: 'stealth_ready',
              fleetId: f.id,
              planetId: f.toPlanet,
              owner: f.owner,
              faction: f.faction,
            });
          }
          remaining.push(f);
        } else {
          arriving.push(f);
        }
      } else {
        remaining.push(f);
      }
    }
    this.fleets = remaining;
    arriving.sort((a, b) => a.arriveLedger - b.arriveLedger || a.id - b.id);

    for (const f of arriving) {
      const target = this.planets[f.toPlanet];
      if (!target) continue;

      // Auto-reveal stealth commitment upon arrival in local simulation
      if (f.isStealth && !f.revealed) {
        f.revealed = true;
        this.events.push({
          type: 'stealth_reveal',
          fleetId: f.id,
          planetId: f.toPlanet,
          owner: f.owner,
          faction: f.faction,
          ships: f.ships,
        });
      }

      // Apply Black Hole gravitational hazard attrition if route crossed an event horizon!
      if (f.hazardBhId >= 0 && f.hazardLoss > 0) {
        const bh = this.blackHoles[f.hazardBhId];
        const lost = Math.min(f.ships, Math.max(1, Math.round(f.ships * f.hazardLoss)));
        f.ships -= lost;
        this.events.push({
          type: 'blackhole',
          blackHoleName: bh?.name || 'Singularity',
          faction: f.faction,
          lost,
          survived: f.ships,
          bhId: f.hazardBhId,
        });
        if (f.ships <= 0) continue; // Entire fleet lost to the black hole!
      }

      if (f.mission === 1) {
        // Explore / Scout mission!
        const cmd = this.commanders.get(f.owner);
        const firstTime = target.exploredBy === null;
        const rich = target.def.richness;
        const bonusA = (firstTime ? 22 : 6) * rich;
        const bonusC = (firstTime ? 20 : 6) * rich;
        const bonusF = firstTime ? 8 * rich : 0;
        if (firstTime) target.exploredBy = f.owner;
        if (cmd) {
          cmd.alloy += bonusA;
          cmd.crystal += bonusC;
          cmd.flux += bonusF;
          cmd.astral += firstTime ? 10 * rich : 2;
          if (firstTime) cmd.planetsExplored += 1;
        }
        // Return scout ships to friendly origin or target
        if (target.owner === f.owner) target.ships += f.ships;
        else if (f.fromPlanet >= 0 && f.fromPlanet < this.planets.length) {
          const orig = this.planets[f.fromPlanet];
          if (orig && orig.owner === f.owner) orig.ships += f.ships;
        }
        this.events.push({
          type: 'explore',
          planetId: target.id,
          owner: f.owner,
          faction: f.faction,
          firstTime,
          bonusA,
          bonusC,
          bonusF,
        });
        continue;
      }

      // Mid-flight interception by hostile Deep-Space Defense Stations
      if (f.mission === 0 && (!f.isStealth || f.revealed)) {
        const origPlanet = f.fromPlanet >= 0 ? this.planets[f.fromPlanet] : undefined;
        const msOrigin = !origPlanet ? this.motherships.find((m) => m.alive && m.owner === f.owner) : undefined;
        const ox = origPlanet ? origPlanet.def.x : msOrigin ? msOrigin.x : target.def.x;
        const oz = origPlanet ? origPlanet.def.z : msOrigin ? msOrigin.z : target.def.z;
        for (const st of this.stations) {
          if (f.ships <= 0) break;
          if (st.hp <= 0 || st.owner === f.owner) continue;
          if (!segmentIntersectsCircle(ox, oz, target.def.x, target.def.z, st.x, st.z, st.radius)) continue;
          const isReady = this.ledger >= st.readyLedger;
          const intercept = isReady ? Math.min(f.ships, st.power, st.hp) : 0;
          const hullDmg = isReady
            ? Math.min(st.hp, Math.max(1, Math.floor(f.ships / 2)))
            : Math.min(st.hp, f.ships * 2);
          f.ships -= intercept;
          st.hp -= hullDmg;
        }
        this.stations = this.stations.filter((st) => st.hp > 0);
        if (f.ships <= 0) continue; // Fleet destroyed in deep space!
      }

      this.settlePlanet(target, f.arriveLedger);
      if (target.owner === f.owner) {
        const cap = 180 + target.shipyard * 50;
        target.ships = Math.min(cap, target.ships + f.ships);
        this.events.push({
          type: 'reinforce',
          planetId: target.id,
          faction: f.faction,
          ships: f.ships,
          total: target.ships,
        });
      } else {
        this.totalBattles++;
        const prevFaction = target.faction;
        const shieldPct = 100 + target.shield * 28 + BIOMES[target.def.biome].defenseBonus;
        const effDef = effectiveDefense(target.ships, target.shield, target.def.biome);
        target.contestedLedger = nowLedger;

        if (f.ships > effDef) {
          const survivors = Math.max(1, Math.floor(((f.ships - effDef) * 100) / shieldPct));
          const prevOwner = target.owner;
          target.owner = f.owner;
          target.faction = f.faction;
          target.ships = survivors;
          target.exploredBy = f.owner;
          target.lastLedger = nowLedger;

          const atkCmd = this.commanders.get(f.owner);
          if (atkCmd) {
            atkCmd.flux += 12 + target.def.richness * 3;
            atkCmd.astral += target.def.orbitRing === 0 ? 50 : 15;
            atkCmd.planetsCaptured += 1;
          }

          this.events.push({
            type: 'battle',
            planetId: target.id,
            attackerOwner: f.owner,
            defenderOwner: prevOwner,
            attackerFaction: f.faction,
            defenderFaction: prevFaction,
            captured: true,
            attackers: f.ships,
            survivors,
            ledger: nowLedger,
          });
        } else {
          const survivors = Math.max(1, Math.floor(((effDef - f.ships) * 100) / shieldPct));
          target.ships = survivors;
          this.events.push({
            type: 'battle',
            planetId: target.id,
            attackerOwner: f.owner,
            defenderOwner: target.owner,
            attackerFaction: f.faction,
            defenderFaction: prevFaction,
            captured: false,
            attackers: f.ships,
            survivors,
            ledger: nowLedger,
          });
        }
      }
    }
    return arriving.length;
  }

  /** Burn 25 in-contract $ASTRAL to drop +15 Relic Vanguard ships immediately. */
  spendAstralBoost(owner: string, planetId: number): string | null {
    const cmd = this.commanders.get(owner);
    const p = this.planets[planetId];
    if (!cmd || !p || p.owner !== owner) return 'Select a planet under your command';
    if (cmd.astral < 25) return 'Need 25 $ASTRAL (capture worlds or harvest to earn)';
    cmd.astral -= 25;
    p.ships += 15;
    this.events.push({ type: 'reinforce', planetId, faction: p.faction, ships: 15, total: p.ships });
    return null;
  }

  private checkVictory(): void {
    const counts = new Map<FactionId, number>();
    for (const p of this.planets) {
      if (p.faction !== 0) counts.set(p.faction, (counts.get(p.faction) || 0) + 1);
    }
    const needed = Math.ceil(this.planets.length * SUPREMACY_RATIO);
    for (const [fac, cnt] of counts) {
      if (cnt >= needed) {
        this.winner = fac;
        this.winReason = 'supremacy';
        this.events.push({ type: 'win', faction: fac, reason: 'supremacy', ledger: this.ledger });
        return;
      }
    }

    const relics = this.planets.filter((p) => p.def.orbitRing === 0);
    const f0 = relics[0]?.faction ?? 0;
    if (f0 !== 0 && relics.every((r) => r.faction === f0)) {
      if (this.relicHolder === f0) this.relicHoldLedgers += 1;
      else {
        this.relicHolder = f0;
        this.relicHoldLedgers = 1;
      }
      if (this.relicHoldLedgers >= RELIC_HOLD_LEDGERS) {
        this.winner = f0;
        this.winReason = 'relics';
        this.events.push({ type: 'win', faction: f0, reason: 'relics', ledger: this.ledger });
      }
    } else {
      this.relicHolder = 0;
      this.relicHoldLedgers = 0;
    }
  }

  private stepBots(): void {
    const diff = DIFFICULTIES[this.difficulty];
    if (this.ledger % diff.aiInterval !== 0) return;

    for (const bot of this.commanders.values()) {
      if (!bot.isBot) continue;
      const owned = this.planets.filter((p) => p.owner === bot.address);
      if (!owned.length) continue;

      // Occasional exploration scout so the galaxy looks actively explored even in solo play
      if (this.rand() < 0.48) {
        const unscouted = this.planets.filter((p) => p.exploredBy === null && p.owner !== bot.address);
        const src = owned.sort((a, b) => b.ships - a.ships)[0];
        if (src && src.ships >= 10 && unscouted.length) {
          const target = unscouted.sort(
            (a, b) =>
              Math.hypot(a.def.x - src.def.x, a.def.z - src.def.z) -
              Math.hypot(b.def.x - src.def.x, b.def.z - src.def.z),
          )[0];
          const already = this.fleets.some((f) => f.toPlanet === target.id && f.owner === bot.address && f.mission === 1);
          if (!already && target) {
            this.dispatchFleet(bot.address, src.id, target.id, 3, 1);
          }
        }
      }

      // Upgrades
      for (const p of owned) {
        if (p.extractor < 2 && bot.alloy >= 80 && bot.crystal >= 50) this.upgradePlanet(bot.address, p.id, 0);
        else if (p.shipyard < 2 && bot.alloy >= 100 && bot.crystal >= 60) this.upgradePlanet(bot.address, p.id, 1);
        else if (p.def.orbitRing <= 1 && p.warpGate === 0 && bot.alloy >= 90 && bot.crystal >= 95 && bot.flux >= 20)
          this.upgradePlanet(bot.address, p.id, 3);
        else if (bot.flux >= 45 && bot.alloy >= 50 && bot.crystal >= 50 && p.ships < 70)
          this.upgradePlanet(bot.address, p.id, 5);
      }

      // Attack / Reinforce (prefer avoiding Black Hole hazards!)
      const ready = owned.filter((p) => p.ships >= 16).sort((a, b) => b.ships - a.ships);
      for (const src of ready.slice(0, 2)) {
        const avail = Math.floor((src.ships - 6) * 0.65);
        if (avail < 8) continue;

        let bestTarget: PlanetSim | null = null;
        let bestScore = -1e9;
        for (const cand of this.planets) {
          if (cand.id === src.id || cand.owner === bot.address) continue;
          const dist = Math.hypot(cand.def.x - src.def.x, cand.def.z - src.def.z);
          if (dist > 280 && !src.def.lanes.includes(cand.id)) continue;

          const hz = checkBlackHoleHazard(src.def.x, src.def.z, cand.def.x, cand.def.z, this.blackHoles);
          if (hz.hit && hz.lossFraction > 0.45) continue;

          const alreadySent = this.fleets
            .filter((f) => f.toPlanet === cand.id && f.owner === bot.address && f.mission === 0)
            .reduce((s, f) => s + f.ships, 0);
          const need = effectiveDefense(cand.ships, cand.shield, cand.def.biome) - alreadySent;
          if (avail * diff.aggression < need * 1.08) continue;

          const relicBonus = cand.def.orbitRing === 0 ? 75 : 0;
          const richBonus = cand.def.richness * 16;
          const score = relicBonus + richBonus - dist * 0.42 - need * 0.8 + (this.rand() - 0.5) * 18;
          if (score > bestScore) {
            bestScore = score;
            bestTarget = cand;
          }
        }
        if (bestTarget) {
          // 28% chance rival AI launches a cloaked Stealth Ambush (shows as ??? until arrival!)
          const isAmbush = this.rand() < 0.28;
          const stealthMeta = isAmbush
            ? {
                commitHash: 'a'.repeat(64),
                saltHex: '0'.repeat(64),
              }
            : undefined;
          this.dispatchFleet(bot.address, src.id, bestTarget.id, avail, 0, undefined, stealthMeta);
        }
      }
    }
  }

  applyOnChainSnapshot(
    ledger: number,
    totalBattles: number,
    planets: any[],
    fleets: any[],
    motherships?: any[],
    stations?: any[],
  ): void {
    const hadBaseline = this.hasChainBaseline;
    const prevPlanets = this.planets.map((p) => ({
      owner: p.owner,
      faction: p.faction,
      ships: p.ships,
      extractor: p.extractor,
      shipyard: p.shipyard,
      shield: p.shield,
      warpGate: p.warpGate,
      exploredBy: p.exploredBy,
    }));
    const prevFleets = this.fleets.slice();
    const incomingFleetIds = new Set(fleets.map((f) => Number(f.id)));

    if (ledger > this.ledger) {
      this.ledger = ledger;
      this.subLedger = 0;
    }
    this.totalBattles = totalBattles || this.totalBattles;

    for (const op of planets) {
      const id = Number(op.id);
      const p = this.planets[id];
      if (!p) continue;
      const prev = prevPlanets[id];
      const newOwner = op.owner || null;
      const newFaction = (Number(op.faction) as FactionId) || 0;
      p.owner = newOwner;
      p.faction = newFaction;
      p.ships = Number(op.ships);
      p.extractor = Number(op.extractor);
      p.shipyard = Number(op.shipyard);
      p.shield = Number(op.shield);
      p.warpGate = Number(op.warp_gate);
      p.exploredBy = op.explored_by || null;
      p.lastLedger = Number(op.last_ledger);

      if (!hadBaseline || !prev) continue;

      // 1. Planet changed ownership on-chain (capture or new empire homeworld claim)
      if (newOwner && newOwner !== prev.owner) {
        const resolvedHostile = prevFleets.find(
          (pf) => pf.toPlanet === id && pf.owner === newOwner && !incomingFleetIds.has(pf.id),
        );
        if (resolvedHostile?.isStealth) {
          this.events.push({
            type: 'stealth_reveal',
            fleetId: resolvedHostile.id,
            planetId: id,
            owner: newOwner,
            faction: newFaction,
            ships: resolvedHostile.ships,
          });
        }
        p.contestedLedger = this.ledger;
        this.events.push({
          type: 'battle',
          planetId: id,
          attackerOwner: newOwner,
          defenderOwner: prev.owner,
          attackerFaction: newFaction,
          defenderFaction: prev.faction,
          captured: true,
          attackers: resolvedHostile ? resolvedHostile.ships : p.ships,
          survivors: p.ships,
          ledger: this.ledger,
        });
        continue;
      }

      // 2. Hostile fleet arrived and was repelled on-chain
      if (newOwner === prev.owner && p.ships < prev.ships) {
        const repelledHostile = prevFleets.find(
          (pf) =>
            pf.toPlanet === id &&
            pf.mission === 0 &&
            pf.owner !== newOwner &&
            !incomingFleetIds.has(pf.id),
        );
        if (repelledHostile) {
          if (repelledHostile.isStealth) {
            this.events.push({
              type: 'stealth_reveal',
              fleetId: repelledHostile.id,
              planetId: id,
              owner: repelledHostile.owner,
              faction: repelledHostile.faction,
              ships: repelledHostile.ships,
            });
          }
          p.contestedLedger = this.ledger;
          this.events.push({
            type: 'battle',
            planetId: id,
            attackerOwner: repelledHostile.owner,
            defenderOwner: newOwner,
            attackerFaction: repelledHostile.faction,
            defenderFaction: newFaction,
            captured: false,
            attackers: repelledHostile.ships,
            survivors: p.ships,
            ledger: this.ledger,
          });
        }
      }

      // 3. Planetary structure upgrade completed on-chain
      if (prev.owner !== null && newOwner === prev.owner && newFaction !== 0) {
        if (p.extractor > prev.extractor) {
          this.events.push({ type: 'upgrade', planetId: id, owner: newOwner, faction: newFaction, kind: 0, level: p.extractor });
        }
        if (p.shipyard > prev.shipyard) {
          this.events.push({ type: 'upgrade', planetId: id, owner: newOwner, faction: newFaction, kind: 1, level: p.shipyard });
        }
        if (p.shield > prev.shield) {
          this.events.push({ type: 'upgrade', planetId: id, owner: newOwner, faction: newFaction, kind: 2, level: p.shield });
        }
        if (p.warpGate > prev.warpGate) {
          this.events.push({ type: 'upgrade', planetId: id, owner: newOwner, faction: newFaction, kind: 3, level: p.warpGate });
        }
      }

      // 4. First-time planetary exploration / survey completed on-chain
      if (p.exploredBy && !prev.exploredBy) {
        const scout = prevFleets.find(
          (pf) => pf.toPlanet === id && pf.mission === 1 && !incomingFleetIds.has(pf.id),
        );
        const explorerFac =
          scout?.faction ||
          this.planets.find((x) => x.owner === p.exploredBy)?.faction ||
          0;
        if (explorerFac !== 0) {
          const rich = p.def.richness;
          this.events.push({
            type: 'explore',
            planetId: id,
            owner: scout?.owner || p.exploredBy,
            faction: explorerFac,
            firstTime: true,
            bonusA: 22 * rich,
            bonusC: 20 * rich,
            bonusF: 8 * rich,
          });
        }
      }
    }

    const decodeCommitHash = (raw: unknown): string | undefined => {
      if (!raw) return undefined;
      if (raw instanceof Uint8Array || Array.isArray(raw)) {
        return Array.from(raw as ArrayLike<number>, (b) => (Number(b) & 0xff).toString(16).padStart(2, '0')).join('');
      }
      if (ArrayBuffer.isView(raw)) {
        const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        return Array.from(bytes, (b) => (b & 0xff).toString(16).padStart(2, '0')).join('');
      }
      if (typeof raw === 'string') {
        const s = raw.trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(s)) return s;
        if (/^\d+(,\d+){31}$/.test(s)) {
          return s
            .split(',')
            .map((n) => (Number(n) & 0xff).toString(16).padStart(2, '0'))
            .join('');
        }
        return s || undefined;
      }
      return undefined;
    };

    if (Array.isArray(motherships)) {
      this.motherships = motherships.map((m) => ({
        owner: String(m.owner || ''),
        faction: ((Number(m.faction) as FactionId) || 1) as FactionId,
        x: Number(m.x || 0),
        z: Number(m.z || 0),
        ships: Number(m.ships || 0),
        lastSpawnLedger: Number(m.last_spawn_ledger ?? m.lastSpawnLedger ?? 0),
        alive: Boolean(m.alive),
      }));
    }

    if (Array.isArray(stations)) {
      this.stations = stations
        .map((st) => ({
          id: Number(st.id || 0),
          owner: String(st.owner || ''),
          faction: ((Number(st.faction) as FactionId) || 1) as FactionId,
          originPlanet: Number(st.origin_planet ?? st.originPlanet ?? 0),
          x: Number(st.x || 0),
          z: Number(st.z || 0),
          hp: Number(st.hp || 0),
          power: Number(st.power ?? 12),
          radius: Number(st.radius ?? 46),
          readyLedger: Number(st.ready_ledger ?? st.readyLedger ?? 0),
        }))
        .filter((st) => st.hp > 0);
    }

    const usedPrevIdx = new Set<number>();
    this.fleets = fleets.map((f) => {
      const id = Number(f.id);
      const owner = String(f.owner || '');
      const faction = ((Number(f.faction) as FactionId) || 1) as FactionId;
      const fromPlanet = Number(f.from_planet);
      const toPlanet = Number(f.to_planet);
      const startLedger = Number(f.start_ledger);
      const arriveLedger = Number(f.arrive_ledger);
      const isStealth = Boolean(f.is_stealth);
      const decodedCommitHash = decodeCommitHash(f.commit_hash);

      // Match existing fleet by on-chain ID, unique stealth commitment hash, or optimistic local dispatch
      let matchIdx = prevFleets.findIndex((pf, idx) => !usedPrevIdx.has(idx) && pf.id === id);
      if (matchIdx < 0 && isStealth && decodedCommitHash) {
        matchIdx = prevFleets.findIndex(
          (pf, idx) =>
            !usedPrevIdx.has(idx) &&
            pf.isStealth &&
            Boolean(pf.commitHash) &&
            pf.commitHash!.toLowerCase() === decodedCommitHash.toLowerCase(),
        );
      }
      if (matchIdx < 0) {
        matchIdx = prevFleets.findIndex(
          (pf, idx) =>
            !usedPrevIdx.has(idx) &&
            pf.owner === owner &&
            pf.fromPlanet === fromPlanet &&
            pf.toPlanet === toPlanet &&
            Math.abs(pf.startLedger - startLedger) <= 6,
        );
      }
      const prevMatch = matchIdx >= 0 ? prevFleets[matchIdx] : undefined;
      if (matchIdx >= 0) usedPrevIdx.add(matchIdx);

      const origBp = fromPlanet >= 0 && fromPlanet < this.blueprints.length ? this.blueprints[fromPlanet] : undefined;
      const dstBp = toPlanet >= 0 && toPlanet < this.blueprints.length ? this.blueprints[toPlanet] : undefined;
      const msOrigin = !origBp ? this.motherships.find((m) => m.alive && m.owner === owner) : undefined;
      const hazard =
        dstBp && (origBp || msOrigin)
          ? checkBlackHoleHazard(
              origBp ? origBp.x : msOrigin!.x,
              origBp ? origBp.z : msOrigin!.z,
              dstBp.x,
              dstBp.z,
              this.blackHoles,
            )
          : { hit: null, lossFraction: 0 };

      const chainShips = Number(f.ships);
      const preservedShips =
        isStealth && prevMatch && prevMatch.ships > 0 && (Boolean(prevMatch.saltHex) || chainShips === 0)
          ? prevMatch.ships
          : chainShips;
      const commitHash = decodedCommitHash || (isStealth ? prevMatch?.commitHash : undefined);
      const saltHex = isStealth ? prevMatch?.saltHex : undefined;

      if (id >= this.nextFleetId) {
        this.nextFleetId = id + 1;
      }

      const mapped: FleetSim = {
        id,
        owner,
        faction,
        fromPlanet,
        toPlanet,
        ships: preservedShips,
        mission: (Number(f.mission) as FleetMission) || 0,
        startLedger,
        arriveLedger,
        startMs: Number(f.start_ms || prevMatch?.startMs || this.ledgerMs),
        arriveMs: Number(f.arrive_ms || prevMatch?.arriveMs || this.ledgerMs + 8400),
        hazardBhId: hazard.hit ? hazard.hit.id : -1,
        hazardLoss: hazard.lossFraction,
        isStealth,
        commitHash,
        saltHex,
        revealed: !isStealth,
        readyNotified: prevMatch?.readyNotified,
        txHash: prevMatch?.txHash,
        recalledFromPos: prevMatch?.recalledFromPos,
      };

      // 5. Emit dispatch event for newly launched fleets so spectators & rivals see live ship launches
      if (hadBaseline && !prevMatch) {
        this.events.push({ type: 'dispatch', fleet: mapped });
      }

      // 6. Emit one-time notification when an unrevealed stealth fleet reaches orbit on-chain
      if (mapped.isStealth && !mapped.revealed && mapped.arriveLedger <= this.ledger && !mapped.readyNotified) {
        mapped.readyNotified = true;
        this.events.push({
          type: 'stealth_ready',
          fleetId: mapped.id,
          planetId: mapped.toPlanet,
          owner: mapped.owner,
          faction: mapped.faction,
        });
      }

      return mapped;
    });

    this.hasChainBaseline = true;

    // Defensively resolve any overdue non-stealth fleets without touching unrevealed stealth fleets
    if (this.fleets.some((f) => !f.isStealth && f.arriveLedger <= this.ledger)) {
      this.resolveArrivalsAt(this.ledger, false);
    }
  }
}
