import {
  BIOMES,
  DEFAULT_LEDGER_SECONDS,
  DIFFICULTIES,
  FACTIONS,
  RELIC_HOLD_LEDGERS,
  SUPREMACY_RATIO,
  upgradeCost,
  type FactionId,
  type UpgradeKind,
} from './defs';
import {
  buildGalaxy,
  calcTravelLedgers,
  effectiveDefense,
  type PlanetBlueprint,
} from './galaxy';
import { rng } from './rng';

export interface CommanderState {
  address: string;
  name: string;
  faction: FactionId;
  alloy: number;
  crystal: number;
  flux: number;
  isBot: boolean;
  joinedLedger: number;
  planetsCaptured: number;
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
  lastLedger: number;
  contestedLedger: number;
}

export interface FleetSim {
  id: number;
  owner: string;
  faction: FactionId;
  fromPlanet: number;
  toPlanet: number;
  ships: number;
  startLedger: number;
  arriveLedger: number;
  txHash?: string;
}

export type SimEvent =
  | { type: 'ledger'; ledger: number }
  | { type: 'dispatch'; fleet: FleetSim }
  | { type: 'reinforce'; planetId: number; faction: FactionId; ships: number; total: number }
  | {
      type: 'battle';
      planetId: number;
      attackerFaction: FactionId;
      defenderFaction: FactionId;
      captured: boolean;
      attackers: number;
      survivors: number;
      ledger: number;
    }
  | { type: 'upgrade'; planetId: number; faction: FactionId; kind: UpgradeKind; level: number }
  | { type: 'win'; faction: FactionId; reason: 'supremacy' | 'relics'; ledger: number };

export interface GalaxyWireSnapshot {
  seed: number;
  ledger: number;
  subLedger: number;
  winner: FactionId;
  winReason: 'supremacy' | 'relics' | '';
  relicHolder: FactionId;
  relicHoldLedgers: number;
  commanders: CommanderState[];
  planets: Omit<PlanetSim, 'def'>[];
  fleets: FleetSim[];
}

export class Sim {
  readonly blueprints: PlanetBlueprint[];
  planets: PlanetSim[] = [];
  fleets: FleetSim[] = [];
  commanders = new Map<string, CommanderState>();
  events: SimEvent[] = [];

  ledger: number;
  subLedger = 0; // Smooth [0..1) visual interpolation between Stellar blocks
  ledgerSeconds = DEFAULT_LEDGER_SECONDS;
  nextFleetId = 1;
  difficulty = 1;

  winner: FactionId = 0;
  winReason: 'supremacy' | 'relics' | '' = '';
  relicHolder: FactionId = 0;
  relicHoldLedgers = 0;

  private rand: () => number;

  constructor(
    public seed = 2026,
    startLedger = 1_845_000,
    difficulty = 1,
  ) {
    this.ledger = startLedger;
    this.difficulty = Math.max(0, Math.min(2, difficulty));
    this.rand = rng(seed ^ 0x9e3779b9);
    this.blueprints = buildGalaxy(seed);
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
      lastLedger: startLedger,
      contestedLedger: -99,
    }));
  }

  /** Continuous ledger time used by Three.js to animate fleets smoothly across space. */
  get smoothLedger(): number {
    return this.ledger + Math.max(0, Math.min(0.995, this.subLedger));
  }

  fleetProgress(f: FleetSim): number {
    const span = Math.max(1, f.arriveLedger - f.startLedger);
    return Math.max(0, Math.min(1, (this.smoothLedger - f.startLedger) / span));
  }

  planetCap(p: PlanetSim): number {
    return 120 + p.shipyard * 45;
  }

  planetRates(p: PlanetSim): { alloy: number; crystal: number; flux: number; shipsPerLedger: number } {
    const b = BIOMES[p.def.biome];
    const extBonus = 1 + p.extractor * 0.45;
    const fluxBonus = 1 + p.extractor * 0.25;
    return {
      alloy: Math.floor(b.alloy * extBonus),
      crystal: Math.floor(b.crystal * extBonus),
      flux: Math.floor(b.flux * fluxBonus),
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

  /** Register a human or AI commander on an outer-ring homeworld. */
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
    home.ships = 28 + diffBonus;
    home.extractor = 1;
    home.shipyard = 1;
    home.lastLedger = this.ledger;

    const cmd: CommanderState = {
      address,
      name: name || FACTIONS[faction].short,
      faction,
      alloy: 120 + diffBonus * 5,
      crystal: 90 + diffBonus * 4,
      flux: 25,
      isBot,
      joinedLedger: this.ledger,
      planetsCaptured: 1,
      shipsLaunched: 0,
    };
    this.commanders.set(address, cmd);
    return cmd;
  }

  /** Populate vacant empire slots with AI commanders so solo & 2-player wars stay lively. */
  populateBots(maxEmpires = 4): void {
    const usedFactions = new Set<FactionId>();
    for (const c of this.commanders.values()) usedFactions.add(c.faction);

    const botNames: Record<number, string> = {
      1: 'AI Admiral Vega',
      2: 'AI Archon Kael',
      3: 'AI Corsair Nyx',
      4: 'AI Oracle Sol',
    };

    for (let f = 1 as FactionId; f <= 4 && this.commanders.size < maxEmpires; f = (f + 1) as FactionId) {
      if (usedFactions.has(f)) continue;
      this.joinCommander(`BOT_${FACTIONS[f].short.toUpperCase()}`, botNames[f], f, true);
    }
  }

  /** Advance visual sub-ledger clock; returns true when local clock crosses a ledger boundary. */
  stepWallClock(dtSeconds: number, autoAdvanceLedger: boolean): boolean {
    if (this.winner !== 0) return false;
    this.subLedger += dtSeconds / Math.max(0.5, this.ledgerSeconds);
    if (autoAdvanceLedger && this.subLedger >= 1) {
      const steps = Math.min(4, Math.floor(this.subLedger));
      this.subLedger -= steps;
      this.advanceToLedger(this.ledger + steps, true);
      return true;
    }
    if (!autoAdvanceLedger && this.subLedger > 0.98) {
      // Hold at 98% until Stellar Testnet RPC confirms the next block sequence
      this.subLedger = 0.98;
    }
    return false;
  }

  /** Deterministically advance simulation state to a new Stellar ledger sequence number. */
  advanceToLedger(targetLedger: number, runBots = true): void {
    if (targetLedger <= this.ledger) return;
    // Cap catch-up jump if joining a live Testnet block thousands of ledgers ahead
    if (targetLedger - this.ledger > 25) {
      const delta = targetLedger;
      this.rebaseLedger(delta);
      return;
    }

    while (this.ledger < targetLedger) {
      this.ledger += 1;
      this.subLedger = 0;

      // 1. Settle all controlled planets for this ledger
      for (const p of this.planets) {
        this.settlePlanet(p, this.ledger);
      }

      // 2. Resolve arriving fleets at this exact ledger
      this.resolveArrivalsAt(this.ledger);

      // 3. Evaluate victory conditions
      if (this.winner === 0) {
        this.checkVictory();
      }

      // 4. Let AI commanders issue ledger-stamped orders
      if (runBots && this.winner === 0) {
        this.stepBots();
      }

      this.events.push({ type: 'ledger', ledger: this.ledger });
    }
  }

  /** Rebase internal ledger timestamps cleanly when syncing to Stellar Testnet's live block height. */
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
    for (const c of this.commanders.values()) {
      c.joinedLedger += shift;
    }
  }

  settlePlanet(p: PlanetSim, nowLedger = this.ledger): void {
    if (nowLedger <= p.lastLedger) return;
    const elapsed = nowLedger - p.lastLedger;
    p.lastLedger = nowLedger;
    if (!p.owner) return;

    const cmd = this.commanders.get(p.owner);
    const b = BIOMES[p.def.biome];
    const extBonus = 100 + p.extractor * 45;
    const fluxBonus = 100 + p.extractor * 25;

    if (cmd) {
      cmd.alloy += Math.floor((b.alloy * extBonus * elapsed) / 100);
      cmd.crystal += Math.floor((b.crystal * extBonus * elapsed) / 100);
      cmd.flux += Math.floor((b.flux * fluxBonus * elapsed) / 100);
    }

    const shipGain = Math.floor(((b.shipsPer2L + p.shipyard * 2) * elapsed) / 2);
    // On single-ledger step, handle odd half-ship production smoothly on even ledgers
    const oddCarry =
      elapsed === 1 && (b.shipsPer2L + p.shipyard * 2) % 2 === 1 && nowLedger % 2 === 0 ? 1 : 0;
    const totalGain = shipGain + oddCarry;
    const cap = this.planetCap(p);
    if (p.ships < cap) {
      p.ships = Math.min(cap, p.ships + totalGain);
    }
  }

  upgradePlanet(owner: string, planetId: number, kind: UpgradeKind): string | null {
    if (this.winner !== 0) return 'Match already concluded';
    const p = this.planets[planetId];
    const cmd = this.commanders.get(owner);
    if (!p || !cmd) return 'Unknown planet or commander';
    if (p.owner !== owner) return 'You do not control this world';

    this.settlePlanet(p, this.ledger);

    const currentLvl =
      kind === 0
        ? p.extractor
        : kind === 1
          ? p.shipyard
          : kind === 2
            ? p.shield
            : kind === 3
              ? p.warpGate
              : 0;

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

    this.events.push({ type: 'upgrade', planetId: p.id, faction: p.faction, kind, level: newLvl });
    return null;
  }

  dispatchFleet(
    owner: string,
    fromId: number,
    toId: number,
    ships: number,
    txHash?: string,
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
    );

    const fleet: FleetSim = {
      id: this.nextFleetId++,
      owner,
      faction: origin.faction,
      fromPlanet: fromId,
      toPlanet: toId,
      ships: sendCount,
      startLedger: this.ledger,
      arriveLedger: this.ledger + travel,
      txHash,
    };
    this.fleets.push(fleet);
    this.events.push({ type: 'dispatch', fleet });
    return { fleet };
  }

  /** Dispatch a percentage (0.1..1.0) of available ships from one or multiple selected planets. */
  dispatchRatio(
    owner: string,
    fromIds: number[],
    toId: number,
    ratio: number,
    txHash?: string,
  ): FleetSim[] {
    const launched: FleetSim[] = [];
    const clamped = Math.max(0.1, Math.min(1, ratio));
    for (const fromId of fromIds) {
      if (fromId === toId) continue;
      const p = this.planets[fromId];
      if (!p || p.owner !== owner || p.ships <= 1) continue;
      const count = Math.max(1, Math.min(p.ships - 1, Math.round((p.ships - 1) * clamped)));
      const res = this.dispatchFleet(owner, fromId, toId, count, txHash);
      if (res.fleet) launched.push(res.fleet);
    }
    return launched;
  }

  private resolveArrivalsAt(nowLedger: number): void {
    const remaining: FleetSim[] = [];
    const arriving: FleetSim[] = [];
    for (const f of this.fleets) {
      if (f.arriveLedger <= nowLedger) arriving.push(f);
      else remaining.push(f);
    }
    this.fleets = remaining;

    arriving.sort((a, b) => a.arriveLedger - b.arriveLedger || a.id - b.id);

    for (const f of arriving) {
      const target = this.planets[f.toPlanet];
      if (!target) continue;
      this.settlePlanet(target, f.arriveLedger);

      if (target.owner === f.owner) {
        const cap = 160 + target.shipyard * 50;
        target.ships = Math.min(cap, target.ships + f.ships);
        this.events.push({
          type: 'reinforce',
          planetId: target.id,
          faction: f.faction,
          ships: f.ships,
          total: target.ships,
        });
      } else {
        const prevFaction = target.faction;
        const shieldPct = 100 + target.shield * 28 + BIOMES[target.def.biome].defenseBonus;
        const effDef = effectiveDefense(target.ships, target.shield, target.def.biome);
        target.contestedLedger = nowLedger;

        if (f.ships > effDef) {
          const survivors = Math.max(1, Math.floor(((f.ships - effDef) * 100) / shieldPct));
          target.owner = f.owner;
          target.faction = f.faction;
          target.ships = survivors;
          target.lastLedger = nowLedger;

          const atkCmd = this.commanders.get(f.owner);
          if (atkCmd) {
            atkCmd.flux += 12;
            atkCmd.planetsCaptured += 1;
          }

          this.events.push({
            type: 'battle',
            planetId: target.id,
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

    // Check Inner Pulsar Relic Ring (planets 0, 1, 2)
    const relics = this.planets.filter((p) => p.def.orbitRing === 0);
    const f0 = relics[0]?.faction ?? 0;
    if (f0 !== 0 && relics.every((r) => r.faction === f0)) {
      if (this.relicHolder === f0) {
        this.relicHoldLedgers += 1;
      } else {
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

      // 1. Economic & defensive upgrades
      for (const p of owned) {
        const incomingHostile = this.fleets
          .filter((f) => f.toPlanet === p.id && f.owner !== bot.address)
          .reduce((s, f) => s + f.ships, 0);

        if (incomingHostile > p.ships * 0.8) {
          if (bot.flux >= 30 && bot.alloy >= 20 && bot.crystal >= 20) {
            this.upgradePlanet(bot.address, p.id, 5);
          } else if (p.shield < 2 && bot.alloy >= 60 && bot.crystal >= 90) {
            this.upgradePlanet(bot.address, p.id, 2);
          } else if (bot.alloy >= 40 && bot.crystal >= 25) {
            this.upgradePlanet(bot.address, p.id, 4);
          }
          continue;
        }

        if (p.extractor < 2 && bot.alloy >= 80 && bot.crystal >= 50) {
          this.upgradePlanet(bot.address, p.id, 0);
        } else if (p.shipyard < 2 && bot.alloy >= 100 && bot.crystal >= 60) {
          this.upgradePlanet(bot.address, p.id, 1);
        } else if (p.def.orbitRing <= 1 && p.warpGate === 0 && bot.alloy >= 90 && bot.crystal >= 95 && bot.flux >= 20) {
          this.upgradePlanet(bot.address, p.id, 3);
        } else if (bot.flux >= 45 && bot.alloy >= 50 && bot.crystal >= 50 && p.ships < 70) {
          this.upgradePlanet(bot.address, p.id, 5);
        }
      }

      // 2. Fleet dispatches: reinforce threatened worlds or conquer strategic neighbors
      const ready = owned.filter((p) => p.ships >= 16).sort((a, b) => b.ships - a.ships);
      for (const src of ready.slice(0, 2)) {
        const incomingHere = this.fleets
          .filter((f) => f.toPlanet === src.id && f.owner !== bot.address)
          .reduce((s, f) => s + f.ships, 0);
        if (incomingHere > 0) continue;

        const avail = Math.floor((src.ships - 6) * 0.65);
        if (avail < 8) continue;

        // Score candidate destinations: neighbors + close worlds
        let bestTarget: PlanetSim | null = null;
        let bestScore = -1e9;

        for (const cand of this.planets) {
          if (cand.id === src.id) continue;
          const dist = Math.hypot(cand.def.x - src.def.x, cand.def.z - src.def.z);
          if (dist > 155 && !src.def.lanes.includes(cand.id)) continue;

          if (cand.owner === bot.address) {
            // Reinforce threatened friendly world
            const threat = this.fleets
              .filter((f) => f.toPlanet === cand.id && f.owner !== bot.address)
              .reduce((s, f) => s + f.ships, 0);
            if (threat > cand.ships) {
              const score = 140 - dist * 0.4;
              if (score > bestScore) {
                bestScore = score;
                bestTarget = cand;
              }
            }
            continue;
          }

          const alreadySent = this.fleets
            .filter((f) => f.toPlanet === cand.id && f.owner === bot.address)
            .reduce((s, f) => s + f.ships, 0);
          const need = effectiveDefense(cand.ships, cand.shield, cand.def.biome) - alreadySent;
          if (avail * diff.aggression < need * 1.08) continue;

          const relicBonus = cand.def.orbitRing === 0 ? 65 : 0;
          const rivalBonus = cand.owner !== null ? 28 : 16;
          const biomeVal = BIOMES[cand.def.biome].alloy + BIOMES[cand.def.biome].crystal;
          const score =
            relicBonus + rivalBonus + biomeVal * 2.2 - dist * 0.55 - need * 0.9 + (this.rand() - 0.5) * 14;
          if (score > bestScore) {
            bestScore = score;
            bestTarget = cand;
          }
        }

        if (bestTarget) {
          this.dispatchFleet(bot.address, src.id, bestTarget.id, avail);
        }
      }
    }
  }

  /** Apply authoritative on-chain Soroban GalaxySnapshot onto local visual simulation. */
  applyOnChainSnapshot(
    ledger: number,
    planets: {
      id: number;
      owner: string | null;
      faction: number;
      ships: number;
      extractor: number;
      shipyard: number;
      shield: number;
      warp_gate: number;
      last_ledger: number;
    }[],
    fleets: {
      id: number;
      owner: string;
      faction: number;
      from_planet: number;
      to_planet: number;
      ships: number;
      start_ledger: number;
      arrive_ledger: number;
    }[],
  ): void {
    if (ledger !== this.ledger) {
      this.ledger = ledger;
      this.subLedger = 0;
    }
    for (const op of planets) {
      const p = this.planets[op.id];
      if (!p) continue;
      p.owner = op.owner;
      p.faction = (op.faction as FactionId) || 0;
      p.ships = Number(op.ships);
      p.extractor = Number(op.extractor);
      p.shipyard = Number(op.shipyard);
      p.shield = Number(op.shield);
      p.warpGate = Number(op.warp_gate);
      p.lastLedger = Number(op.last_ledger);
    }
    this.fleets = fleets.map((f) => ({
      id: Number(f.id),
      owner: f.owner,
      faction: (f.faction as FactionId) || 1,
      fromPlanet: Number(f.from_planet),
      toPlanet: Number(f.to_planet),
      ships: Number(f.ships),
      startLedger: Number(f.start_ledger),
      arriveLedger: Number(f.arrive_ledger),
    }));
  }

  snapshot(): GalaxyWireSnapshot {
    return {
      seed: this.seed,
      ledger: this.ledger,
      subLedger: Math.round(this.subLedger * 1000) / 1000,
      winner: this.winner,
      winReason: this.winReason,
      relicHolder: this.relicHolder,
      relicHoldLedgers: this.relicHoldLedgers,
      commanders: [...this.commanders.values()].map((c) => ({ ...c })),
      planets: this.planets.map(({ def: _def, ...rest }) => ({ ...rest })),
      fleets: this.fleets.map((f) => ({ ...f })),
    };
  }

  applyWireSnapshot(s: GalaxyWireSnapshot): void {
    this.ledger = s.ledger;
    this.subLedger = s.subLedger;
    this.winner = s.winner;
    this.winReason = s.winReason;
    this.relicHolder = s.relicHolder;
    this.relicHoldLedgers = s.relicHoldLedgers;
    this.commanders.clear();
    for (const c of s.commanders) this.commanders.set(c.address, { ...c });
    for (const sp of s.planets) {
      const p = this.planets[sp.id];
      if (p) Object.assign(p, sp);
    }
    this.fleets = s.fleets.map((f) => ({ ...f }));
  }
}
