import {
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
import type { FactionId, UpgradeKind } from './defs';

export type NetworkMode = 'contract' | 'testnet-live' | 'offline';
export type WalletKind = 'none' | 'session' | 'varial';

export interface TxRecord {
  id: number;
  action: string;
  ledger: number;
  hash: string;
  status: 'pending' | 'confirmed' | 'failed';
  url: string;
  error?: string;
}

export interface StellarStatus {
  mode: NetworkMode;
  walletKind: WalletKind;
  ownerAddress: string;
  sessionAddress: string;
  delegatedUntil: number;
  xlmBalance: string;
  contractId: string;
  latestLedger: number;
  avgLedgerSec: number;
  rpcConnected: boolean;
  anchorOnChain: boolean;
}

const DEFAULT_RPC =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_RPC_URL) ||
  'https://soroban-testnet.stellar.org';
const DEFAULT_HORIZON =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_HORIZON_URL) ||
  'https://horizon-testnet.stellar.org';
const DEFAULT_CONTRACT =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_CONTRACT_ID) || '';
const DEFAULT_PASSPHRASE =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_STELLAR_NETWORK_PASSPHRASE) ||
  Networks.TESTNET;

const STORAGE_SECRET = 'sc.testnet.session.secret';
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
 * Manages Stellar Testnet ledger streaming, Varial (Freighter) wallet & Friendbot session keys,
 * Soroban smart contract invocations, and Testnet action-proof anchoring.
 */
export class StellarBridge {
  readonly rpcUrl: string;
  readonly horizonUrl: string;
  readonly passphrase: string;
  private rpcServer: rpc.Server;
  private horizon: Horizon.Server;

  private sessionKeypair: Keypair | null = null;
  private ownerAddress = '';
  private walletKind: WalletKind = 'none';
  private delegatedUntil = 0;
  private xlmBalance = '0';
  private contractId = '';
  private latestLedger = 0;
  private avgLedgerSec = 4.5;
  private rpcConnected = false;
  anchorOnChain = true;

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastLedgerWallMs = 0;
  private txSeq = 1;
  private txQueue: Promise<void> = Promise.resolve();

  txLog: TxRecord[] = [];
  onLedger: (ledger: number, avgSec: number) => void = () => {};
  onStatus: (status: StellarStatus) => void = () => {};
  onTxUpdate: (tx: TxRecord) => void = () => {};
  onChainSnapshot: (snap: { ledger: number; planets: any[]; fleets: any[] }) => void = () => {};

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
      // ignore private-mode storage blocks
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
      sessionAddress: this.sessionKeypair?.publicKey() || '',
      delegatedUntil: this.delegatedUntil,
      xlmBalance: this.xlmBalance,
      contractId: this.contractId,
      latestLedger: this.latestLedger,
      avgLedgerSec: this.avgLedgerSec,
      rpcConnected: this.rpcConnected,
      anchorOnChain: this.anchorOnChain,
    };
  }

  get activePlayerAddress(): string {
    return this.ownerAddress || this.sessionKeypair?.publicKey() || 'LOCAL_COMMANDER';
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
    if (this.sessionKeypair) {
      void this.refreshBalance(this.sessionKeypair.publicKey());
    }
    this.pollTimer = setInterval(() => {
      void this.pollLedgerOnce();
    }, intervalMs);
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
        this.lastLedgerWallMs = now;
        this.onLedger(seq, this.avgLedgerSec);
        if (this.contractId) {
          void this.fetchContractGalaxy();
        }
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

  /** Connect Varial (formerly Freighter) browser wallet extension. */
  async connectVarial(): Promise<{ address?: string; error?: string }> {
    try {
      const conn = await varialIsConnected();
      if (!conn.isConnected) {
        return { error: 'Varial / Freighter extension not detected. Use Instant Testnet Key instead.' };
      }
      const res = await varialRequestAccess();
      if (res.error || !res.address) {
        return { error: res.error?.message || 'Wallet access was declined.' };
      }
      this.ownerAddress = res.address;
      this.walletKind = 'varial';
      // Ensure we also have a local session key ready for delegated popup-free clicks
      if (!this.sessionKeypair) {
        this.sessionKeypair = Keypair.random();
        this.writeStorage(STORAGE_SECRET, this.sessionKeypair.secret());
      }
      await this.refreshBalance(this.ownerAddress);
      this.emitStatus();
      return { address: res.address };
    } catch (e: any) {
      return { error: e?.message || 'Could not connect Varial wallet.' };
    }
  }

  /** Generate/restore an instant Stellar Testnet Session Keypair and fund via Friendbot. */
  async ensureTestnetSession(fundIfNeeded = true): Promise<{ address: string; funded: boolean; error?: string }> {
    if (!this.sessionKeypair) {
      this.sessionKeypair = Keypair.random();
      this.writeStorage(STORAGE_SECRET, this.sessionKeypair.secret());
    }
    const pub = this.sessionKeypair.publicKey();
    if (this.walletKind !== 'varial') {
      this.ownerAddress = pub;
      this.walletKind = 'session';
    }

    let funded = false;
    if (fundIfNeeded) {
      const bal = await this.refreshBalance(pub);
      if (Number(bal) < 10) {
        try {
          const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pub)}`);
          funded = resp.ok;
          await this.refreshBalance(pub);
        } catch (e: any) {
          this.emitStatus();
          return { address: pub, funded: false, error: e?.message || 'Friendbot unreachable (offline)' };
        }
      } else {
        funded = true;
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
    } catch {
      return this.xlmBalance;
    }
  }

  /**
   * 2026 Mixtape Delegated Auth: when connected via Varial and a Soroban contract is active,
   * sign one transaction authorizing the ephemeral browser session keypair for 2,000 ledgers.
   */
  async delegateSessionOnChain(ttlLedgers = 2000): Promise<TxRecord | null> {
    if (!this.contractId || !this.ownerAddress || !this.sessionKeypair) return null;
    const owner = this.ownerAddress;
    const delegate = this.sessionKeypair.publicKey();
    const tx = await this.invokeContract(
      'delegate_session',
      [
        new Address(owner).toScVal(),
        new Address(delegate).toScVal(),
        nativeToScVal(ttlLedgers, { type: 'u32' }),
      ],
      `Delegate session (${ttlLedgers}L)`,
      owner,
      true,
    );
    if (tx?.status === 'confirmed') {
      this.delegatedUntil = this.latestLedger + ttlLedgers;
      this.emitStatus();
    }
    return tx;
  }

  /** Read authoritative on-chain galaxy state via read-only Soroban simulation (zero fee). */
  async fetchContractGalaxy(): Promise<void> {
    if (!this.contractId || !this.rpcConnected) return;
    try {
      const sourcePub = this.sessionKeypair?.publicKey() || Keypair.random().publicKey();
      const sourceAccount = await this.rpcServer.getAccount(sourcePub).catch(() => null);
      if (!sourceAccount) return;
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
          this.onChainSnapshot({
            ledger: Number(val.ledger || this.latestLedger),
            planets: val.planets,
            fleets: val.fleets || [],
          });
        }
      }
    } catch {
      // keep local simulation running smoothly if RPC read fails
    }
  }

  /** Record/execute a fleet dispatch on Soroban contract OR as a Testnet proof transaction. */
  submitDispatch(
    fromPlanet: number,
    toPlanet: number,
    ships: number,
    arriveLedger: number,
  ): void {
    const label = `Fleet ${ships} ships: P${fromPlanet}→P${toPlanet} (ETA L#${arriveLedger})`;
    if (this.contractId && this.rpcConnected && this.canSign()) {
      const actor = this.activeSignerAddress();
      const owner = this.ownerAddress || actor;
      this.enqueue(() =>
        this.invokeContract(
          'dispatch_fleet',
          [
            new Address(actor).toScVal(),
            new Address(owner).toScVal(),
            nativeToScVal(fromPlanet, { type: 'u32' }),
            nativeToScVal(toPlanet, { type: 'u32' }),
            nativeToScVal(ships, { type: 'u32' }),
          ],
          label,
          actor,
          this.walletKind === 'varial' && actor === this.ownerAddress,
        ).then(() => {}),
      );
      return;
    }

    if (this.anchorOnChain && this.rpcConnected && this.sessionKeypair) {
      this.enqueue(() =>
        this.anchorActionTx(
          `sc_move_${this.txSeq}`,
          `${fromPlanet}>${toPlanet}:${ships}@${arriveLedger}`,
          `SC:MV:${fromPlanet}>${toPlanet}:${ships}`,
          label,
        ),
      );
    }
  }

  /** Record/execute a planetary upgrade on Soroban contract OR as a Testnet proof transaction. */
  submitUpgrade(planetId: number, kind: UpgradeKind, name: string): void {
    const label = `${name} on P${planetId}`;
    if (this.contractId && this.rpcConnected && this.canSign()) {
      const actor = this.activeSignerAddress();
      const owner = this.ownerAddress || actor;
      this.enqueue(() =>
        this.invokeContract(
          'upgrade_planet',
          [
            new Address(actor).toScVal(),
            new Address(owner).toScVal(),
            nativeToScVal(planetId, { type: 'u32' }),
            nativeToScVal(kind, { type: 'u32' }),
          ],
          label,
          actor,
          this.walletKind === 'varial' && actor === this.ownerAddress,
        ).then(() => {}),
      );
      return;
    }

    if (this.anchorOnChain && this.rpcConnected && this.sessionKeypair) {
      this.enqueue(() =>
        this.anchorActionTx(
          `sc_up_${planetId}`,
          `k${kind}@L${this.latestLedger}`,
          `SC:UP:P${planetId}:K${kind}`,
          label,
        ),
      );
    }
  }

  /** Register commander on Soroban contract if configured. */
  submitJoinGalaxy(faction: FactionId, homePlanet: number): void {
    const label = `Join Faction #${faction} at P${homePlanet}`;
    if (this.contractId && this.rpcConnected && this.canSign()) {
      const actor = this.activeSignerAddress();
      const owner = this.ownerAddress || actor;
      this.enqueue(() =>
        this.invokeContract(
          'join_galaxy',
          [
            new Address(actor).toScVal(),
            new Address(owner).toScVal(),
            nativeToScVal(faction, { type: 'u32' }),
            nativeToScVal(homePlanet, { type: 'u32' }),
          ],
          label,
          actor,
          this.walletKind === 'varial' && actor === this.ownerAddress,
        ).then(() => {}),
      );
    }
  }

  private canSign(): boolean {
    return Boolean(this.sessionKeypair || (this.walletKind === 'varial' && this.ownerAddress));
  }

  private activeSignerAddress(): string {
    if (
      this.walletKind === 'varial' &&
      this.sessionKeypair &&
      this.delegatedUntil > this.latestLedger
    ) {
      return this.sessionKeypair.publicKey();
    }
    if (this.walletKind === 'varial' && this.ownerAddress) return this.ownerAddress;
    return this.sessionKeypair?.publicKey() || '';
  }

  private enqueue(fn: () => Promise<void>): void {
    this.txQueue = this.txQueue.then(fn).catch(() => {});
  }

  private pushTx(rec: TxRecord): void {
    this.txLog.unshift(rec);
    if (this.txLog.length > 24) this.txLog.length = 24;
    this.onTxUpdate(rec);
  }

  private async invokeContract(
    method: string,
    args: any[],
    label: string,
    signerAddr: string,
    useVarial: boolean,
  ): Promise<TxRecord | null> {
    const rec: TxRecord = {
      id: this.txSeq++,
      action: label,
      ledger: this.latestLedger,
      hash: '',
      status: 'pending',
      url: '',
    };
    this.pushTx(rec);

    try {
      const account = await this.rpcServer.getAccount(signerAddr);
      const contract = new Contract(this.contractId);
      const built = new TransactionBuilder(account, {
        fee: '10000',
        networkPassphrase: this.passphrase,
      })
        .addOperation(contract.call(method, ...args))
        .setTimeout(30)
        .build();

      const simRes = await this.rpcServer.simulateTransaction(built);
      if (!rpc.Api.isSimulationSuccess(simRes)) {
        throw new Error((simRes as any).error || 'Soroban simulation failed');
      }

      const assembled = rpc.assembleTransaction(built, simRes).build();
      let signedTx = assembled;

      if (useVarial) {
        const res = await varialSignTransaction(assembled.toXDR(), {
          networkPassphrase: this.passphrase,
          address: signerAddr,
        });
        if (res.error || !res.signedTxXdr) {
          throw new Error(res.error?.message || 'Signature cancelled');
        }
        signedTx = TransactionBuilder.fromXDR(res.signedTxXdr, this.passphrase) as any;
      } else if (this.sessionKeypair) {
        assembled.sign(this.sessionKeypair);
      } else {
        throw new Error('No signing key available');
      }

      const sent = await this.rpcServer.sendTransaction(signedTx);
      rec.hash = sent.hash;
      rec.url = explorerTxUrl(sent.hash);
      this.onTxUpdate(rec);

      if (sent.status === 'ERROR') {
        throw new Error('Transaction rejected by Soroban RPC');
      }

      // Poll briefly for confirmation
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 1200));
        const res = await this.rpcServer.getTransaction(sent.hash);
        if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
          rec.status = 'confirmed';
          rec.ledger = res.ledger || this.latestLedger;
          this.onTxUpdate(rec);
          void this.refreshBalance(signerAddr);
          return rec;
        }
        if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
          throw new Error('Transaction failed on ledger');
        }
      }
      rec.status = 'confirmed';
      this.onTxUpdate(rec);
      return rec;
    } catch (e: any) {
      rec.status = 'failed';
      rec.error = e?.message || 'Contract call failed';
      this.onTxUpdate(rec);
      return rec;
    }
  }

  /** Submits a lightweight real Stellar Testnet ManageData + Memo tx so actions have verifiable tx hashes. */
  private async anchorActionTx(
    key: string,
    val: string,
    memoText: string,
    label: string,
  ): Promise<void> {
    if (!this.sessionKeypair) return;
    const rec: TxRecord = {
      id: this.txSeq++,
      action: label,
      ledger: this.latestLedger,
      hash: '',
      status: 'pending',
      url: '',
    };
    this.pushTx(rec);

    try {
      const pub = this.sessionKeypair.publicKey();
      const account = await this.horizon.loadAccount(pub);
      const tx = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(Operation.manageData({ name: key.slice(0, 64), value: val.slice(0, 64) }))
        .addMemo(Memo.text(memoText.slice(0, 28)))
        .setTimeout(30)
        .build();

      tx.sign(this.sessionKeypair);
      const submitted = await this.horizon.submitTransaction(tx);
      rec.hash = submitted.hash;
      rec.ledger = submitted.ledger || this.latestLedger;
      rec.url = explorerTxUrl(submitted.hash);
      rec.status = 'confirmed';
      this.onTxUpdate(rec);
      void this.refreshBalance(pub);
    } catch (e: any) {
      rec.status = 'failed';
      rec.error = e?.message || 'Testnet anchor failed';
      this.onTxUpdate(rec);
    }
  }

  private emitStatus(): void {
    this.onStatus(this.status);
  }
}
