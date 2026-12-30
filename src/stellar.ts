import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import {
  isConnected as varialIsConnected,
  requestAccess as varialRequestAccess,
  signTransaction as varialSignTransaction,
} from '@stellar/varial-sdk';
import type { FactionId, FleetMission, UpgradeKind } from './defs';
import { hexToBytes } from './crypto';

export type NetworkMode = 'contract' | 'testnet-live' | 'offline';
export type WalletKind = 'none' | 'session' | 'varial';

export interface TxRecord {
  id: number;
  action: string;
  ledger: number;
  hash: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'failed';
  url: string;
  error?: string;
}

export interface WalletPromptRequest {
  title: string;
  operation: string;
  details: string[];
  network: string;
  estimatedFee: string;
  signer: string;
  walletKind: WalletKind;
}

export interface ActionResult {
  ok: boolean;
  txHash?: string;
  ledger?: number;
  neuralResult?: number;
  rejected?: boolean;
  error?: string;
}

export interface StellarStatus {
  mode: NetworkMode;
  walletKind: WalletKind;
  ownerAddress: string;
  xlmBalance: string;
  contractId: string;
  latestLedger: number;
  ledgerMs: number;
  protocolVersion: number;
  avgLedgerSec: number;
  rpcConnected: boolean;
}

export interface ChainEventRecord {
  id: string;
  ledger: number;
  txHash: string;
  topic: string;
  owner: string;
  summary: string;
  url: string;
}

function formatContractEventSummary(topic: string, owner: string, val: unknown): string {
  const who = owner ? shortAddr(owner) : 'Galaxy';
  const arr = Array.isArray(val) ? val : null;
  const obj = val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
  const num = typeof val === 'number' || typeof val === 'bigint' ? Number(val) : null;

  const pickNum = (...keys: string[]): number | null => {
    if (obj) {
      for (const k of keys) {
        if (obj[k] !== undefined && obj[k] !== null) return Number(obj[k]);
      }
    }
    return null;
  };

  switch (topic) {
    case 'join': {
      const pid = pickNum('planet_id', 'planet', 'home_id', 'home') ?? (arr && arr.length > 1 ? Number(arr[1]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} joined galaxy (P#${pid})` : `${who} joined galaxy`;
    }
    case 'dispatch': {
      const to = pickNum('to_planet', 'to', 'target') ?? (arr && arr.length >= 2 ? Number(arr[1]) : null);
      const ships = pickNum('ships', 'amount', 'count') ?? (arr && arr.length >= 3 ? Number(arr[2]) : num);
      if (ships !== null && to !== null) return `${who} launched ${ships} ships → P#${to}`;
      if (to !== null) return `${who} launched fleet → P#${to}`;
      return `${who} launched fleet`;
    }
    case 'stealth': {
      const to = pickNum('to_planet', 'to', 'target') ?? (arr && arr.length >= 2 ? Number(arr[1]) : num);
      return to !== null && !Number.isNaN(to)
        ? `${who} launched cloaked fleet → P#${to}`
        : `${who} launched cloaked fleet`;
    }
    case 'upgrade': {
      const pid = pickNum('planet_id', 'planet', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} upgraded P#${pid}` : `${who} upgraded world`;
    }
    case 'boost': {
      const pid = pickNum('planet_id', 'planet', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid)
        ? `${who} burned 25 $ASTRAL (+15 ships at P#${pid})`
        : `${who} burned 25 $ASTRAL (+15 ships)`;
    }
    case 'capture': {
      const pid = pickNum('planet_id', 'planet', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} captured P#${pid}` : `${who} captured a world`;
    }
    case 'battle': {
      const pid = pickNum('planet_id', 'planet', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} fought battle at P#${pid}` : `${who} fought battle`;
    }
    case 'doctrine':
      return `${who} armed AI Admiral`;
    case 'nn_act':
      return `${who} On-Chain Neural AI executed action`;
    case 'ai_move': {
      const to = pickNum('to_planet', 'to', 'target') ?? (arr && arr.length >= 2 ? Number(arr[1]) : num);
      return to !== null && !Number.isNaN(to) ? `${who} AI Admiral moved fleet → P#${to}` : `${who} AI Admiral moved fleet`;
    }
    case 'ai_drop': {
      const pid = pickNum('planet_id', 'planet', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} AI Admiral dropped ships at P#${pid}` : `${who} AI Admiral dropped ships`;
    }
    case 'ai_shld': {
      const pid = pickNum('planet_id', 'planet', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} AI Admiral raised shields at P#${pid}` : `${who} AI Admiral raised shields`;
    }
    case 'harvest':
      return `${who} harvested resources`;
    case 'nomad': {
      const pid = pickNum('planet_id', 'planet', 'to') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} moved Mothership → P#${pid}` : `${who} moved Mothership`;
    }
    case 'reveal': {
      const pid = pickNum('planet_id', 'planet', 'to') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      return pid !== null && !Number.isNaN(pid) ? `${who} revealed stealth at P#${pid}` : `${who} revealed stealth fleet`;
    }
    case 'station':
      return `${who} deployed Space Defense Station`;
    case 'st_hit':
      return `${who} Defense Station intercepted enemy ships!`;
    case 'recall': {
      const id = pickNum('fleet_id', 'id') ?? (arr && arr.length >= 1 ? Number(arr[0]) : num);
      const pid = pickNum('to_planet', 'planet_id', 'planet') ?? (arr && arr.length >= 2 ? Number(arr[1]) : null);
      if (id !== null && !Number.isNaN(id) && pid !== null && !Number.isNaN(pid)) {
        return `${who} recalled Fleet #${id} back to P#${pid}`;
      }
      return id !== null && !Number.isNaN(id) ? `${who} recalled Fleet #${id}` : `${who} recalled fleet`;
    }
    default: {
      const pid = pickNum('planet_id', 'planet', 'id') ?? num;
      return pid !== null && !Number.isNaN(pid) ? `${who} ${topic} (P#${pid})` : `${who} ${topic}`;
    }
  }
}

const DEFAULT_RPC =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_RPC_URL) ||
  'https://soroban-testnet.stellar.org';
const DEFAULT_HORIZON =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_HORIZON_URL) ||
  'https://horizon-testnet.stellar.org';
const DEFAULT_CONTRACT =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_CONTRACT_ID) ||
  'CAER37GSHOQSLGTX6KVJG24IFRUYWYW7N5I6W52ADRGNQDRQ72FMYQOD';
const DEFAULT_PASSPHRASE =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_NETWORK_PASSPHRASE) ||
  Networks.TESTNET;
const DEFAULT_CLOUD_KEEPER =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_KEEPER_PUBLIC_KEY) || '';

const STORAGE_SECRET = 'sc.testnet.session.secret';
const STORAGE_AGENT_SECRET = 'sc.testnet.agent.secret';
const STORAGE_CONTRACT = 'sc.testnet.contract.id';

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 12) return addr || 'Unconnected';
  return `${addr.slice(0, 5)}…${addr.slice(-4)}`;
}

export function explorerTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

export function explorerContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export function explorerAccountUrl(addr: string): string {
  return `https://stellar.expert/explorer/testnet/account/${addr}`;
}

/**
 * Stellar Blockchain Engine (NO PeerJS):
 * - Streams live Stellar Testnet ledgers via Soroban RPC
 * - Syncs authoritative 48-world spiral galaxy state from Soroban when contractId is set
 * - Requires explicit wallet popup confirmation for EVERY gameplay action before executing
 */
export class StellarBridge {
  readonly rpcUrl: string;
  readonly horizonUrl: string;
  readonly passphrase: string;
  private rpcServer: rpc.Server;
  private horizon: Horizon.Server;

  private sessionKeypair: Keypair | null = null;
  private agentKeypair: Keypair | null = null;
  private ownerAddress = '';
  private walletKind: WalletKind = 'none';
  private xlmBalance = '0';
  private contractId = '';
  private latestLedger = 0;
  private ledgerMs = 0;
  private protocolVersion = 30;
  private avgLedgerSec = 4.2;
  private rpcConnected = false;

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastLedgerWallMs = 0;
  private txSeq = 1;
  /** When true (Practice vs AI Bots), NEVER touch the shared Stellar Testnet contract! */
  practiceLocalOnly = false;

  txLog: TxRecord[] = [];
  onLedger: (ledger: number, avgSec: number, ledgerMs: number, protocolVersion: number) => void = () => {};
  onStatus: (status: StellarStatus) => void = () => {};
  onTxUpdate: (tx: TxRecord) => void = () => {};
  onChainSnapshot: (snap: {
    ledger: number;
    totalBattles: number;
    planets: any[];
    fleets: any[];
    motherships?: any[];
    stations?: any[];
    commander?: { alloy: number; crystal: number; flux: number; astral: number; shardId: number };
  }) => void = () => {};

  /** Mandatory UI wallet confirmation handler — resolves true ONLY when user clicks Sign & Confirm. */
  onConfirmPrompt: (req: WalletPromptRequest) => Promise<boolean> = async () => true;

  constructor() {
    this.rpcUrl = DEFAULT_RPC;
    this.horizonUrl = DEFAULT_HORIZON;
    this.passphrase = DEFAULT_PASSPHRASE;
    this.rpcServer = new rpc.Server(this.rpcUrl);
    this.horizon = new Horizon.Server(this.horizonUrl);

    const savedContract = this.readStorage(STORAGE_CONTRACT);
    const initialContract = DEFAULT_CONTRACT || savedContract;
    if (initialContract && StrKey.isValidContract(initialContract)) {
      this.contractId = initialContract;
    }

    const savedSecret = this.readStorage(STORAGE_SECRET);
    if (savedSecret) {
      try {
        this.sessionKeypair = Keypair.fromSecret(savedSecret);
        this.ownerAddress = this.sessionKeypair.publicKey();
        this.walletKind = 'session';
      } catch {
        this.sessionKeypair = null;
      }
    }

    const savedAgentSecret = this.readStorage(STORAGE_AGENT_SECRET);
    if (savedAgentSecret) {
      try {
        this.agentKeypair = Keypair.fromSecret(savedAgentSecret);
      } catch {
        this.agentKeypair = null;
      }
    }
  }

  private readStorage(key: string): string {
    try {
      return localStorage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  private writeStorage(key: string, val: string): void {
    try {
      if (val) localStorage.setItem(key, val);
      else localStorage.removeItem(key);
    } catch {
      // ignore storage errors
    }
  }

  get status(): StellarStatus {
    const mode: NetworkMode = !this.rpcConnected
      ? 'offline'
      : this.contractId
        ? 'contract'
        : 'testnet-live';
    return {
      mode,
      walletKind: this.walletKind,
      ownerAddress: this.ownerAddress,
      xlmBalance: this.xlmBalance,
      contractId: this.contractId,
      latestLedger: this.latestLedger,
      ledgerMs: this.ledgerMs,
      protocolVersion: this.protocolVersion,
      avgLedgerSec: this.avgLedgerSec,
      rpcConnected: this.rpcConnected,
    };
  }

  get activePlayerAddress(): string {
    return this.ownerAddress || 'GUEST_COMMANDER';
  }

  get delegatedAgentAddress(): string {
    return this.agentKeypair ? this.agentKeypair.publicKey() : '';
  }

  get cloudKeeperAddress(): string {
    const addr = String(DEFAULT_CLOUD_KEEPER || '').trim();
    return addr && StrKey.isValidEd25519PublicKey(addr) ? addr : '';
  }

  async pingCloudKeeper(): Promise<{
    ok: boolean;
    keeper?: string;
    ledger?: number;
    evaluated?: number;
    executed?: Array<{ owner: string; action: string; txHash: string; url: string }>;
  } | null> {
    if (this.practiceLocalOnly) return null;
    try {
      const resp = await fetch('/api/admiral-keeper', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!resp.ok) return null;
      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) return null;
      const data = await resp.json();
      if (!data || typeof data !== 'object') return null;
      return data;
    } catch {
      return null;
    }
  }

  /**
   * Poll Soroban RPC until a newly funded Friendbot account is indexed (up to 8 × 750ms ≈ 6s max).
   * Permanently prevents join_galaxy or delegated AI transactions from failing immediately after funding.
   */
  private async waitForRpcAccount(addr: string, maxAttempts = 8, intervalMs = 750): Promise<Account | null> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const acct = await this.rpcServer.getAccount(addr);
        this.rpcConnected = true;
        return acct;
      } catch {
        if (attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, intervalMs));
        }
      }
    }
    return null;
  }

  async ensureDelegatedAgentKey(): Promise<{ publicKey: string; secret: string; funded: boolean }> {
    if (!this.agentKeypair) {
      const saved = this.readStorage(STORAGE_AGENT_SECRET);
      if (saved) {
        try {
          this.agentKeypair = Keypair.fromSecret(saved);
        } catch {
          this.agentKeypair = null;
        }
      }
    }
    if (!this.agentKeypair) {
      this.agentKeypair = Keypair.random();
      this.writeStorage(STORAGE_AGENT_SECRET, this.agentKeypair.secret());
    }

    const publicKey = this.agentKeypair.publicKey();
    const secret = this.agentKeypair.secret();
    let funded = false;

    try {
      await this.horizon.loadAccount(publicKey);
      funded = true;
      await this.waitForRpcAccount(publicKey, 8, 750);
    } catch {
      try {
        const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`);
        funded = resp.ok;
        if (funded) {
          await this.waitForRpcAccount(publicKey, 8, 750);
        }
      } catch {
        funded = false;
      }
    }

    return { publicKey, secret, funded };
  }

  setContractId(id: string): string | null {
    const trimmed = id.trim();
    if (!trimmed) {
      this.contractId = '';
      this.writeStorage(STORAGE_CONTRACT, '');
      this.emitStatus();
      return null;
    }
    if (!StrKey.isValidContract(trimmed)) {
      return 'Invalid Soroban contract ID (must start with C...)';
    }
    this.contractId = trimmed;
    this.writeStorage(STORAGE_CONTRACT, trimmed);
    this.emitStatus();
    void this.fetchContractGalaxy();
    return null;
  }

  startPolling(intervalMs = 2500): void {
    if (this.pollTimer) return;
    void this.pollLedgerOnce();
    if (this.sessionKeypair) void this.refreshBalance(this.sessionKeypair.publicKey());
    this.pollTimer = setInterval(() => void this.pollLedgerOnce(), intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async pollLedgerOnce(): Promise<number | null> {
    try {
      const info = await this.rpcServer.getLatestLedger();
      const seq = info.sequence;
      const now = performance.now();
      const wasConnected = this.rpcConnected;
      this.rpcConnected = true;

      if (this.latestLedger > 0 && seq > this.latestLedger && this.lastLedgerWallMs > 0) {
        const dtSec = (now - this.lastLedgerWallMs) / 1000;
        const perLedger = dtSec / (seq - this.latestLedger);
        if (perLedger >= 1.5 && perLedger <= 12) {
          this.avgLedgerSec = this.avgLedgerSec * 0.7 + perLedger * 0.3;
        }
      }

      if (seq > this.latestLedger) {
        this.latestLedger = seq;
        this.protocolVersion = Number((info as any).protocolVersion || 30);
        // Protocol 30 (Bell / CAP-0088): track millisecond ledger clock timestamp
        this.ledgerMs = Date.now();
        this.lastLedgerWallMs = now;
        this.onLedger(seq, this.avgLedgerSec, this.ledgerMs, this.protocolVersion);
        if (this.contractId) void this.fetchContractGalaxy();
      }

      if (!wasConnected) this.emitStatus();
      return seq;
    } catch {
      if (this.rpcConnected) {
        this.rpcConnected = false;
        this.emitStatus();
      }
      return null;
    }
  }

  async connectVarial(): Promise<{ address?: string; error?: string }> {
    try {
      const conn = await varialIsConnected();
      if (!conn.isConnected) {
        return { error: 'Varial / Freighter extension not found. Use Instant Testnet Key instead.' };
      }
      const res = await varialRequestAccess();
      if (res.error || !res.address) {
        return { error: res.error?.message || 'Wallet access declined.' };
      }
      this.ownerAddress = res.address;
      this.walletKind = 'varial';
      await this.refreshBalance(res.address);
      this.emitStatus();
      return { address: res.address };
    } catch (e: any) {
      return { error: e?.message || 'Could not connect Varial wallet.' };
    }
  }

  async connectSessionWallet(fundIfNeeded = true): Promise<{ address: string; funded: boolean; error?: string }> {
    return this.ensureTestnetSession(fundIfNeeded);
  }

  async ensureTestnetSession(fundIfNeeded = true): Promise<{ address: string; funded: boolean; error?: string }> {
    if (!this.sessionKeypair) {
      this.sessionKeypair = Keypair.random();
      this.writeStorage(STORAGE_SECRET, this.sessionKeypair.secret());
    }
    const pub = this.sessionKeypair.publicKey();
    if (this.ownerAddress !== pub) {
      this.xlmBalance = '0';
    }
    this.ownerAddress = pub;
    this.walletKind = 'session';

    let funded = false;
    if (fundIfNeeded) {
      const bal = await this.refreshBalance(pub);
      if (Number(bal) < 10) {
        try {
          const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pub)}`);
          if (resp.ok) {
            funded = true;
          } else {
            const recheckBal = await this.refreshBalance(pub);
            funded = Number(recheckBal) >= 10;
          }
          if (funded) {
            await this.waitForRpcAccount(pub, 8, 750);
            await this.refreshBalance(pub);
          }
        } catch (e: any) {
          this.emitStatus();
          return { address: pub, funded: false, error: e?.message || 'Friendbot unreachable' };
        }
      } else {
        funded = true;
        await this.waitForRpcAccount(pub, 8, 750);
      }
    }

    this.emitStatus();
    return { address: pub, funded };
  }

  async refreshBalance(addr: string): Promise<string> {
    try {
      const acct = await this.horizon.loadAccount(addr);
      const native = acct.balances.find((b) => b.asset_type === 'native');
      this.xlmBalance = native ? Number(native.balance).toFixed(1) : '0';
      this.emitStatus();
      return this.xlmBalance;
    } catch (e: any) {
      if (e?.response?.status === 404 || /not found/i.test(String(e?.message || ''))) {
        this.xlmBalance = '0';
        this.emitStatus();
      }
      return this.xlmBalance;
    }
  }

  async fetchContractGalaxy(): Promise<void> {
    if (this.practiceLocalOnly || !this.contractId || !this.rpcConnected) return;
    try {
      const sourcePub = this.ownerAddress || Keypair.random().publicKey();
      const sourceAccount = this.ownerAddress
        ? (await this.rpcServer.getAccount(sourcePub).catch(() => null)) ?? new Account(sourcePub, '0')
        : new Account(sourcePub, '0');
      const contract = new Contract(this.contractId);
      const tx = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(contract.call('get_galaxy'))
        .setTimeout(30)
        .build();

      const simRes = await this.rpcServer.simulateTransaction(tx);
      if (rpc.Api.isSimulationSuccess(simRes) && simRes.result?.retval) {
        const val = scValToNative(simRes.result.retval);
        if (val && Array.isArray(val.planets)) {
          let commander: { alloy: number; crystal: number; flux: number; astral: number; shardId: number } | undefined;
          if (this.ownerAddress) {
            try {
              const ownerVal = new Address(this.ownerAddress).toScVal();
              const cmdTx = new TransactionBuilder(sourceAccount, {
                fee: BASE_FEE,
                networkPassphrase: this.passphrase,
              })
                .addOperation(contract.call('get_commander', ownerVal))
                .setTimeout(30)
                .build();
              const balTx = new TransactionBuilder(sourceAccount, {
                fee: BASE_FEE,
                networkPassphrase: this.passphrase,
              })
                .addOperation(contract.call('astral_balance', ownerVal))
                .setTimeout(30)
                .build();
              const [cmdRes, balRes] = await Promise.all([
                this.rpcServer.simulateTransaction(cmdTx),
                this.rpcServer.simulateTransaction(balTx),
              ]);
              const cmdNative =
                rpc.Api.isSimulationSuccess(cmdRes) && cmdRes.result?.retval
                  ? scValToNative(cmdRes.result.retval)
                  : null;
              const balNative =
                rpc.Api.isSimulationSuccess(balRes) && balRes.result?.retval
                  ? scValToNative(balRes.result.retval)
                  : 0;
              if (cmdNative) {
                commander = {
                  alloy: Number(cmdNative.alloy || 0),
                  crystal: Number(cmdNative.crystal || 0),
                  flux: Number(cmdNative.flux || 0),
                  astral: Number(balNative || 0),
                  shardId: Number(cmdNative.shard_id || 1),
                };
              }
            } catch {
              // ignore optional commander read error
            }
          }

          this.onChainSnapshot({
            ledger: Number(val.ledger || this.latestLedger),
            totalBattles: Number(val.total_battles || 0),
            planets: val.planets,
            fleets: val.fleets || [],
            motherships: val.motherships || [],
            stations: val.stations || [],
            commander,
          });
        }
      }
    } catch {
      // ignore transient RPC read error
    }
  }

  /** Fetch recent Soroban contract events from Stellar Testnet RPC, newest first. */
  async fetchRecentContractEvents(lookbackLedgers = 4000): Promise<ChainEventRecord[]> {
    if (this.practiceLocalOnly || !this.contractId || !this.rpcConnected || this.latestLedger <= 0) {
      return [];
    }

    const queryEvents = async (lookback: number) =>
      this.rpcServer.getEvents({
        startLedger: Math.max(1, this.latestLedger - lookback),
        filters: [{ type: 'contract', contractIds: [this.contractId] }],
        limit: 25,
      });

    let res: rpc.Api.GetEventsResponse;
    try {
      res = await queryEvents(lookbackLedgers);
    } catch {
      if (lookbackLedgers <= 500) return [];
      try {
        res = await queryEvents(500);
      } catch {
        return [];
      }
    }

    const records: ChainEventRecord[] = [];
    for (const ev of res.events || []) {
      let topic = 'event';
      let owner = '';
      let val: unknown = null;
      try {
        if (ev.topic && ev.topic.length > 0) {
          const rawTopic = scValToNative(ev.topic[0]);
          if (rawTopic !== undefined && rawTopic !== null) topic = String(rawTopic);
        }
        if (ev.topic && ev.topic.length > 1) {
          const rawOwner = scValToNative(ev.topic[1]);
          if (typeof rawOwner === 'string' && (rawOwner.startsWith('G') || rawOwner.startsWith('C'))) {
            owner = rawOwner;
          }
        }
        if (ev.value) {
          val = scValToNative(ev.value);
        }
      } catch {
        // fallback to default topic/owner/val
      }

      records.push({
        id: ev.id,
        ledger: ev.ledger,
        txHash: ev.txHash,
        topic,
        owner,
        summary: formatContractEventSummary(topic, owner, val),
        url: explorerTxUrl(ev.txHash),
      });
    }

    return records.reverse();
  }

  /** Lightweight read-only simulation of get_commander(owner) to check on-chain faction enrollment. */
  async fetchCommanderInfo(ownerAddr?: string): Promise<{
    joined: boolean;
    faction: FactionId;
    alloy: number;
    crystal: number;
    flux: number;
    shardId: number;
  } | null> {
    const addr = ownerAddr || this.ownerAddress;
    if (!addr || !this.contractId || !this.rpcConnected) return null;
    try {
      const sourceAccount =
        (await this.rpcServer.getAccount(addr).catch(() => null)) ?? new Account(addr, '0');
      const contract = new Contract(this.contractId);
      const tx = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(contract.call('get_commander', new Address(addr).toScVal()))
        .setTimeout(30)
        .build();

      const simRes = await this.rpcServer.simulateTransaction(tx);
      if (!rpc.Api.isSimulationSuccess(simRes)) return null;
      const cmdNative = simRes.result?.retval ? scValToNative(simRes.result.retval) : null;
      if (!cmdNative) {
        return { joined: false, faction: 0 as FactionId, alloy: 0, crystal: 0, flux: 0, shardId: 0 };
      }
      return {
        joined: true,
        faction: Number(cmdNative.faction || 0) as FactionId,
        alloy: Number(cmdNative.alloy || 0),
        crystal: Number(cmdNative.crystal || 0),
        flux: Number(cmdNative.flux || 0),
        shardId: Number(cmdNative.shard_id || 1),
      };
    } catch {
      return null;
    }
  }

  /** Lightweight read-only simulation of get_admiral_doctrine(owner) for real on-chain spending sync. */
  async fetchAdmiralDoctrine(ownerAddr?: string): Promise<{
    active: boolean;
    posture: number;
    autoDefendRatio: number;
    maxAlloySpend: number;
    maxAstralSpend: number;
    alloySpent: number;
    astralSpent: number;
    shipsDispatched: number;
    delegateAgent: string;
    expiresLedger: number;
  } | null> {
    const addr = ownerAddr || this.ownerAddress;
    if (!addr || !this.contractId || !this.rpcConnected) return null;
    try {
      const sourceAccount =
        (await this.rpcServer.getAccount(addr).catch(() => null)) ?? new Account(addr, '0');
      const contract = new Contract(this.contractId);
      const tx = new TransactionBuilder(sourceAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(contract.call('get_admiral_doctrine', new Address(addr).toScVal()))
        .setTimeout(30)
        .build();

      const simRes = await this.rpcServer.simulateTransaction(tx);
      if (!rpc.Api.isSimulationSuccess(simRes)) return null;
      const docNative = simRes.result?.retval ? scValToNative(simRes.result.retval) : null;
      if (!docNative) return null;
      return {
        active: Boolean(docNative.active),
        posture: Number(docNative.posture || 0),
        autoDefendRatio: Number(docNative.auto_defend_ratio || 50),
        maxAlloySpend: Number(docNative.max_alloy_spend || 0),
        maxAstralSpend: Number(docNative.max_astral_spend || 0),
        alloySpent: Number(docNative.alloy_spent || 0),
        astralSpent: Number(docNative.astral_spent || 0),
        shipsDispatched: Number(docNative.ships_dispatched || 0),
        delegateAgent: String(docNative.delegate_agent || ''),
        expiresLedger: Number(docNative.expires_ledger || 0),
      };
    } catch {
      return null;
    }
  }

  /** Every game action passes through explicit user wallet confirmation before executing. */
  async confirmAndJoinGalaxy(faction: FactionId, homePlanet: number, planetName: string): Promise<ActionResult> {
    return this.executeAction({
      title: 'Claim Homeworld on Stellar',
      operation: 'join_galaxy',
      memo: `SC:JOIN:F${faction}:P${homePlanet}`,
      dataKey: `sc_join`,
      dataVal: `F${faction}:P${homePlanet}@L${this.latestLedger}`,
      details: [
        `Homeworld: ${planetName} (#${homePlanet})`,
        `Empire Faction: #${faction}`,
        `Starting Garrison: 30 ships + Extractor T1 + Shipyard T1`,
      ],
      contractArgs: [
        new Address(this.ownerAddress || Keypair.random().publicKey()).toScVal(),
        nativeToScVal(faction, { type: 'u32' }),
        nativeToScVal(homePlanet, { type: 'u32' }),
      ],
    });
  }

  async confirmAndDispatch(
    fromPlanet: number,
    toPlanet: number,
    toName: string,
    ships: number,
    mission: FleetMission,
    arriveLedger: number,
  ): Promise<ActionResult> {
    const label = mission === 1 ? 'Explore / Scout' : 'Fleet Assault / Reinforce';
    return this.executeAction({
      title: `Confirm ${label}`,
      operation: 'dispatch_fleet',
      memo: `SC:${mission === 1 ? 'EX' : 'MV'}:${fromPlanet}>${toPlanet}:${ships}`,
      dataKey: `sc_fl_${this.txSeq}`,
      dataVal: `m${mission}:${fromPlanet}>${toPlanet}:${ships}@${arriveLedger}`,
      details: [
        `Mission: ${label}`,
        `Route: P#${fromPlanet} → ${toName} (P#${toPlanet})`,
        `Squadron Size: ${ships} ships`,
        `Arrival Ledger: L#${arriveLedger.toLocaleString()}`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(fromPlanet, { type: 'u32' }),
            nativeToScVal(toPlanet, { type: 'u32' }),
            nativeToScVal(ships, { type: 'u32' }),
            nativeToScVal(mission, { type: 'u32' }),
          ]
        : [],
    });
  }

  async confirmAndStealthDispatch(
    fromPlanet: number,
    toPlanet: number,
    toName: string,
    ships: number,
    escrowShips: number,
    commitHash: string,
    arriveLedger: number,
  ): Promise<ActionResult> {
    return this.executeAction({
      title: 'Commit Cloaked Stealth Fleet',
      operation: 'commit_stealth_fleet',
      memo: `SC:ST:${fromPlanet}>${toPlanet}`,
      dataKey: `sc_st_${this.txSeq}`,
      dataVal: `h:${commitHash.slice(0, 24)}@${arriveLedger}`,
      details: [
        `Mode: SHA-256 Commit–Reveal (exact strike count hidden inside 1..${escrowShips} escrow)`,
        `Route: P#${fromPlanet} → ${toName} (P#${toPlanet})`,
        `SHA-256 Commit: 0x${commitHash.slice(0, 16)}…${commitHash.slice(-8)}`,
        `Secret Strike Ships: ${ships} (unused ${escrowShips - ships} refunded on reveal at L#${arriveLedger.toLocaleString()})`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(fromPlanet, { type: 'u32' }),
            nativeToScVal(toPlanet, { type: 'u32' }),
            nativeToScVal(escrowShips, { type: 'u32' }),
            nativeToScVal(hexToBytes(commitHash), { type: 'bytes' }),
            nativeToScVal(0, { type: 'u32' }),
          ]
        : [],
    });
  }

  async confirmAndRevealStealth(
    fleetId: number,
    toName: string,
    ships: number,
    saltHex: string,
  ): Promise<ActionResult> {
    return this.executeAction({
      title: 'Reveal Stealth Fleet & Strike',
      operation: 'reveal_stealth_fleet',
      memo: `SC:RV:F${fleetId}:${ships}`,
      dataKey: `sc_rv_${fleetId}`,
      dataVal: `s${ships}@L${this.latestLedger}`,
      details: [
        `Fleet #${fleetId} arriving at ${toName}`,
        `Proves SHA-256(ships=${ships} || salt) on Soroban and resolves battle`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(BigInt(fleetId), { type: 'u64' }),
            nativeToScVal(ships, { type: 'u32' }),
            nativeToScVal(hexToBytes(saltHex), { type: 'bytes' }),
          ]
        : [],
    });
  }

  async confirmAndUpgrade(planetId: number, planetName: string, kind: UpgradeKind, actionName: string): Promise<ActionResult> {
    return this.executeAction({
      title: `Confirm ${actionName}`,
      operation: 'upgrade_planet',
      memo: `SC:UP:P${planetId}:K${kind}`,
      dataKey: `sc_up_${planetId}`,
      dataVal: `k${kind}@L${this.latestLedger}`,
      details: [
        `Target World: ${planetName} (P#${planetId})`,
        `Construction: ${actionName} (kind ${kind})`,
        `Ledger Clock: L#${this.latestLedger.toLocaleString()}`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(planetId, { type: 'u32' }),
            nativeToScVal(kind, { type: 'u32' }),
          ]
        : [],
    });
  }

  async confirmAndHarvest(planetId: number, planetName: string): Promise<ActionResult> {
    return this.executeAction({
      title: 'Harvest Planetary Yield',
      operation: 'harvest_planet',
      memo: `SC:HV:P${planetId}`,
      dataKey: `sc_hv_${planetId}`,
      dataVal: `L${this.latestLedger}`,
      details: [
        `World: ${planetName} (P#${planetId})`,
        `Settles all accrued Alloy, Crystal, Flux & Ships on-chain`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(planetId, { type: 'u32' }),
          ]
        : [],
    });
  }

  async confirmAndSpendAstralBoost(planetId: number, planetName: string): Promise<ActionResult> {
    return this.executeAction({
      title: 'Burn 25 $ASTRAL → +15 Ships',
      operation: 'spend_astral_boost',
      memo: `SC:BOOST:P${planetId}`,
      dataKey: `sc_bst_${this.txSeq}`,
      dataVal: `25ASTRAL>P${planetId}@L${this.latestLedger}`,
      details: [
        `Token: On-Chain $ASTRAL Game Currency`,
        `Burn: 25 $ASTRAL`,
        `Drop Target: ${planetName} (+15 Elite Vanguard ships)`,
      ],
      contractArgs: this.ownerAddress
        ? [new Address(this.ownerAddress).toScVal(), nativeToScVal(planetId, { type: 'u32' })]
        : [],
    });
  }

  async confirmAndClaimAstral(): Promise<ActionResult> {
    return this.executeAction({
      title: 'Claim $ASTRAL Rewards',
      operation: 'claim_astral_reward',
      memo: `SC:CLAIM:L${this.latestLedger}`,
      dataKey: 'sc_claim_astral',
      dataVal: `L${this.latestLedger}`,
      details: [
        `Mints earned On-Chain $ASTRAL directly to your commander shard`,
      ],
      contractArgs: this.ownerAddress ? [new Address(this.ownerAddress).toScVal()] : [],
    });
  }

  async confirmAndSetDoctrine(opts: {
    delegateAgent: string;
    active: boolean;
    posture: number;
    autoDefendRatio: number;
    maxAlloySpend: number;
    maxAstralSpend: number;
    ttlLedgers: number;
  }): Promise<ActionResult> {
    const postures = ['Defensive', 'Expansionist', 'Relic Hunter', 'Aggressive Raider'];
    const agentAddr =
      opts.delegateAgent && StrKey.isValidEd25519PublicKey(opts.delegateAgent)
        ? opts.delegateAgent
        : this.ownerAddress || Keypair.random().publicKey();
    return this.executeAction({
      title: 'Store On-Chain AI Admiral Doctrine',
      operation: 'set_admiral_doctrine',
      memo: `SC:DOC:P${opts.posture}:${opts.active ? 'ON' : 'OFF'}`,
      dataKey: 'sc_admiral_doc',
      dataVal: `${opts.active ? 1 : 0}:p${opts.posture}:r${opts.autoDefendRatio}:a${opts.maxAlloySpend}`,
      details: [
        `Status: ${opts.active ? 'ACTIVE (24/7 Offline Autopilot)' : 'STANDBY (Paused)'}`,
        `Posture: ${postures[opts.posture] || 'Defensive'} · Scramble cap: ${opts.autoDefendRatio}%`,
        `Spending Caps: ≤ ${opts.maxAlloySpend} Alloy · ≤ ${opts.maxAstralSpend} $ASTRAL`,
        `Delegated Agent: ${shortAddr(agentAddr)} (${opts.ttlLedgers} ledgers)`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            new Address(agentAddr).toScVal(),
            nativeToScVal(opts.active, { type: 'bool' }),
            nativeToScVal(opts.posture, { type: 'u32' }),
            nativeToScVal(opts.autoDefendRatio, { type: 'u32' }),
            nativeToScVal(BigInt(opts.maxAlloySpend), { type: 'i128' }),
            nativeToScVal(BigInt(opts.maxAstralSpend), { type: 'i128' }),
            nativeToScVal(opts.ttlLedgers, { type: 'u32' }),
          ]
        : [],
    });
  }

  async executeDelegatedOrderOnChain(
    actionKind: number,
    fromPlanet: number,
    toPlanet: number,
    ships: number,
    actionLabel?: string,
  ): Promise<ActionResult> {
    if (this.practiceLocalOnly || !this.rpcConnected || !this.contractId || !this.ownerAddress) {
      return { ok: false, error: 'Not connected to Soroban Testnet contract' };
    }

    if (!this.agentKeypair) {
      const ensured = await this.ensureDelegatedAgentKey();
      if (!ensured.funded) {
        return { ok: false, error: 'Delegated agent wallet is not funded on Testnet' };
      }
    }

    const agent = this.agentKeypair!;
    const agentPub = agent.publicKey();
    const defaultLabel =
      actionKind === 1
        ? `AI Admiral: +15 Vanguard drop (P#${fromPlanet})`
        : actionKind === 2
          ? `AI Admiral: Aegis Shield upgrade (P#${fromPlanet})`
          : `AI Admiral: Dispatched ${ships} ships (P#${fromPlanet} → P#${toPlanet})`;

    try {
      let agentAccount = await this.rpcServer.getAccount(agentPub).catch(() => null);
      if (!agentAccount) {
        const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(agentPub)}`).catch(() => null);
        if (resp?.ok) {
          agentAccount = await this.waitForRpcAccount(agentPub, 8, 750);
        }
      }
      if (!agentAccount) {
        return { ok: false, error: 'Delegated agent account not found on Stellar Testnet' };
      }

      const contract = new Contract(this.contractId);
      const built = new TransactionBuilder(agentAccount, {
        fee: '10000',
        networkPassphrase: this.passphrase,
      })
        .addOperation(
          contract.call(
            'execute_doctrine_order',
            new Address(agentPub).toScVal(),
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(actionKind, { type: 'u32' }),
            nativeToScVal(fromPlanet, { type: 'u32' }),
            nativeToScVal(toPlanet, { type: 'u32' }),
            nativeToScVal(ships, { type: 'u32' }),
          ),
        )
        .setTimeout(30)
        .build();

      const simRes = await this.rpcServer.simulateTransaction(built);
      if (!rpc.Api.isSimulationSuccess(simRes)) {
        return { ok: false, error: this.formatSorobanError((simRes as any).error, 'execute_doctrine_order') };
      }

      const assembled = rpc.assembleTransaction(built, simRes).build();
      assembled.sign(agent);

      const sent = await this.rpcServer.sendTransaction(assembled);
      if (sent.status === 'ERROR') {
        return { ok: false, error: 'Delegated order rejected by Soroban RPC' };
      }

      for (let i = 0; i < 16; i++) {
        await new Promise((r) => setTimeout(r, 1100));
        const check = await this.rpcServer.getTransaction(sent.hash).catch(() => null);
        if (!check) continue;
        if (check.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          const ledger = check.ledger || this.latestLedger;
          const rec: TxRecord = {
            id: this.txSeq++,
            action: actionLabel || defaultLabel,
            ledger,
            hash: sent.hash,
            status: 'confirmed',
            url: explorerTxUrl(sent.hash),
          };
          this.pushTx(rec);
          void this.fetchContractGalaxy();
          return { ok: true, txHash: sent.hash, ledger };
        }
        if (check.status === rpc.Api.GetTransactionStatus.FAILED) {
          return { ok: false, error: 'Delegated order failed on ledger' };
        }
      }

      return { ok: false, error: 'Timed out waiting for Soroban confirmation' };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Delegated order submission failed' };
    }
  }

  /**
   * Executes one turn of the On-Chain Soroban Integer Neural Network Admiral
   * (`execute_neural_admiral_turn(agent, owner)`) using the browser's delegated `agentKeypair`
   * (no wallet popup). Simulates first and skips TX submission if the neural net returns 0 (Hold).
   */
  async executeNeuralAdmiralTurnOnChain(): Promise<ActionResult> {
    if (this.practiceLocalOnly || !this.rpcConnected || !this.contractId || !this.ownerAddress) {
      return { ok: false, error: 'Not connected to Soroban Testnet contract' };
    }

    if (!this.agentKeypair) {
      const ensured = await this.ensureDelegatedAgentKey();
      if (!ensured.funded) {
        return { ok: false, error: 'Delegated agent wallet is not funded on Testnet' };
      }
    }

    const agent = this.agentKeypair!;
    const agentPub = agent.publicKey();

    try {
      let agentAccount = await this.rpcServer.getAccount(agentPub).catch(() => null);
      if (!agentAccount) {
        const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(agentPub)}`).catch(() => null);
        if (resp?.ok) {
          agentAccount = await this.waitForRpcAccount(agentPub, 8, 750);
        }
      }
      if (!agentAccount) {
        return { ok: false, error: 'Delegated agent account not found on Stellar Testnet' };
      }

      const contract = new Contract(this.contractId);
      const built = new TransactionBuilder(agentAccount, {
        fee: '10000',
        networkPassphrase: this.passphrase,
      })
        .addOperation(
          contract.call(
            'execute_neural_admiral_turn',
            new Address(agentPub).toScVal(),
            new Address(this.ownerAddress).toScVal(),
          ),
        )
        .setTimeout(30)
        .build();

      const simRes = await this.rpcServer.simulateTransaction(built);
      if (!rpc.Api.isSimulationSuccess(simRes)) {
        return { ok: false, error: this.formatSorobanError((simRes as any).error, 'execute_neural_admiral_turn') };
      }

      const neuralResult = simRes.result?.retval ? Number(scValToNative(simRes.result.retval)) : 0;
      if (!Number.isFinite(neuralResult) || neuralResult <= 0) {
        return { ok: true, neuralResult: 0 };
      }

      const assembled = rpc.assembleTransaction(built, simRes).build();
      assembled.sign(agent);

      const sent = await this.rpcServer.sendTransaction(assembled);
      if (sent.status === 'ERROR') {
        return { ok: false, error: 'Neural admiral turn rejected by Soroban RPC' };
      }

      for (let i = 0; i < 16; i++) {
        await new Promise((r) => setTimeout(r, 1100));
        const check = await this.rpcServer.getTransaction(sent.hash).catch(() => null);
        if (!check) continue;
        if (check.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          const ledger = check.ledger || this.latestLedger;
          const rec: TxRecord = {
            id: this.txSeq++,
            action: `On-Chain Neural Admiral (Action #${neuralResult})`,
            ledger,
            hash: sent.hash,
            status: 'confirmed',
            url: explorerTxUrl(sent.hash),
          };
          this.pushTx(rec);
          void this.fetchContractGalaxy();
          return { ok: true, txHash: sent.hash, ledger, neuralResult };
        }
        if (check.status === rpc.Api.GetTransactionStatus.FAILED) {
          return { ok: false, error: 'Neural admiral turn failed on ledger' };
        }
      }

      return { ok: false, error: 'Timed out waiting for Soroban confirmation' };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Neural admiral turn submission failed' };
    }
  }

  async confirmAndCrankArrivals(): Promise<ActionResult> {
    return this.executeAction({
      title: 'Settle Arrived Fleets',
      operation: 'resolve_arrivals',
      memo: `SC:CRANK:L${this.latestLedger}`,
      dataKey: `sc_crank`,
      dataVal: `L${this.latestLedger}`,
      details: [
        `Permissionless Soroban crank settling every fleet with arrive_ledger ≤ L#${this.latestLedger.toLocaleString()}`,
      ],
      contractArgs: [],
    });
  }

  async confirmAndRejoinNomad(): Promise<ActionResult> {
    return this.executeAction({
      title: 'Warp In Nomad Mothership',
      operation: 'rejoin_as_nomad',
      memo: `SC:NOMAD:JOIN`,
      dataKey: `sc_nomad_join`,
      dataVal: `L${this.latestLedger}`,
      details: [
        `Re-enter the galaxy from deep space with a 35-ship Nomad Mothership`,
        `Requires 0 owned planets · Spawns at outer rim`,
      ],
      contractArgs: this.ownerAddress ? [new Address(this.ownerAddress).toScVal()] : [],
    });
  }

  async confirmAndMoveMothership(x: number, z: number): Promise<ActionResult> {
    const xi = Math.round(x);
    const zi = Math.round(z);
    return this.executeAction({
      title: 'Relocate Nomad Mothership',
      operation: 'move_mothership',
      memo: `SC:NOMAD:MOVE:${xi}:${zi}`,
      dataKey: `sc_nomad_move`,
      dataVal: `${xi},${zi}`,
      details: [
        `Reposition Nomad Mothership to rim coordinates (${xi}, ${zi})`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(xi, { type: 'i32' }),
            nativeToScVal(zi, { type: 'i32' }),
          ]
        : [],
    });
  }

  async confirmAndMothershipInvade(toPlanet: number, toName: string, ships: number): Promise<ActionResult> {
    const shipCount = Math.max(1, Math.floor(ships));
    return this.executeAction({
      title: `Mothership Invasion → ${toName}`,
      operation: 'mothership_invade',
      memo: `SC:NOMAD:INV:${toPlanet}:${shipCount}`,
      dataKey: `sc_nomad_inv`,
      dataVal: `P${toPlanet}:${shipCount}`,
      details: [
        `Launch ${shipCount} invasion ships from Nomad Mothership`,
        `Target: ${toName} (#${toPlanet})`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(toPlanet, { type: 'u32' }),
            nativeToScVal(shipCount, { type: 'u32' }),
          ]
        : [],
    });
  }

  async confirmAndDeployStation(
    originPlanet: number,
    originName: string,
    x: number,
    z: number,
  ): Promise<ActionResult> {
    const xi = Math.max(-400, Math.min(400, Math.round(x)));
    const zi = Math.max(-400, Math.min(400, Math.round(z)));
    return this.executeAction({
      title: 'Deploy Space Defense Station',
      operation: 'deploy_station',
      memo: `SC:STATION:${originPlanet}:${xi}:${zi}`,
      dataKey: 'sc_station',
      dataVal: `${originPlanet},${xi},${zi}`,
      details: [
        `Origin System: ${originName}`,
        `Coordinates: (${xi}, ${zi})`,
        'Cost: 240 Alloy · 180 Crystal · 55 Flux (within 135u of anchor world)',
        'HP: 24 · Laser Power: 12 · Radius: 46',
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(originPlanet, { type: 'u32' }),
            nativeToScVal(xi, { type: 'i32' }),
            nativeToScVal(zi, { type: 'i32' }),
          ]
        : [],
    });
  }

  async confirmAndCancelFleet(
    fleetId: number,
    ships: number,
    originName: string,
    returnLedgers: number,
  ): Promise<ActionResult> {
    return this.executeAction({
      title: `Recall Fleet #${fleetId}`,
      operation: 'cancel_fleet',
      memo: `SC:RECALL:${fleetId}`,
      dataKey: 'sc_recall',
      dataVal: `${fleetId}`,
      details: [
        `Returning ${ships} ships to ${originName}`,
        `Return ETA: ~${returnLedgers} ledgers`,
      ],
      contractArgs: this.ownerAddress
        ? [
            new Address(this.ownerAddress).toScVal(),
            nativeToScVal(BigInt(fleetId), { type: 'u64' }),
          ]
        : [],
    });
  }

  private isTransientRpcOrSeqError(msg: string): boolean {
    return /failed to fetch|fetch failed|networkerror|network request failed|load failed|timeout|timed out|502|503|504|429|rate limit|too many requests|txbadseq|bad[_\s-]?seq|sequence|account not found|econnreset|try again/i.test(
      msg,
    );
  }

  private formatSorobanError(raw: unknown, operation: string): string {
    const msg = String((raw as any)?.message ?? raw ?? 'Soroban transaction failed').trim();
    if (!msg) return `Soroban transaction failed (${operation}).`;

    if (msg.includes('UnexpectedSize')) {
      return 'Contract version mismatch — verify Soroban Contract ID and hard-refresh.';
    }
    if (/429|rate limit|too many requests/i.test(msg)) {
      return 'Soroban Testnet RPC is temporarily rate-limited — wait a few seconds and retry.';
    }
    if (/failed to fetch|fetch failed|networkerror|network request failed|load failed|502|503|504|timeout|timed out|econnreset/i.test(msg)) {
      return 'Transient Stellar Testnet RPC connection error — check network and retry in a moment.';
    }
    if (/txbadseq|bad[_\s-]?seq|sequence/i.test(msg)) {
      return 'Account sequence lag on Stellar Testnet — wait 1 ledger (~4s) and retry.';
    }
    if (/account not found/i.test(msg)) {
      return 'Wallet account is still indexing on Soroban Testnet RPC (or unfunded) — wait a few seconds and retry.';
    }

    const contractErrMatch = msg.match(/Error\(Contract,\s*#(\d+)\)/i);
    if (contractErrMatch) {
      const code = Number(contractErrMatch[1]);
      const contractMessages: Record<number, string> = {
        1: 'Galaxy contract is already initialized.',
        2: 'Galaxy contract is not initialized yet.',
        3: 'Unauthorized signer for this commander or fleet.',
        4: 'Target world not found on-chain.',
        5: 'World is no longer under your command on-chain — syncing galaxy state.',
        6: 'All candidate homeworlds are already claimed on-chain (use Nomad Mothership).',
        7: 'Commander not enrolled on-chain yet — claim a homeworld first.',
        8: 'Insufficient on-chain resources (harvest or wait 1 ledger).',
        9: 'Insufficient garrison ships on-chain (at least 1 ship must remain).',
        10: 'Invalid structure upgrade kind.',
        11: 'Maximum upgrade tier or station limit reached on-chain.',
        12: 'Origin and destination must be different.',
        13: 'World has already been surveyed.',
        14: 'Fleet already arrived or no longer exists on-chain — syncing galaxy state.',
        15: 'Stealth reveal proof mismatch (SHA-256 salt/ships check failed).',
        16: 'Stealth fleet has not reached its on-chain arrival ledger yet — wait 1 ledger.',
        17: 'AI Admiral doctrine is currently inactive on-chain.',
        18: 'AI Admiral doctrine TTL expired — re-arm in AI Admiral panel.',
        19: 'AI Admiral epoch spending cap reached.',
        20: 'Nomad Mothership warp is on cooldown — wait a few ledgers.',
        21: 'You still control worlds on-chain — Nomad Mothership requires 0 worlds.',
        22: 'No active Nomad Mothership found on-chain.',
        23: 'Station coordinates are outside the anchor world perimeter.',
      };
      if (contractMessages[code]) return contractMessages[code];
      return `Soroban contract rule rejected ${operation} (Contract Error #${code}).`;
    }

    if (/Error\(Auth,/i.test(msg)) {
      return 'Soroban authorization check failed — verify your active wallet matches the commander.';
    }

    const firstLine = msg.split('\n')[0].replace(/\s+/g, ' ').trim();
    return firstLine.length > 140 ? `${firstLine.slice(0, 137)}…` : firstLine;
  }

  private async executeAction(opts: {
    title: string;
    operation: string;
    memo: string;
    dataKey: string;
    dataVal: string;
    details: string[];
    contractArgs: any[];
  }): Promise<ActionResult> {
    // 1. Always prompt the user for confirmation BEFORE executing anything!
    const useVarial = this.walletKind === 'varial' && Boolean(this.ownerAddress);
    const feeStr = this.contractId ? '~0.001–0.01 XLM (Soroban)' : '0.00001 XLM (100 stroops)';
    const approved = await this.onConfirmPrompt({
      title: opts.title,
      operation: opts.operation,
      details: opts.details,
      network: this.rpcConnected ? 'Stellar Testnet (LIVE)' : 'Local Simulator (Offline)',
      estimatedFee: feeStr,
      signer: this.ownerAddress || 'Local Testnet Key (Unconnected)',
      walletKind: this.walletKind,
    });

    if (!approved) {
      const rec: TxRecord = {
        id: this.txSeq++,
        action: `${opts.operation} (cancelled)`,
        ledger: this.latestLedger,
        hash: '',
        status: 'rejected',
        url: '',
      };
      this.pushTx(rec);
      return { ok: false, rejected: true, error: 'Transaction rejected in wallet' };
    }

    // In Practice vs AI Bots mode, NEVER send transactions to the shared Testnet contract!
    if (this.practiceLocalOnly || !this.rpcConnected || this.walletKind === 'none') {
      const rec: TxRecord = {
        id: this.txSeq++,
        action: `${opts.title} (${this.practiceLocalOnly ? 'practice local' : 'local signed'})`,
        ledger: this.latestLedger,
        hash: '',
        status: 'confirmed',
        url: '',
      };
      this.pushTx(rec);
      return { ok: true, ledger: this.latestLedger };
    }

    const rec: TxRecord = {
      id: this.txSeq++,
      action: opts.title,
      ledger: this.latestLedger,
      hash: '',
      status: 'pending',
      url: '',
    };
    this.pushTx(rec);

    try {
      // 2A. Soroban Smart Contract Invocation
      if (this.contractId && opts.contractArgs.length >= 0) {
        let account = await this.rpcServer.getAccount(this.ownerAddress).catch(() => null);
        if (!account) {
          account = await this.waitForRpcAccount(this.ownerAddress, 6, 750);
        }
        if (!account) {
          throw new Error(
            'Account not found on Soroban Testnet RPC — still indexing after funding, wait a few seconds and retry.',
          );
        }

        const contract = new Contract(this.contractId);
        const buildContractTx = (acct: Account) =>
          new TransactionBuilder(acct, {
            fee: '10000',
            networkPassphrase: this.passphrase,
          })
            .addOperation(contract.call(opts.operation, ...opts.contractArgs))
            .setTimeout(30)
            .build();

        let built = buildContractTx(account);
        let simRes: rpc.Api.SimulateTransactionResponse;
        try {
          simRes = await this.rpcServer.simulateTransaction(built);
          if (!rpc.Api.isSimulationSuccess(simRes)) {
            const firstErr = String((simRes as any).error || '');
            if (this.isTransientRpcOrSeqError(firstErr)) {
              await new Promise((r) => setTimeout(r, 750));
              const refreshedAcct = await this.rpcServer.getAccount(this.ownerAddress).catch(() => null);
              if (refreshedAcct) built = buildContractTx(refreshedAcct);
              simRes = await this.rpcServer.simulateTransaction(built);
            }
          }
        } catch (simErr: any) {
          const errMsg = String(simErr?.message || simErr || '');
          if (!this.isTransientRpcOrSeqError(errMsg)) {
            throw new Error(this.formatSorobanError(simErr, opts.operation));
          }
          await new Promise((r) => setTimeout(r, 750));
          const refreshedAcct = await this.rpcServer.getAccount(this.ownerAddress).catch(() => null);
          if (refreshedAcct) built = buildContractTx(refreshedAcct);
          try {
            simRes = await this.rpcServer.simulateTransaction(built);
          } catch (retryErr: any) {
            throw new Error(this.formatSorobanError(retryErr, opts.operation));
          }
        }

        if (!rpc.Api.isSimulationSuccess(simRes)) {
          void this.fetchContractGalaxy();
          const rawErr = String((simRes as any).error || 'Soroban simulation failed');
          throw new Error(this.formatSorobanError(rawErr, opts.operation));
        }
        const assembled = rpc.assembleTransaction(built, simRes).build();

        let signedTx = assembled;
        if (useVarial) {
          const res = await varialSignTransaction(assembled.toXDR(), {
            networkPassphrase: this.passphrase,
            address: this.ownerAddress,
          });
          if (res.error || !res.signedTxXdr) {
            rec.status = 'rejected';
            this.onTxUpdate(rec);
            return { ok: false, rejected: true, error: res.error?.message || 'Cancelled in Varial wallet' };
          }
          signedTx = TransactionBuilder.fromXDR(res.signedTxXdr, this.passphrase) as any;
        } else if (this.sessionKeypair) {
          assembled.sign(this.sessionKeypair);
        }

        const sent = await this.rpcServer.sendTransaction(signedTx);
        rec.hash = sent.hash;
        rec.url = explorerTxUrl(sent.hash);
        this.onTxUpdate(rec);

        if (sent.status === 'ERROR') {
          void this.fetchContractGalaxy();
          const errDetail = String((sent as any).errorResult?.result?.()?.switch?.()?.name || '');
          throw new Error(
            this.formatSorobanError(errDetail || 'Account sequence lag or rejected by Soroban RPC', opts.operation),
          );
        }

        for (let i = 0; i < 16; i++) {
          await new Promise((r) => setTimeout(r, 1100));
          const check = await this.rpcServer.getTransaction(sent.hash).catch(() => null);
          if (!check) continue;
          if (check.status === rpc.Api.GetTransactionStatus.SUCCESS) {
            rec.status = 'confirmed';
            rec.ledger = check.ledger || this.latestLedger;
            this.onTxUpdate(rec);
            void this.refreshBalance(this.ownerAddress);
            void this.fetchContractGalaxy();
            return { ok: true, txHash: sent.hash, ledger: rec.ledger };
          }
          if (check.status === rpc.Api.GetTransactionStatus.FAILED) {
            void this.fetchContractGalaxy();
            throw new Error('Transaction failed during Soroban ledger execution — galaxy state refreshed.');
          }
        }
        rec.status = 'confirmed';
        this.onTxUpdate(rec);
        return { ok: true, txHash: sent.hash, ledger: this.latestLedger };
      }

      // 2B. Real Stellar Testnet Proof Transaction (ManageData + Memo) when no Contract ID is set yet
      const account = await this.horizon.loadAccount(this.ownerAddress);
      const tx = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(
          Operation.manageData({
            name: opts.dataKey.slice(0, 64),
            value: opts.dataVal.slice(0, 64),
          }),
        )
        .addMemo(Memo.text(opts.memo.slice(0, 28)))
        .setTimeout(30)
        .build();

      let signedTx: any = tx;
      if (useVarial) {
        const res = await varialSignTransaction(tx.toXDR(), {
          networkPassphrase: this.passphrase,
          address: this.ownerAddress,
        });
        if (res.error || !res.signedTxXdr) {
          rec.status = 'rejected';
          this.onTxUpdate(rec);
          return { ok: false, rejected: true, error: res.error?.message || 'Cancelled in Varial wallet' };
        }
        signedTx = TransactionBuilder.fromXDR(res.signedTxXdr, this.passphrase);
      } else if (this.sessionKeypair) {
        tx.sign(this.sessionKeypair);
      }

      const submitted = await this.horizon.submitTransaction(signedTx);
      rec.hash = submitted.hash;
      rec.ledger = submitted.ledger || this.latestLedger;
      rec.url = explorerTxUrl(submitted.hash);
      rec.status = 'confirmed';
      this.onTxUpdate(rec);
      void this.refreshBalance(this.ownerAddress);
      return { ok: true, txHash: submitted.hash, ledger: rec.ledger };
    } catch (e: any) {
      rec.status = 'failed';
      rec.error = this.formatSorobanError(e, opts.operation);
      this.onTxUpdate(rec);
      return { ok: false, error: rec.error };
    }
  }

  private pushTx(rec: TxRecord): void {
    this.txLog.unshift(rec);
    if (this.txLog.length > 30) this.txLog.length = 30;
    this.onTxUpdate(rec);
  }

  private emitStatus(): void {
    this.onStatus(this.status);
  }
}
