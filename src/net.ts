import { Peer, type DataConnection } from 'peerjs';

const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PREFIX = 'stellarconquest-v1-';
export const MAX_GUESTS = 3;

export const makeSectorCode = (): string =>
  [...crypto.getRandomValues(new Uint8Array(6))].map((b) => ABC[b % ABC.length]).join('');

const peerOpts = () => {
  const local =
    typeof location !== 'undefined' ? new URLSearchParams(location.search).get('peer') : null;
  const base: any = {
    debug: 0,
    config: {
      iceServers: [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
      ],
    },
  };
  if (local) {
    const [host, port] = local.split(':');
    Object.assign(base, { host, port: Number(port), path: '/', secure: false });
  }
  return base;
};

/**
 * Lightweight PeerJS room relay for real-time PvP galaxy sectors alongside Stellar Testnet ledger sync.
 * Mirrors the battle-tested P2P room pattern from plasticJungle.
 */
export class SectorNet {
  role: 'solo' | 'host' | 'client' = 'solo';
  code = '';
  private peer: Peer | null = null;
  private conns = new Map<string, DataConnection>();
  private gen = 0;

  onJoin: (id: string, name: string, addr: string) => void = () => {};
  onLeave: (id: string) => void = () => {};
  onMsg: (id: string, msg: any) => void = () => {};
  onLost: () => void = () => {};

  get count(): number {
    return this.conns.size;
  }

  get selfId(): string {
    return this.peer?.id || 'local';
  }

  private openPeer(id?: string): Promise<Peer> {
    return new Promise((resolve, reject) => {
      const p = id ? new Peer(PREFIX + id, peerOpts()) : new Peer(peerOpts());
      const timer = setTimeout(() => {
        p.destroy();
        reject(new Error('timeout'));
      }, 9000);
      p.once('open', () => {
        clearTimeout(timer);
        resolve(p);
      });
      p.once('error', (err: any) => {
        clearTimeout(timer);
        p.destroy();
        reject(err);
      });
    });
  }

  async host(): Promise<string> {
    const gen = ++this.gen;
    this.close();
    const code = makeSectorCode();
    const p = await this.openPeer(code);
    if (gen !== this.gen) {
      p.destroy();
      return '';
    }
    this.peer = p;
    this.role = 'host';
    this.code = code;
    p.on('connection', (c) => this.acceptGuest(c));
    p.on('error', () => {});
    return code;
  }

  private acceptGuest(c: DataConnection): void {
    const id = c.peer;
    c.on('open', () => {
      if (this.conns.size >= MAX_GUESTS) {
        c.send(JSON.stringify({ t: 'full' }));
        setTimeout(() => c.close(), 300);
      }
    });
    c.on('data', (raw) => {
      if (typeof raw !== 'string' || raw.length > 80_000) return;
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;
      if (msg.t === 'hello') {
        if (!this.conns.has(id) && this.conns.size < MAX_GUESTS) {
          this.conns.set(id, c);
          this.onJoin(
            id,
            String(msg.n || 'Commander').slice(0, 22),
            String(msg.a || id).slice(0, 64),
          );
        }
        return;
      }
      if (this.conns.get(id) === c) this.onMsg(id, msg);
    });
    const drop = () => {
      if (this.conns.get(id) === c) {
        this.conns.delete(id);
        this.onLeave(id);
      }
    };
    c.on('close', drop);
    c.on('error', drop);
  }

  async join(code: string, name: string, addr: string): Promise<void> {
    const gen = ++this.gen;
    this.close();
    const p = await this.openPeer();
    if (gen !== this.gen) {
      p.destroy();
      throw new Error('cancelled');
    }
    this.peer = p;
    await new Promise<void>((resolve, reject) => {
      const c = p.connect(PREFIX + code.toUpperCase(), { serialization: 'raw', reliable: true });
      let connected = false;
      const fail = (reason: string) => {
        clearTimeout(timer);
        if (!connected) {
          c.close();
          reject(new Error(reason));
        }
      };
      const timer = setTimeout(() => fail('timeout'), 11000);
      p.once('error', () => fail('nobody'));
      c.on('open', () => c.send(JSON.stringify({ t: 'hello', n: name, a: addr })));
      c.on('data', (raw) => {
        if (typeof raw !== 'string') return;
        let msg: any;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg.t === 'full') return fail('full');
        if (!connected) {
          connected = true;
          clearTimeout(timer);
          this.role = 'client';
          this.code = code.toUpperCase();
          this.conns.set('host', c);
          resolve();
        }
        this.onMsg('host', msg);
      });
      const lost = () => {
        if (!connected) return fail('nobody');
        if (this.conns.get('host') === c) {
          this.conns.delete('host');
          this.close();
          this.onLost();
        }
      };
      c.on('close', lost);
      c.on('error', lost);
    });
  }

  send(msg: unknown, targetId?: string): void {
    const payload = JSON.stringify(msg);
    for (const [id, c] of this.conns) {
      if ((!targetId || targetId === id) && c.open) {
        c.send(payload);
      }
    }
  }

  close(): void {
    for (const c of this.conns.values()) {
      try {
        c.close();
      } catch {
        // ignore
      }
    }
    this.conns.clear();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    this.role = 'solo';
    this.code = '';
  }
}
