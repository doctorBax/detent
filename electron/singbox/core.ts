// CoreManager — owns the sing-box child process and everything around it:
// config file generation, readiness wait, logs, clean shutdown, WinINET system proxy
// lifecycle (crash-safe), and the Clash API client used by the engine.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  AppSettings,
  ConnectionMode,
  ConnectionsState,
  LogLine,
  RulesView,
  ServerProfile,
  Subscription,
} from '../../shared/types';
import type { CorePort, CoreStartResult } from '../core/ports';
import { buildConfig, type BuiltConfig } from './config';
import { ClashClient } from './clash';
import { keepAlivePing } from './keepalive';
import {
  enableProxy,
  readMarker,
  recoverFromCrash,
  restoreProxy,
  writeMarker,
  type ProxySnapshot,
} from '../net/sysproxy';
import { applyKillSwitch, readKillSwitchMarker, restoreKillSwitch } from '../net/killswitch';

export interface CoreManagerOptions {
  binPath: string;
  binDir: string;
  dataDir: string;
  getState: () => { settings: AppSettings; servers: ServerProfile[]; subscriptions?: Subscription[] };
  onLog?: (line: LogLine) => void;
  onProxyPort?: (port: number | null) => void;
  onCoreChange?: (client: ClashClient | null) => void;
  /** Optional explicit config file path (tests). */
  coreConfigPath?: string;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function tcpReachable(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const fin = (ok: boolean) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => fin(false));
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface LogRing {
  lines: LogLine[];
}

export class CoreManager implements CorePort {
  private opts: CoreManagerOptions;
  private proc: ChildProcess | null = null;
  private modeFlag: 'tunnel' | 'probe' | null = null;
  private version: string | null = null;
  private clash: ClashClient | null = null;
  private built: BuiltConfig | null = null;
  private proxyPort: number | null = null;
  private clashPort: number | null = null;
  private secret = '';
  private stopRequested = false;
  private exitCb: ((info: { code: number | null; signal: string | null; lastLines: string[] }) => void) | null = null;
  private recentLines: string[] = [];
  private logs: LogRing = { lines: [] };
  private activeProxySnap: ProxySnapshot | null = null;
  private readyWaiters: (() => void)[] = [];
  /** Bumped by every start()/stop(); a spawn whose token is stale aborts at its next checkpoint. */
  private startToken = 0;
  /** True once the current child reached Clash-API readiness. */
  private readyFlag = false;
  /** Whether the last built config included remote rule-sets (for the honest Rules view). */
  private includedRuleSets = true;
  /** Server id → local mixed inbound port for keep-alive pings (only while a probe core runs). */
  private keepAlivePorts = new Map<string, number>();
  /** Serializes selector mutations (temporary keep-alive switches vs. real server switches). */
  private selectorChain: Promise<unknown> = Promise.resolve();
  /** Set once a TUN start succeeded only with strict_route=false (e.g. WFP rejected by a firewall). */
  private tunNoStrictRoute = false;
  /** Set once a TUN start needed an IPv4-only tun (IPv6 disabled on the system/adapters). */
  private tunNoIpv6 = false;

  constructor(opts: CoreManagerOptions) {
    this.opts = opts;
  }

  // ---------------------------------------------------------------- CorePort API

  onExit(cb: (info: { code: number | null; signal: string | null; lastLines: string[] }) => void): void {
    this.exitCb = cb;
  }

  running(): boolean {
    return this.proc !== null && this.proc.exitCode === null && !this.proc.killed;
  }

  mode(): 'tunnel' | 'probe' | null {
    return this.running() ? this.modeFlag : null;
  }

  getVersion(): string | null {
    return this.version;
  }

  getProxyPort(): number | null {
    return this.proxyPort;
  }

  getClashClient(): ClashClient | null {
    return this.running() ? this.clash : null;
  }

  /** True when the last built config (tunnel or probe) contains an outbound for this server. */
  hasServer(serverId: string): boolean {
    return !!this.built?.tagByServerId[serverId];
  }

  /** True when the running child has finished starting and its Clash API is usable. */
  isReady(): boolean {
    return this.running() && this.readyFlag;
  }

  getLogs(): LogLine[] {
    return [...this.logs.lines];
  }

  clearLogs(): void {
    this.logs.lines = [];
  }

  getRulesView(): RulesView {
    // The running tunnel's config is the truth; otherwise describe what the next build would contain.
    if (this.built && this.running() && this.modeFlag === 'tunnel') return this.built.ruleViews;
    const { settings, servers, subscriptions } = this.opts.getState();
    return buildConfig({
      servers,
      settings,
      subscriptions,
      mode: 'probe',
      proxyPort: 2080,
      clashPort: 19090,
      clashSecret: 'x',
      cachePath: null,
      defaultServerId: settings.lastServerId,
      includeRuleSets: this.includedRuleSets,
    }).ruleViews;
  }

  async start(opts: { mode: 'tunnel' | 'probe'; defaultServerId: string | null }): Promise<CoreStartResult> {
    if (!fs.existsSync(this.opts.binPath)) {
      return { ok: false, error: `sing-box binary not found: ${this.opts.binPath}` };
    }
    if (this.running() || this.proc) await this.stop();
    // Every start takes a token: a newer start() or stop() makes an in-flight spawn abort cleanly.
    const token = ++this.startToken;

    // Recovery from a previous crash before touching the proxy again.
    let includeRuleSets = true;
    let strictRoute = !this.tunNoStrictRoute;
    let ipv6 = !this.tunNoIpv6;
    let lastError = 'sing-box did not start';
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await this.spawnAndWait(opts.mode, opts.defaultServerId, includeRuleSets, token, strictRoute, ipv6);
      if (result.ok) {
        if (opts.mode === 'tunnel') {
          this.tunNoStrictRoute = !strictRoute;
          this.tunNoIpv6 = !ipv6;
        }
        return { ok: true, version: result.version };
      }
      if (result.superseded) return { ok: false, error: 'stopped' };
      lastError = result.error;
      if (result.ruleSetIssue && includeRuleSets) {
        this.pushAppLog('warn', 'rule-set download failed at startup — retrying without remote rule-sets');
        includeRuleSets = false;
        continue;
      }
      if (opts.mode === 'tunnel') {
        // Windows with IPv6 disabled rejects the tun IPv6 address with "Element not found".
        if (ipv6 && /ipv6/i.test(result.error)) {
          this.pushAppLog('warn', `tun start failed (${result.error}) — retrying without IPv6`);
          ipv6 = false;
          continue;
        }
        // strict_route installs WFP filters; some setups (third-party firewalls, policy) reject that.
        if (strictRoute && /tun\[|configure tun|start inbound|strict|Fwpm|WFP|wintun|Access is denied/i.test(result.error)) {
          this.pushAppLog('warn', `tun start failed (${result.error}) — retrying without strict_route`);
          strictRoute = false;
          continue;
        }
      }
      break;
    }
    return { ok: false, error: lastError };
  }

  private coreLogPath(): string {
    return path.join(this.opts.dataDir, 'core.log');
  }

  private appendCoreLog(line: string): void {
    try {
      const p = this.coreLogPath();
      try {
        if (fs.statSync(p).size > 1024 * 1024) fs.writeFileSync(p, '');
      } catch {
        /* file does not exist yet */
      }
      fs.appendFileSync(p, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* logging must never break the core */
    }
  }

  private async spawnAndWait(
    mode: 'tunnel' | 'probe',
    defaultServerId: string | null,
    includeRuleSets: boolean,
    token: number,
    strictRoute: boolean,
    ipv6: boolean,
  ): Promise<{ ok: true; version: string } | { ok: false; error: string; ruleSetIssue?: boolean; superseded?: boolean }> {
    const { settings, servers, subscriptions } = this.opts.getState();
    const proxyPort = await freePort();
    const clashPort = await freePort();
    const probeServers = mode === 'probe' ? servers.filter((s) => !s.hidden) : [];
    const probeKaPorts = probeServers.length ? await Promise.all(probeServers.map(() => freePort())) : [];
    if (token !== this.startToken) return { ok: false, error: 'stopped', superseded: true };
    this.secret = crypto.randomBytes(16).toString('hex');
    this.proxyPort = proxyPort;
    this.clashPort = clashPort;

    const built = buildConfig({
      servers,
      settings,
      subscriptions,
      mode,
      proxyPort,
      clashPort,
      clashSecret: this.secret,
      cachePath: path.join(this.opts.dataDir, 'cache.db'),
      logLevel: 'info',
      defaultServerId,
      includeRuleSets,
    });

    // Probe core: one local mixed inbound per visible server, routed straight to that server's
    // outbound, so Node can measure keep-alive latency through every server in parallel.
    const kaPorts = new Map<string, number>();
    if (mode === 'probe' && probeServers.length) {
      const cfg = built.config as Record<string, unknown>;
      const baseRoute = (cfg.route as Record<string, unknown> | undefined) ?? {};
      const baseRules = Array.isArray(baseRoute.rules) ? (baseRoute.rules as unknown[]) : [];
      const inbounds: Record<string, unknown>[] = [];
      const rules: Record<string, unknown>[] = [];
      probeServers.forEach((s, i) => {
        const tag = built.tagByServerId[s.id];
        const port = probeKaPorts[i];
        if (!tag || !port) return;
        const inTag = `ka-${i}`;
        inbounds.push({ type: 'mixed', tag: inTag, listen: '127.0.0.1', listen_port: port });
        rules.push({ inbound: [inTag], action: 'route', outbound: tag });
        kaPorts.set(s.id, port);
      });
      if (inbounds.length) {
        cfg.inbounds = inbounds;
        cfg.route = { ...baseRoute, rules: [...rules, ...baseRules] };
      }
    }
    this.keepAlivePorts = mode === 'probe' ? kaPorts : new Map();
    if (mode === 'tunnel' && (!strictRoute || !ipv6)) {
      const cfg = built.config as {
        inbounds?: { type?: string; strict_route?: boolean; address?: string[]; route_exclude_address?: string[] }[];
      };
      if (Array.isArray(cfg.inbounds)) {
        for (const ib of cfg.inbounds) {
          if (!ib || ib.type !== 'tun') continue;
          if (!strictRoute) ib.strict_route = false;
          if (!ipv6) {
            if (Array.isArray(ib.address)) ib.address = ib.address.filter((a) => !a.includes(':'));
            if (Array.isArray(ib.route_exclude_address)) {
              ib.route_exclude_address = ib.route_exclude_address.filter((a) => !a.includes(':'));
            }
          }
        }
      }
    }
    this.built = built;
    const cfgPath = this.opts.coreConfigPath ?? path.join(this.opts.dataDir, mode === 'probe' ? 'sing-box.probe.json' : 'sing-box.run.json');
    fs.writeFileSync(cfgPath, JSON.stringify(built.config, null, 2));
    this.appendCoreLog(`--- start mode=${mode} strict_route=${strictRoute} ipv6=${ipv6} rule_sets=${includeRuleSets} cfg=${cfgPath}`);
    if (mode === 'tunnel') {
      const firstInbound = (built.config as { inbounds?: { type?: string; strict_route?: boolean }[] }).inbounds?.[0];
      this.appendCoreLog(`--- tun inbound: ${JSON.stringify(firstInbound ?? null)}`);
    }

    this.stopRequested = false;
    this.recentLines = [];
    this.includedRuleSets = includeRuleSets;
    this.readyFlag = false;
    this.clash = new ClashClient(clashPort, this.secret);

    const child = spawn(this.opts.binPath, ['run', '-c', cfgPath, '--disable-color'], {
      cwd: this.opts.dataDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = child;
    this.modeFlag = mode;

    let exited: { code: number | null; signal: string | null } | null = null;
    let exitResolve: (() => void) | null = null;
    const exitPromise = new Promise<void>((r) => (exitResolve = r));
    let ready = false; // set once the Clash API answered; only a ready child can "crash"

    const onData = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      const text = chunk.toString('utf8');
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        this.recentLines.push(line);
        if (this.recentLines.length > 40) this.recentLines.shift();
        this.appendCoreLog(line);
        const level = /\b(FATAL|ERROR|error)\b/.test(line) ? 'error' : /\b(WARN|warning)\b/.test(line) ? 'warn' : 'info';
        this.pushLog(level, line);
      }
      void stream;
    };
    child.stdout?.on('data', (d: Buffer) => onData(d, 'stdout'));
    child.stderr?.on('data', (d: Buffer) => onData(d, 'stderr'));

    child.on('error', (err) => {
      // A spawn failure (EACCES, antivirus lock, …) must never become an uncaught 'error' event in main.
      this.appendCoreLog(`--- spawn error: ${String(err)}`);
      this.pushAppLog('error', `sing-box spawn error: ${String(err)}`);
      if (!exited) {
        exited = { code: null, signal: null };
        exitResolve?.();
      }
      if (this.proc === child) {
        this.proc = null;
        this.modeFlag = null;
        this.readyFlag = false;
      }
    });

    child.once('exit', (code, signal) => {
      exited = { code, signal };
      exitResolve?.();
      const wasCurrent = this.proc === child;
      if (!wasCurrent) return;
      this.proc = null;
      this.modeFlag = null;
      this.readyFlag = false;
      const lastLines = [...this.recentLines];
      if (this.stopRequested) {
        return; // deliberate stop
      }
      // Unexpected exit: protect the user's internet first.
      this.restoreProxyIfActive();
      this.clash = null;
      this.opts.onCoreChange?.(null);
      if (!ready) {
        // The process died while starting: start() reports this through its return value
        // (and may retry without rule-sets). It is not a crash of a working tunnel.
        return;
      }
      this.pushAppLog('error', `sing-box exited unexpectedly (code ${code ?? '?'} signal ${signal ?? '-'})`);
      this.exitCb?.({ code, signal, lastLines: lastLines.slice(-6) });
    });

    // Cancelled by stop() or superseded by a newer start(): bail out quickly and never touch the
    // proxy for a process that is already gone or belongs to an outdated request.
    const cancelled = () => this.stopRequested || this.proc !== child || token !== this.startToken;
    const gone = () => ({ ok: false as const, error: 'stopped', superseded: true });

    // Wait for readiness: the Clash API answers, and (for system-proxy tunnel mode) the mixed port accepts TCP.
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      if (exited || cancelled()) break;
      try {
        const v = await this.clash.version();
        if (v && v.version) {
          ready = true;
          this.version = String(v.version).replace(/^sing-box\s+/i, '').replace(/^v/, '');
          break;
        }
      } catch {
        /* not up yet */
      }
      await sleep(140);
    }

    if (!ready) {
      // Capture external cancellation *before* our own cleanup mutates proc/stopRequested — a child
      // that exited with FATAL ("proc === null") is a start failure, not a supersede, and must
      // still be eligible for the retry paths below.
      const wasSuperseded = token !== this.startToken || this.stopRequested;
      // Give the process a moment to report its own error, then kill it.
      await Promise.race([exitPromise, sleep(400)]);
      const lastLines = [...this.recentLines];
      if (!exited && this.proc === child) {
        this.stopRequested = true;
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        this.proc = null;
        this.modeFlag = null;
      }
      // Drop deprecation warnings (e.g. "legacy download_detour remote rule-set option") so they
      // neither look like rule-set download failures nor pollute the reported error.
      const errLines = lastLines.filter((l) => !/deprecated/i.test(l));
      const text = errLines.join('\n');
      const ruleSetIssue =
        /rule[-_ ]?set.*(download|fetch|not found|missing|timeout|fail)|initial.*download|download.*(rule|fail)/i.test(text);
      const meaningful = errLines.filter((l) => /FATAL|ERROR|error|listen|bind|address|download|rule/i.test(l));
      const error = (meaningful.length ? meaningful : errLines).slice(-3).join(' | ') || 'sing-box did not become ready';
      this.appendCoreLog(`--- start failed (mode=${mode}): ${error}`);
      return { ok: false, error, ruleSetIssue, superseded: wasSuperseded };
    }

    if (cancelled()) return gone();
    this.readyFlag = true;

    // cache_file persists the last selector choice and sing-box restores it on start, which would
    // override the config `default`. Make the selector authoritative explicitly for tunnel mode.
    if (mode === 'tunnel' && defaultServerId) {
      const tag = built.tagByServerId[defaultServerId];
      if (tag) {
        try {
          await this.clash.select('proxy', tag);
        } catch (e) {
          if (cancelled()) return gone();
          this.pushAppLog('warn', `selector init failed: ${String(e)}`);
        }
      }
    }
    if (cancelled()) return gone();

    // Enabled system proxy only for real tunnel mode in system-proxy connection mode.
    if (mode === 'tunnel' && settings.connectionMode === 'system-proxy') {
      const portOk = await this.waitPort(proxyPort, 2500);
      if (cancelled()) return gone();
      if (!portOk) {
        this.pushAppLog('warn', `mixed inbound port ${proxyPort} did not open`);
      }
      try {
        const { snap, hostPort } = enableProxy(proxyPort, this.opts.binDir);
        this.activeProxySnap = snap;
        writeMarker(this.proxyMarkerPath, { active: true, hostPort, snap, pid: process.pid });
        this.pushAppLog('info', `system proxy → ${hostPort}`);
      } catch (e) {
        this.pushAppLog('error', `failed to enable system proxy: ${String(e)}`);
        // Tunnel still works for apps that can use the local mixed port; report soft failure via log only.
      }
    }
    if (cancelled()) {
      // stop() already ran its restore before we enabled the proxy: undo our late enable here.
      this.restoreProxyIfActive();
      return gone();
    }
    this.opts.onProxyPort?.(proxyPort);
    this.opts.onCoreChange?.(this.clash);
    this.readyWaiters.forEach((w) => w());
    this.readyWaiters = [];
    void exitResolve;
    return { ok: true, version: this.version ?? 'unknown' };
  }

  private get proxyMarkerPath(): string {
    return path.join(this.opts.dataDir, 'win-sysproxy.json');
  }

  private async waitPort(port: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await tcpReachable(port, 350)) return true;
      await sleep(80);
    }
    return false;
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    this.startToken++; // cancels any start() that is still waiting for a port / spawning
    const child = this.proc;
    this.restoreProxyIfActive();
    if (!child) {
      this.modeFlag = null;
      this.readyFlag = false;
      this.keepAlivePorts = new Map();
      this.opts.onProxyPort?.(null);
      this.opts.onCoreChange?.(null);
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const fin = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once('exit', fin);
      try {
        child.kill();
      } catch {
        fin();
      }
      setTimeout(() => {
        if (!settled && child.pid) {
          try {
            if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 });
            else child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
          fin();
        }
      }, 2500);
    });
    if (this.proc === child) {
      this.proc = null;
      this.modeFlag = null;
    }
    this.readyFlag = false;
    this.clash = null;
    this.keepAlivePorts = new Map();
    this.opts.onProxyPort?.(null);
    this.opts.onCoreChange?.(null);
  }

  private restoreProxyIfActive(): void {
    const marker = readMarker(this.proxyMarkerPath);
    const snap = this.activeProxySnap ?? marker?.snap ?? null;
    if (!snap) return;
    try {
      restoreProxy(snap, this.opts.binDir);
      this.pushAppLog('info', 'system proxy restored');
    } catch (e) {
      // Keep the snapshot and the crash-recovery marker: the next stop/quit/launch retries,
      // otherwise Windows would be left pointing at a dead local proxy forever.
      this.pushAppLog('error', `failed to restore system proxy: ${String(e)}`);
      return;
    }
    this.activeProxySnap = null;
    writeMarker(this.proxyMarkerPath, null);
  }

  /** Synchronous best-effort proxy + kill-switch restore (used on Windows session-end / logoff). */
  restoreProxyNow(): void {
    this.stopRequested = true;
    this.restoreProxyIfActive();
    if (readKillSwitchMarker(this.opts.dataDir)) restoreKillSwitch(this.opts.dataDir);
  }

  /** Called once at app start: clean up after a previous crash. */
  recoverCrashProxy(): void {
    try {
      if (recoverFromCrash(this.proxyMarkerPath, this.opts.binDir)) {
        this.pushAppLog('warn', 'restored system proxy after a previous abnormal exit');
      }
    } catch {
      /* ignore */
    }
  }

  private tagOf(serverId: string): string {
    const tag = this.built?.tagByServerId[serverId];
    if (!tag) throw new Error(`unknown server ${serverId}`);
    return tag;
  }

  private withSelector<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.selectorChain.then(fn, fn);
    this.selectorChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async selectOutbound(serverId: string): Promise<void> {
    if (!this.clash) throw new Error('core not running');
    const tag = this.tagOf(serverId);
    const clash = this.clash;
    await this.withSelector(() => clash.select('proxy', tag));
  }

  async delayTest(serverId: string, url: string, timeoutMs: number): Promise<number> {
    if (!this.clash) throw new Error('core not running');
    const tag = this.tagOf(serverId);
    return this.clash.delayTest(tag, url, timeoutMs);
  }

  /**
   * Happ-style keep-alive latency through the given server. In probe mode each server has its own
   * local mixed inbound (parallel, no selector touch). While the real tunnel is connected, the
   * measurement goes through the tunnel itself: directly in TUN mode, via the local mixed inbound
   * in system-proxy mode; the selector is briefly moved to the target server (serialized with real
   * server switches) and restored afterwards.
   */
  async keepAliveDelay(serverId: string, url: string, timeoutMs: number): Promise<number> {
    if (!this.clash) throw new Error('core not running');
    const tag = this.tagOf(serverId);
    if (this.modeFlag === 'probe') {
      const port = this.keepAlivePorts.get(serverId);
      if (!port) throw new Error('keep-alive inbound missing');
      return keepAlivePing({ socksPort: port }, url, timeoutMs);
    }
    if (this.modeFlag === 'tunnel') {
      const connMode = this.opts.getState().settings.connectionMode;
      const socksPort = connMode === 'system-proxy' ? this.proxyPort : null;
      if (connMode === 'tun' || socksPort) {
        const clash = this.clash;
        return this.withSelector(async () => {
          let prev: string | null = null;
          try {
            prev = (await clash.getProxy('proxy')).now ?? null;
          } catch {
            /* ignore */
          }
          if (prev === null) throw new Error('selector state unknown');
          const switched = prev !== tag;
          if (switched) await clash.select('proxy', tag);
          try {
            return await keepAlivePing({ socksPort }, url, timeoutMs);
          } finally {
            if (switched && prev) {
              try {
                await clash.select('proxy', prev);
              } catch {
                /* ignore */
              }
            }
          }
        });
      }
    }
    throw new Error('keep-alive unavailable');
  }

  /** Keep-alive ping with a cold Clash URL-test as a safety net. */
  async pingDelay(serverId: string, url: string, timeoutMs: number): Promise<number> {
    try {
      return await this.keepAliveDelay(serverId, url, timeoutMs);
    } catch {
      return this.delayTest(serverId, url, timeoutMs);
    }
  }

  async getConnections(): Promise<ConnectionsState> {
    if (!this.clash) return { entries: [], uploadTotal: 0, downloadTotal: 0, at: Date.now() };
    return this.clash.connections();
  }

  async closeConnection(id: string): Promise<void> {
    await this.clash?.closeConnection(id);
  }

  async closeAllConnections(): Promise<void> {
    await this.clash?.closeAllConnections();
  }

  // ---------------------------------------------------------------- logs

  private pushLog(level: string, text: string): void {
    const line: LogLine = { ts: Date.now(), source: 'core', level, text };
    this.logs.lines.push(line);
    if (this.logs.lines.length > 600) this.logs.lines.splice(0, this.logs.lines.length - 600);
    this.opts.onLog?.(line);
  }

  private pushAppLog(level: string, text: string): void {
    const line: LogLine = { ts: Date.now(), source: 'app', level, text };
    this.logs.lines.push(line);
    if (this.logs.lines.length > 600) this.logs.lines.splice(0, this.logs.lines.length - 600);
    this.opts.onLog?.(line);
  }

  logApp(level: string, text: string): void {
    this.pushAppLog(level, text);
  }
}
