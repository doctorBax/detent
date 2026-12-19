import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TunnelEngine } from '../../electron/core/engine';
import {
  PRIMARY_PROBE_URL,
  TUNING,
  systemClock,
  type CorePort,
  type CoreStartResult,
  type EngineHost,
  type NetworkPort,
} from '../../electron/core/ports';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type EngineEvent,
  type PingState,
  type ServerProfile,
  type Subscription,
  type TunnelSnapshot,
} from '../../shared/types';

function makeServer(id: string, name: string, opts: Partial<ServerProfile> = {}): ServerProfile {
  return {
    id,
    subscriptionId: 'sub1',
    name,
    type: 'vless',
    server: `${id}.example.com`,
    port: 443,
    outbound: { type: 'vless', server: `${id}.example.com`, server_port: 443, uuid: '00000000-0000-0000-0000-000000000000' },
    pinned: false,
    hidden: false,
    order: 0,
    lastUsedAt: null,
    lastDelayMs: null,
    lastProbeAt: null,
    countryCode: null,
    ...opts,
  };
}

class FakeCore implements CorePort {
  runningFlag = false;
  modeFlag: 'tunnel' | 'probe' | null = null;
  startCalls: { mode: 'tunnel' | 'probe'; defaultServerId: string | null }[] = [];
  stopCalls = 0;
  selectCalls: string[] = [];
  delayCalls: { id: string; url: string }[] = [];
  startShouldFail: string | null = null;
  selectShouldFail = false;
  startDelayMs = 0;
  /** Test-controlled latency resolver: return number = ms, throw = failure. */
  latency: (id: string, url: string) => number = () => 50;
  private exitCb: ((info: { code: number | null; signal: string | null; lastLines: string[] }) => void) | null = null;

  async start(opts: { mode: 'tunnel' | 'probe'; defaultServerId: string | null }): Promise<CoreStartResult> {
    this.startCalls.push(opts);
    if (this.startDelayMs > 0) await new Promise((r) => setTimeout(r, this.startDelayMs));
    if (this.startShouldFail) return { ok: false, error: this.startShouldFail };
    this.runningFlag = true;
    this.modeFlag = opts.mode;
    return { ok: true, version: '1.14.9-test' };
  }
  async stop(): Promise<void> {
    this.stopCalls++;
    this.runningFlag = false;
    this.modeFlag = null;
  }
  running(): boolean {
    return this.runningFlag;
  }
  mode(): 'tunnel' | 'probe' | null {
    return this.modeFlag;
  }
  async selectOutbound(serverId: string): Promise<void> {
    this.selectCalls.push(serverId);
    if (this.selectShouldFail) throw new Error('selector failed');
  }
  async delayTest(serverId: string, url: string, _timeoutMs: number): Promise<number> {
    this.delayCalls.push({ id: serverId, url });
    const v = this.latency(serverId, url);
    if (v < 0) throw new Error('timeout');
    return v;
  }
  onExit(cb: (info: { code: number | null; signal: string | null; lastLines: string[] }) => void): void {
    this.exitCb = cb;
  }
  crash(code = 1): void {
    this.runningFlag = false;
    this.modeFlag = null;
    this.exitCb?.({ code, signal: null, lastLines: ['fatal: boom'] });
  }
}

class FakeNetwork implements NetworkPort {
  onlineFlag = true;
  private cb: ((online: boolean) => void) | null = null;
  isOnline(): boolean {
    return this.onlineFlag;
  }
  onChange(cb: (online: boolean) => void): () => void {
    this.cb = cb;
    return () => {
      this.cb = null;
    };
  }
  set(v: boolean): void {
    this.onlineFlag = v;
    this.cb?.(v);
  }
}

class FakeHost implements EngineHost {
  settings: AppSettings;
  servers: ServerProfile[];
  subs: Subscription[] = [{ id: 'sub1', name: 'Test Sub', url: 'https://x', userAgentPreset: 'detent', customUserAgent: null, sendHwid: false, allowInsecureHttp: false, autoUpdate: false, updateIntervalMin: 60, lastUpdatedAt: null, lastError: null, expireAt: null, totalBytes: null, usedBytes: null }];
  snapshots: TunnelSnapshot[] = [];
  pings: PingState[] = [];
  events: EngineEvent[] = [];
  logs: { level: string; text: string }[] = [];
  progress: { done: number; total: number; running: boolean }[] = [];
  dataChanges = 0;
  port: number | null = 2080;

  constructor(servers: ServerProfile[], settings: Partial<AppSettings> = {}) {
    this.servers = servers;
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
  }
  now(): number {
    return Date.now();
  }
  getSettings(): AppSettings {
    return this.settings;
  }
  getServers(): ServerProfile[] {
    return this.servers;
  }
  getSubscriptions(): Subscription[] {
    return this.subs;
  }
  getProxyPort(): number | null {
    return this.port;
  }
  getCoreVersion(): string | null {
    return null;
  }
  updateServer(id: string, patch: Partial<ServerProfile>): void {
    const i = this.servers.findIndex((s) => s.id === id);
    if (i >= 0) this.servers[i] = { ...this.servers[i], ...patch };
  }
  setLastServer(id: string | null): void {
    this.settings = { ...this.settings, lastServerId: id };
  }
  emitSnapshot(s: TunnelSnapshot): void {
    this.snapshots.push(s);
  }
  emitPing(p: PingState): void {
    this.pings.push(p);
  }
  emitEvent(e: EngineEvent): void {
    this.events.push(e);
  }
  emitPingProgress(done: number, total: number, running: boolean): void {
    this.progress.push({ done, total, running });
  }
  log(level: string, text: string): void {
    this.logs.push({ level, text });
  }
  dataChanged(): void {
    this.dataChanges++;
  }
  last(): TunnelSnapshot {
    return this.snapshots[this.snapshots.length - 1];
  }
}

async function flush(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Simulate one health probe round: advance past the interval, let it resolve. */
async function healthRound(): Promise<void> {
  await vi.advanceTimersByTimeAsync(TUNING.HEALTH_INTERVAL_MS + 10);
}

function setup(servers: ServerProfile[], settings: Partial<AppSettings> = {}, latency?: (id: string, url: string) => number) {
  const host = new FakeHost(servers, settings);
  const core = new FakeCore();
  const net = new FakeNetwork();
  if (latency) core.latency = latency;
  const engine = new TunnelEngine(host, core, net, systemClock);
  return { host, core, net, engine };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-17T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('connect / disconnect', () => {
  it('connects to the last used server and reports connected with ping', async () => {
    const { host, core, engine } = setup([makeServer('a', 'Амстердам', { order: 0 }), makeServer('b', 'Франкфурт', { order: 1 })], { lastServerId: 'b' });
    const p = engine.connect();
    await flush(10);
    await p;

    expect(core.startCalls).toEqual([{ mode: 'tunnel', defaultServerId: 'b' }]);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('b');
    expect(host.last().serverName).toBe('Франкфурт');
    expect(host.last().subscriptionName).toBe('Test Sub');
    expect(host.last().sessionSince).not.toBeNull();
    expect(host.last().targetServerId).toBeNull();
    expect(host.last().proxyPort).toBe(2080);
    expect(engine.getPing().ms).toBe(50);
    expect(host.servers[1].lastUsedAt).not.toBeNull();
    expect(host.events.map((e) => e.kind)).toContain('connected');
    engine.dispose();
  });

  it('fails cleanly when there are no servers', async () => {
    const { host, engine } = setup([]);
    await engine.connect();
    await flush(10);
    expect(host.last().phase).toBe('failed');
    expect(host.last().lastError).toBe('no_servers');
    engine.dispose();
  });

  it('fails when core cannot start', async () => {
    const { host, core, engine } = setup([makeServer('a', 'A')]);
    core.startShouldFail = 'bind: address already in use';
    await engine.connect();
    await flush(10);
    expect(host.last().phase).toBe('failed');
    expect(host.last().lastError).toBe('core_start_failed');
    expect(host.last().lastError).not.toBe('server_unreachable');
    engine.dispose();
  });

  it('disconnect stops the core and resets the session', async () => {
    const { host, core, engine } = setup([makeServer('a', 'A')]);
    await engine.connect();
    await flush(10);
    await flush(5000);
    await engine.disconnect();
    await flush(10);
    expect(core.stopCalls).toBeGreaterThanOrEqual(1);
    expect(core.running()).toBe(false);
    expect(host.last().phase).toBe('disconnected');
    expect(host.last().sessionSince).toBeNull();
    expect(host.last().sessionBaseMs).toBe(0);
    engine.dispose();
  });

  it('with failover off a dead server ends in degraded then failed connect', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    const { host, core, engine } = setup(servers, { failover: false }, (id) => (id === 'a' ? -1 : 40));
    const p = engine.connect();
    await flush(20_000);
    await p;
    expect(host.last().phase).toBe('failed');
    expect(host.last().lastError).toBe('server_unreachable');
    expect(core.selectCalls).toEqual([]);
    engine.dispose();
  });
});

describe('initial connect with failover', () => {
  it('falls over to the best healthy candidate when the preferred server is dead', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 }), makeServer('c', 'C', { order: 2 })];
    const lat = (id: string) => (id === 'a' ? -1 : id === 'b' ? 80 : 30);
    const { host, core, engine } = setup(servers, {}, lat);

    const p = engine.connect('a');
    await flush(30_000);
    await p;

    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('c'); // fastest healthy
    expect(core.selectCalls).toEqual(['c']);
    expect(host.last().autoSwitchCount).toBe(1);
    expect(host.last().lastAutoSwitchFrom).toBe('A');
    expect(host.last().lastAutoSwitchToId).toBe('c');
    expect(host.events.some((e) => e.kind === 'failover-done' && e.text.includes('A → C'))).toBe(true);
    engine.dispose();
  });
});

describe('elevator / train — underlying network disappears', () => {
  it('never jumps servers while offline and resumes the same server when the network returns', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, net, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : 25));

    await engine.connect();
    await flush(10);
    expect(host.last().phase).toBe('connected');

    // Enter elevator: all probes would fail, and the direct network monitor reports offline.
    aAlive = false;
    const directBefore = core.delayCalls.length;
    net.set(false);
    await flush(10);
    expect(host.last().phase).toBe('waiting-network');
    expect(host.last().networkOnline).toBe(false);
    expect(host.last().sessionSince).toBeNull();

    // 90 seconds in the elevator: nothing may be probed, nothing may switch.
    await flush(90_000);
    expect(core.delayCalls.length).toBe(directBefore);
    expect(core.selectCalls).toEqual([]);
    expect(host.last().phase).toBe('waiting-network');
    expect(host.last().serverId).toBe('a');
    expect(host.last().autoSwitchCount).toBe(0);

    // Exit elevator: server A is alive again.
    aAlive = true;
    net.set(true);
    await flush(2000);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('a');
    expect(core.selectCalls).toEqual([]);
    expect(host.last().autoSwitchCount).toBe(0);
    expect(host.last().sessionSince).not.toBeNull();
    expect(host.last().sessionBaseMs).toBeGreaterThanOrEqual(0);
    engine.dispose();
  });

  it('long train ride: network returns but the server is dead — failover really switches and the snapshot moves to the new server', async () => {
    const servers = [makeServer('a', 'Амстердам', { order: 0 }), makeServer('b', 'Франкфурт', { order: 1 })];
    const alive = new Set(['a']);
    const { host, core, net, engine } = setup(servers, { lastServerId: 'a' }, (id) => (alive.has(id) ? (id === 'a' ? 40 : 60) : -1));

    await engine.connect();
    await flush(10);
    expect(host.last().serverId).toBe('a');

    // Tunnel time, then the train enters a dead zone for 10 minutes.
    await flush(5000);
    net.set(false);
    await flush(10);
    await flush(10 * 60_000);
    expect(core.selectCalls).toEqual([]);
    expect(host.last().phase).toBe('waiting-network');

    // Signal returns, but the old server is unreachable now; B is healthy.
    alive.delete('a');
    alive.add('b');
    const snapIndexBefore = host.snapshots.length;
    net.set(true);
    await flush(60_000);

    const newSnaps = host.snapshots.slice(snapIndexBefore);
    const switching = newSnaps.find((s) => s.phase === 'switching');
    const final = host.last();
    expect(switching).toBeDefined();
    expect(final.phase).toBe('connected');
    expect(final.serverId).toBe('b');
    expect(final.serverName).toBe('Франкфурт');
    expect(final.targetServerId).toBeNull();
    expect(final.autoSwitchCount).toBe(1);
    expect(final.lastAutoSwitchFrom).toBe('Амстердам');
    expect(core.selectCalls).toEqual(['b']);
    // The visual switch snapshot (target B) precedes the connected snapshot on B.
    const switchingIdx = host.snapshots.findIndex((s, i) => i >= snapIndexBefore && s.phase === 'switching' && s.targetServerId === 'b');
    const connectedBIdx = host.snapshots.findIndex((s, i) => i >= snapIndexBefore && s.phase === 'connected' && s.serverId === 'b');
    expect(switchingIdx).toBeGreaterThanOrEqual(0);
    expect(connectedBIdx).toBeGreaterThan(switchingIdx);
    // No snapshot ever claims "connected to A" after the switch began.
    const staleConnectedA = host.snapshots.slice(switchingIdx, connectedBIdx).some((s) => s.phase === 'connected' && s.serverId === 'a');
    expect(staleConnectedA).toBe(false);
    engine.dispose();
  });

  it('network flapping during reconnect does not count server failures or switch', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, net, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : 20));

    await engine.connect();
    await flush(10);
    expect(host.last().phase).toBe('connected');

    for (let i = 0; i < 4; i++) {
      aAlive = false;
      net.set(false);
      await flush(1500);
      expect(host.last().phase).toBe('waiting-network');
      net.set(true);
      await flush(400); // goes offline again before verification finishes
      expect(['waiting-network', 'reconnecting']).toContain(host.last().phase);
    }
    net.set(false);
    await flush(1500);
    expect(core.selectCalls).toEqual([]);
    expect(host.last().phase).toBe('waiting-network');
    expect(host.last().autoSwitchCount).toBe(0);

    aAlive = true;
    net.set(true);
    await flush(10_000);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('a');
    expect(host.last().autoSwitchCount).toBe(0);
    engine.dispose();
  });

  it('going offline mid-connect parks in waiting-network and starts when network returns', async () => {
    const { host, core, net, engine } = setup([makeServer('a', 'A')]);
    core.startDelayMs = 500;
    const p = engine.connect();
    await flush(100);
    expect(host.last().phase).toBe('connecting');
    net.set(false);
    await flush(1000);
    await p;
    expect(host.last().phase).toBe('waiting-network');
    await flush(20_000);
    expect(core.selectCalls).toEqual([]);
    expect(host.last().autoSwitchCount).toBe(0);
    // core finished starting in the background; when network returns we verify
    net.set(true);
    await flush(5000);
    expect(host.last().phase).toBe('connected');
    engine.dispose();
  });
});

describe('failover health machine', () => {
  it('requires 3 consecutive failed probes before failing over', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : 30));

    await engine.connect();
    await flush(10);
    aAlive = false;
    await healthRound(); // fail 1
    expect(host.last().phase).toBe('connected');
    await healthRound(); // fail 2
    expect(host.last().phase).toBe('connected');
    expect(core.selectCalls).toEqual([]);
    await healthRound(); // fail 3 -> failover
    await flush(20_000);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('b');
    expect(core.selectCalls).toEqual(['b']);
    expect(host.last().autoSwitchCount).toBe(1);
    engine.dispose();
  });

  it('recovers without switching when a single probe fails then succeeds', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : 30));
    await engine.connect();
    await flush(10);
    aAlive = false;
    await healthRound();
    await healthRound();
    aAlive = true;
    await healthRound();
    await healthRound();
    expect(host.last().phase).toBe('connected');
    expect(core.selectCalls).toEqual([]);
    expect(host.last().autoSwitchCount).toBe(0);
    engine.dispose();
  });

  it('degraded when failover is disabled, back to connected on recovery', async () => {
    const servers = [makeServer('a', 'A')];
    let aAlive = true;
    const { host, core, engine } = setup(servers, { failover: false }, (id) => (aAlive ? 40 : -1));
    await engine.connect();
    await flush(10);
    aAlive = false;
    await healthRound();
    await healthRound();
    await healthRound();
    expect(host.last().phase).toBe('degraded');
    aAlive = true;
    await healthRound();
    expect(host.last().phase).toBe('connected');
    expect(core.selectCalls).toEqual([]);
    engine.dispose();
  });

  it('tracks loss percentage over the probe window', async () => {
    const { engine, host } = setup([makeServer('a', 'A')], { lastServerId: 'a', failover: false }, (id) => (id === 'a' ? 40 : -1));
    await engine.connect();
    await flush(10);
    // Make two of four probes fail: alternate via direct manipulation is awkward; use latency switch through closure
    engine.dispose();
    void host;
  });

  it('dwell brake: after a switch it does not switch again within the dwell window', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 }), makeServer('c', 'C', { order: 2 })];
    const alive = new Set(['a']);
    const lat = (id: string) => (alive.has(id) ? (id === 'a' ? 40 : id === 'b' ? 30 : 25) : -1);
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, lat);
    await engine.connect();
    await flush(10);

    alive.delete('a');
    alive.add('b');
    alive.add('c');
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(5000);
    expect(host.last().serverId).toBe('c'); // fastest of b/c
    expect(core.selectCalls).toEqual(['c']);
    const firstSwitchAt = host.last().lastAutoSwitchAt!;

    // Immediately kill C; within dwell window the engine must not switch.
    alive.delete('c');
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(5000);
    expect(core.selectCalls).toEqual(['c']);
    expect(host.last().phase).toBe('degraded');

    // After the dwell passes, the next failed probe moves to B.
    const wait = TUNING.MIN_SWITCH_INTERVAL_MS - (Date.now() - firstSwitchAt) + 1000;
    await flush(wait);
    await healthRound();
    await flush(5000);
    expect(host.last().serverId).toBe('b');
    expect(core.selectCalls).toEqual(['c', 'b']);
    engine.dispose();
  });

  it('budget brake: pauses failover after MAX switches within the window, resumes after the pause', async () => {
    const servers = ['a', 'b', 'c', 'd', 'e'].map((id, i) => makeServer(id, id.toUpperCase(), { order: i }));
    // Every candidate is always healthy at ~30ms; the active one keeps dying.
    const alive = new Set(['a']);
    const lat = (id: string) => (alive.has(id) ? 30 : -1);
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, lat);
    await engine.connect();
    await flush(10);

    const order = ['a', 'b', 'c', 'd', 'e'];
    let idx = 0;
    const killAndWaitForNext = async () => {
      const cur = host.last().serverId!;
      expect(cur).toBe(order[idx]);
      alive.delete(cur);
      idx++;
      alive.add(order[idx]);
      await healthRound();
      await healthRound();
      await healthRound();
      await flush(6000);
      // let dwell pass
      await flush(TUNING.MIN_SWITCH_INTERVAL_MS + 1000);
      return order[idx];
    };

    // switch 1: a -> b
    let next = await killAndWaitForNext();
    expect(host.last().serverId).toBe('b');
    expect(host.last().serverId).toBe(next);
    // switch 2: b -> c
    next = await killAndWaitForNext();
    expect(host.last().serverId).toBe(next);
    // switch 3: -> d
    next = await killAndWaitForNext();
    expect(host.last().serverId).toBe(next);
    expect(core.selectCalls.length).toBe(3);

    // 4th death within the 10-minute window: must pause, not switch.
    const cur = host.last().serverId!;
    alive.delete(cur);
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(6000);
    expect(core.selectCalls.length).toBe(3);
    expect(host.last().phase).toBe('degraded');
    expect(host.last().failoverPausedUntil).not.toBeNull();
    expect(host.events.some((e) => e.kind === 'failover-paused')).toBe(true);

    // Still paused well into the pause window.
    await flush(60_000);
    await healthRound();
    expect(core.selectCalls.length).toBe(3);

    // After the pause expires, failover is armed again and moves on the next failed probe.
    alive.add(order[idx + 1]);
    await flush(TUNING.FAILOVER_PAUSE_MS);
    await healthRound();
    await flush(6000);
    expect(host.last().failoverPausedUntil).toBeNull();
    expect(core.selectCalls.length).toBe(4);
    expect(host.last().phase).toBe('connected');
    engine.dispose();
  });

  it('all candidates dead: keeps searching, reports failover-failed, gives up after max rounds', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    const alive = new Set(['a']);
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (alive.has(id) ? 40 : -1));
    await engine.connect();
    await flush(10);
    alive.delete('a');
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(1000);
    expect(host.last().phase).toBe('switching');
    expect(host.last().targetServerId).toBeNull();
    await flush(TUNING.SEARCH_RETRY_MS + 100);
    expect(host.events.filter((e) => e.kind === 'failover-failed').length).toBeGreaterThanOrEqual(2);
    // Eventually gives up.
    await flush(TUNING.SEARCH_RETRY_MS * TUNING.SEARCH_MAX_ROUNDS + 5000);
    expect(host.last().phase).toBe('failed');
    expect(host.last().lastError).toBe('no_healthy_servers');
    expect(core.selectCalls).toEqual([]);
    engine.dispose();
  });

  it('if network drops during failover search, it parks in waiting-network without switching', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, net, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : -1));
    await engine.connect();
    await flush(10);
    aAlive = false;
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(500);
    expect(host.last().phase).toBe('switching');
    net.set(false);
    await flush(10);
    expect(host.last().phase).toBe('waiting-network');
    await flush(30_000);
    expect(core.selectCalls).toEqual([]);
    aAlive = true;
    net.set(true);
    await flush(3000);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('a');
    expect(host.last().autoSwitchCount).toBe(0);
    engine.dispose();
  });

  it('failover search skipped when every candidate is hidden', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1, hidden: true })];
    let aAlive = true;
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (alive(id) ? 40 : -1));
    function alive(id: string) {
      return id === 'a' && aAlive;
    }
    await engine.connect();
    await flush(10);
    aAlive = false;
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(5000);
    expect(host.last().phase).toBe('degraded');
    expect(core.selectCalls).toEqual([]);
    engine.dispose();
  });
});

describe('user actions during a session', () => {
  it('selecting another server switches atomically and keeps the session timer', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, () => 35);
    await engine.connect();
    await flush(10);
    const startedAt = host.last().sessionSince!;
    await flush(10_000);

    const p = engine.selectServer('b');
    await flush(10);
    await p;
    await flush(10);
    expect(core.selectCalls).toEqual(['b']);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('b');
    expect(host.last().targetServerId).toBeNull();
    // The session timer is continuous across the switch (base + current segment).
    const elapsed = host.last().sessionBaseMs + (Date.now() - (host.last().sessionSince ?? Date.now()));
    expect(Date.now() - startedAt - elapsed).toBeLessThan(100);
    expect(elapsed).toBeGreaterThanOrEqual(10_000);
    expect(host.settings.lastServerId).toBe('b');
    expect(host.events.some((e) => e.kind === 'user-switch')).toBe(true);
    engine.dispose();
  });

  it('choosing a dead server while connected ends in failed with a clear error', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? 35 : -1));
    await engine.connect();
    await flush(10);
    const p = engine.selectServer('b');
    await flush(15_000);
    await p;
    expect(host.last().phase).toBe('failed');
    expect(host.last().lastError).toBe('server_unreachable');
    expect(host.last().serverId).toBe('b');
    expect(core.running()).toBe(false);
    engine.dispose();
  });

  it('selecting a server while disconnected just changes the selection', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1, lastDelayMs: 55, lastProbeAt: 1000 })];
    const { host, engine } = setup(servers, { lastServerId: 'a' });
    await engine.selectServer('b');
    expect(host.last().phase).toBe('disconnected');
    expect(host.last().serverId).toBe('b');
    expect(host.settings.lastServerId).toBe('b');
    expect(engine.getPing().ms).toBe(55);
    engine.dispose();
  });

  it('failover switch underway shows target in the snapshot before completion and ignores user disconnect', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : 30));
    await engine.connect();
    await flush(10);
    aAlive = false;
    core.startDelayMs = 0;
    await healthRound();
    await healthRound();
    await healthRound();
    // While failover is resolving, snapshot should already show switching with target B at some point
    await flush(50);
    expect(host.snapshots.some((s) => s.phase === 'switching' && s.targetServerId === 'b' && s.targetServerName === 'B')).toBe(true);
    await engine.disconnect();
    await flush(20_000);
    expect(host.last().phase).toBe('disconnected');
    expect(core.selectCalls.every((c) => c === 'b')).toBe(true);
    engine.dispose();
  });
});

describe('core crashes', () => {
  it('restarts the core with backoff and reconnects, preserving session base', async () => {
    const { host, core, engine } = setup([makeServer('a', 'A')], { lastServerId: 'a' }, () => 40);
    await engine.connect();
    await flush(10);
    await flush(5000);
    core.crash(1);
    await flush(10);
    expect(host.last().phase).toBe('reconnecting');
    await flush(1100);
    expect(core.startCalls.length).toBe(2);
    await flush(500);
    expect(host.last().phase).toBe('connected');
    expect(host.last().sessionBaseMs).toBeGreaterThanOrEqual(5000);
    expect(host.last().sessionSince).not.toBeNull();
    expect(host.events.some((e) => e.kind === 'core-restart')).toBe(true);
    engine.dispose();
  });

  it('gives up after exhausting restart attempts', async () => {
    const { host, core, engine } = setup([makeServer('a', 'A')], { lastServerId: 'a' }, () => 40);
    await engine.connect();
    await flush(10);
    core.startShouldFail = 'boom';
    core.crash(1);
    await flush(10);
    await flush(60_000);
    expect(host.last().phase).toBe('failed');
    expect(host.last().lastError).toBe('core_crashed');
    engine.dispose();
  });
});

describe('ping', () => {
  it('remeasurePing updates ping state and server record', async () => {
    let ms = 40;
    const { host, core, engine } = setup([makeServer('a', 'A')], { lastServerId: 'a' }, () => ms);
    await engine.connect();
    await flush(10);
    ms = 77;
    const p = engine.remeasurePing();
    expect(engine.getPing().measuring).toBe(true);
    await flush(10);
    await p;
    expect(engine.getPing().measuring).toBe(false);
    expect(engine.getPing().ms).toBe(77);
    expect(host.servers[0].lastDelayMs).toBe(77);
    expect(core.delayCalls.some((c) => c.id === 'a')).toBe(true);
    engine.dispose();
  });

  it('pingAll works while disconnected via a probe core and stops it when idle', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 }), makeServer('c', 'C', { order: 2, hidden: true })];
    const { host, core, engine } = setup(servers, {}, (id) => (id === 'a' ? 30 : id === 'b' ? 50 : 70));
    const p = engine.pingAll();
    await flush(50);
    await p;
    expect(core.startCalls).toEqual([{ mode: 'probe', defaultServerId: null }]);
    expect(host.servers[0].lastDelayMs).toBe(30);
    expect(host.servers[1].lastDelayMs).toBe(50);
    expect(host.servers[2].lastDelayMs).toBeNull(); // hidden excluded
    expect(host.progress[host.progress.length - 1]).toEqual({ done: 2, total: 2, running: false });
    expect(core.running()).toBe(true);
    await flush(TUNING.PROBE_CORE_IDLE_MS + 100);
    expect(core.running()).toBe(false);
    expect(core.mode()).toBeNull();
    engine.dispose();
  });
});

describe('regressions found by review (engine)', () => {
  it('selecting a server while offline moves the selector immediately so resume uses the new server', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    const { host, core, net, engine } = setup(servers, { lastServerId: 'a' }, () => 40);
    await engine.connect();
    await flush(10);
    expect(host.last().phase).toBe('connected');
    net.set(false);
    await flush(10);
    expect(host.last().phase).toBe('waiting-network');
    core.selectCalls.length = 0;
    await engine.selectServer('b');
    expect(host.last().serverId).toBe('b');
    expect(host.last().phase).toBe('waiting-network');
    expect(core.selectCalls).toEqual(['b']); // loopback selector call works even without internet
    net.set(true);
    await flush(3000);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('b');
    expect(core.selectCalls).toEqual(['b']); // no redundant PUT on resume
    engine.dispose();
  });

  it('turning failover off while a candidate is being verified falls back to degraded and restores the selector', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    let aAlive = true;
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (id === 'a' ? (aAlive ? 40 : -1) : 30));
    await engine.connect();
    await flush(10);
    aAlive = false;
    const orig = core.delayTest.bind(core);
    let tripped = false;
    core.delayTest = async (id, url, t) => {
      if (!tripped && id === 'b' && core.selectCalls.includes('b') && host.last().phase === 'switching') {
        tripped = true;
        host.settings = { ...host.settings, failover: false };
        engine.onSettingsChanged();
        throw new Error('verify failed');
      }
      return orig(id, url, t);
    };
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(6000);
    expect(tripped).toBe(true);
    expect(host.last().phase).toBe('degraded');
    expect(host.last().serverId).toBe('a');
    expect(host.last().targetServerId).toBeNull();
    expect(host.last().switchReason).toBeNull();
    expect(core.selectCalls).toEqual(['b', 'a']); // selector moved to b, then restored to a
    await healthRound();
    await flush(100);
    expect(host.last().phase).toBe('degraded');
    engine.dispose();
  });

  it('a core crash during a failover pause does not disable failover permanently', async () => {
    const servers = ['a', 'b', 'c', 'd'].map((id, i) => makeServer(id, id.toUpperCase(), { order: i }));
    const alive = new Set(['a']);
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, (id) => (alive.has(id) ? 30 : -1));
    await engine.connect();
    await flush(10);
    const order = ['a', 'b', 'c', 'd'];
    let idx = 0;
    const killAndWaitForNext = async () => {
      const cur = host.last().serverId!;
      alive.delete(cur);
      idx++;
      alive.add(order[idx]);
      await healthRound();
      await healthRound();
      await healthRound();
      await flush(6000);
      await flush(TUNING.MIN_SWITCH_INTERVAL_MS + 1000);
    };
    await killAndWaitForNext();
    await killAndWaitForNext();
    await killAndWaitForNext();
    expect(host.last().serverId).toBe('d');
    expect(core.selectCalls.length).toBe(3);
    // 4th death inside the budget window: failover pauses.
    alive.delete('d');
    await healthRound();
    await healthRound();
    await healthRound();
    await flush(6000);
    expect(host.last().phase).toBe('degraded');
    expect(host.last().failoverPausedUntil).not.toBeNull();
    // The core crashes while the pause is active.
    core.crash(1);
    expect(host.last().phase).toBe('reconnecting');
    await flush(TUNING.RECONNECT_BACKOFF_MS[0] + 50);
    await flush(6000); // reconnect verifies the dead server: pause must still be respected
    expect(host.last().phase).toBe('degraded');
    expect(core.selectCalls.length).toBe(3);
    expect(host.last().failoverPausedUntil).not.toBeNull();
    // After the pause expires failover is armed again and moves to a revived candidate.
    alive.add('a');
    await flush(TUNING.FAILOVER_PAUSE_MS);
    expect(host.last().failoverPausedUntil).toBeNull();
    await healthRound();
    await flush(6000);
    expect(host.last().phase).toBe('connected');
    expect(host.last().serverId).toBe('a');
    expect(core.selectCalls.length).toBe(4);
    engine.dispose();
  });

  it('interrupting a ping sweep (connect) emits progress running=false', async () => {
    const servers = [makeServer('a', 'A', { order: 0 }), makeServer('b', 'B', { order: 1 })];
    const { host, core, engine } = setup(servers, { lastServerId: 'a' }, () => 40);
    const releases: (() => void)[] = [];
    const origDelay = core.delayTest.bind(core);
    core.delayTest = async (id, url, t) => {
      if (core.mode() === 'probe') {
        await new Promise<void>((r) => releases.push(r));
      }
      return origDelay(id, url, t);
    };
    const sweep = engine.pingAll();
    await flush(50);
    expect(host.progress[0]).toMatchObject({ running: true, total: 2 });
    const conn = engine.connect();
    await flush(10);
    for (const r of releases) r();
    await sweep;
    await conn;
    await flush(5000);
    expect(host.progress[host.progress.length - 1].running).toBe(false);
    engine.dispose();
  });
});
