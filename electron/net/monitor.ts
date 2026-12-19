// Underlying-network monitor. Answers one question: "is there real internet underneath the tunnel?"
// Used by TunnelEngine to freeze failover while the user is in a lift or a train dead zone.
// Verified primitives (research/windows-spec.md §2): physical-interface gate + parallel TCP/DNS probes
// with a hard 1500 ms budget; offline after 2 consecutive failed rounds; online on the first good round.
import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
import type { NetworkPort } from '../core/ports';

const TUN_RE = /^(sing-box|wintun|tun\d*|utun|tap|wg|wireguard|tailscale|zerotier|vpn)|^detent-tun/i;
// Host-only / virtual adapters (Hyper-V, WSL, VirtualBox, VMware…) usually have no internet path.
// Binding a probe to them would report "offline" on a perfectly connected machine.
const VIRTUAL_RE = /(vethernet|hyper-v|wsl|docker|virtualbox|vmware|vmnet|vboxnet|loopback|bluetooth|npcap|tailscale|zerotier|radmin|hamachi|wireguard|openvpn|tap|tun|pseudo)/i;
const PREFERRED_RE = /(wi-?fi|wlan|wireless|ethernet|eth\d|en\d|беспровод|以太网)/i;

export interface PhysIface {
  name: string;
  address: string;
}

/** Pure ranking (unit-testable): real Wi-Fi/Ethernet first, then other non-virtual, virtual adapters last. */
export function rankInterfaces(list: PhysIface[]): PhysIface[] {
  const score = (n: string): number => {
    if (VIRTUAL_RE.test(n)) return 2;
    return PREFERRED_RE.test(n) ? 0 : 1;
  };
  return list
    .map((x, i) => ({ x, i, s: score(x.name) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((e) => e.x);
}

export function physicalIPv4s(): PhysIface[] {
  const ifaces = os.networkInterfaces();
  const out: PhysIface[] = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (TUN_RE.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' && (a.family as unknown) !== 4) continue;
      if (a.internal) continue;
      if (a.address.startsWith('169.254.') || a.address.startsWith('127.')) continue;
      out.push({ name, address: a.address });
    }
  }
  return rankInterfaces(out);
}

export function physicalIPv4(): PhysIface | null {
  return physicalIPv4s()[0] ?? null;
}

function tcpOk(host: string, port: number, localAddress: string | undefined, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, ...(localAddress ? { localAddress } : {}) });
    let done = false;
    const fin = (ok: boolean) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(ms, () => fin(false));
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
  });
}

function dnsOk(host: string, ms: number): Promise<boolean> {
  return Promise.race([
    dns.lookup(host, { all: true }).then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
  ]);
}

const TCP_TARGETS: [string, number][] = [
  ['1.1.1.1', 443],
  ['8.8.8.8', 53],
  ['9.9.9.9', 443],
  ['77.88.8.8', 443],
];
const DNS_NAMES = ['example.com', 'cloudflare.com'];

export interface ProbeResult {
  online: boolean;
  tcp: number;
  dns: number;
  iface: string | null;
  reason?: string;
}

export async function probeInternet(budgetMs = 1500): Promise<ProbeResult> {
  const candidates = physicalIPv4s().slice(0, 3);
  if (!candidates.length) return { online: false, tcp: 0, dns: 0, iface: null, reason: 'no-physical-interface' };
  const [dnsResults, perIface] = await Promise.all([
    Promise.all(DNS_NAMES.map((h) => dnsOk(h, budgetMs))),
    Promise.all(
      candidates.map(async (c) => {
        const r = await Promise.all(TCP_TARGETS.map(([h, p]) => tcpOk(h, p, c.address, budgetMs)));
        return { c, tcp: r.filter(Boolean).length };
      }),
    ),
  ]);
  const dnsN = dnsResults.filter(Boolean).length;
  // Online if any candidate interface can reach the internet (the best one wins).
  let best = perIface[0];
  for (const p of perIface) if (p.tcp > best.tcp) best = p;
  const tcp = best.tcp;
  return { online: tcp >= 2 || (tcp >= 1 && dnsN >= 1), tcp, dns: dnsN, iface: best.c.name };
}

export class ConnectivityMonitor implements NetworkPort {
  private online = true;
  private started = false;
  private timer: NodeJS.Timeout | null = null;
  private cb: ((online: boolean) => void) | null = null;
  private consecutiveFailures = 0;
  private probing = false;
  private paused = false;
  private lastIface: string | null = null;
  private intervalMs: number;
  private resumeDelayMs = 0;
  private readonly autoStart: boolean;

  constructor(opts: { intervalMs?: number; autoStart?: boolean } = {}) {
    this.intervalMs = opts.intervalMs ?? 2500;
    this.autoStart = opts.autoStart ?? true;
    // Assume online at construction; the first probe corrects it quickly.
    this.online = physicalIPv4() !== null;
  }

  isOnline(): boolean {
    return this.online;
  }

  onChange(cb: (online: boolean) => void): () => void {
    this.cb = cb;
    if (this.autoStart && !this.started) this.start();
    return () => {
      if (this.cb === cb) this.cb = null;
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.tick();
  }

  stop(): void {
    this.started = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Called on suspend/lock: stop probing until resume. */
  pause(): void {
    this.paused = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Called on resume/unlock: wait a moment for the network stack, then probe immediately. */
  resume(delayMs = 2000): void {
    this.paused = false;
    this.resumeDelayMs = delayMs;
    this.consecutiveFailures = 0;
    if (this.started) this.schedule(delayMs);
  }

  /** Force an immediate probe (manual refresh, connect attempt). */
  async checkNow(): Promise<boolean> {
    return this.probeOnce();
  }

  private schedule(ms: number): void {
    if (!this.started || this.paused) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, ms);
  }

  private async tick(): Promise<void> {
    if (!this.started || this.paused) return;
    await this.probeOnce();
    if (!this.started || this.paused) return;
    this.schedule(this.intervalMs);
  }

  private async probeOnce(): Promise<boolean> {
    if (this.probing) return this.online;
    this.probing = true;
    let res: ProbeResult;
    try {
      res = await probeInternet(1500);
    } catch {
      res = { online: false, tcp: 0, dns: 0, iface: null, reason: 'probe-error' };
    }
    this.probing = false;

    if (res.online) {
      this.consecutiveFailures = 0;
      const ifaceChanged = this.online && this.lastIface != null && res.iface != null && res.iface !== this.lastIface;
      if (res.iface != null) this.lastIface = res.iface;
      if (!this.online) {
        this.online = true;
        this.cb?.(true);
      } else if (ifaceChanged) {
        // Default route moved to another adapter (Wi-Fi ↔ Ethernet/USB tethering): let the engine
        // re-verify the current server and reconnect over the new path.
        this.online = false;
        this.cb?.(false);
        this.online = true;
        this.cb?.(true);
      }
    } else if (this.online) {
      // Going offline needs 2 consecutive failed rounds (~2.5-4 s) to ride out single-probe hiccups.
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= 2) {
        this.online = false;
        this.cb?.(false);
      }
    }
    return this.online;
  }
}
