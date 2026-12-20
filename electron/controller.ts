// AppController — the glue between persisted data, profiles, sing-box core, the tunnel engine,
// traffic collector and the UI commands. Transport-agnostic (no Electron imports): main.ts wires
// windows/tray/dialogs to it via callbacks and events.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AppChoice,
  AppInfo,
  AppSettings,
  Bootstrap,
  CommandResult,
  ConnectionMode,
  ConnectionsState,
  EditSubscriptionInput,
  EngineEvent,
  ImportResult,
  LogLine,
  PingState,
  RendererCommand,
  RulesView,
  ServerProfile,
  Subscription,
  TrafficState,
  TunnelSnapshot,
  UpdateInfo,
} from '../shared/types';
import { DEFAULT_SETTINGS, MAX_UPDATE_INTERVAL_MIN } from '../shared/types';
import { systemClock, type EngineHost } from './core/ports';
import { TunnelEngine } from './core/engine';
import { ConnectivityMonitor } from './net/monitor';
import { sanitizeSettings, DataStore, type Identity } from './data/store';
import { CoreManager } from './singbox/core';
import { TrafficCollector } from './singbox/traffic';
import { parseLinks } from './profiles/links';
import {
  appendManualProfiles,
  mergeSubscriptionProfiles,
  newSubscriptionRecord,
} from './profiles/service';
import { fetchSubscriptionParsed, normalizeSubUrl, parseSubscriptionMeta } from './profiles/subscription';
import { ErrorReporter } from './analytics';

export interface ControllerOptions {
  dataDir: string;
  binDir: string;
  resourcesDir: string;
  systemLocale: string;
  appVersion: string;
  pickSavePath: (defaultName: string) => Promise<string | null>;
  pickOpenPath: () => Promise<string | null>;
  /** Running processes with icons for the per-app routing picker (desktop). */
  listAppChoices?: () => Promise<AppChoice[]>;
  /** Pick an executable file with its icon for a per-app routing rule (desktop). */
  pickExecutable?: () => Promise<AppChoice | null>;
  openExternal: (url: string) => void;
  setAutoStart: (on: boolean) => void;
  isElevated: () => boolean;
  /** True when the app can relaunch itself elevated (packaged Windows build). */
  canElevate?: () => boolean;
  /** Quit the app after an update installer has been launched. */
  quitApp?: () => void;
  /** Optional platform HTTP client (macOS uses Chromium net.fetch as a fallback for Node fetch). */
  httpFetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

function appDownloadsDir(): string {
  const home = process.env.HOME || os.homedir();
  const dir = path.join(home, 'Downloads');
  try {
    if (fs.existsSync(dir)) return dir;
  } catch {
    /* ignore */
  }
  return os.tmpdir();
}

/** Bundled sing-box executable name for this platform/arch (macOS ships both arch slices). */
function coreBinaryName(): string {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'sing-box-arm64' : 'sing-box-amd64';
  return 'sing-box.exe';
}

/** GitHub repository that hosts releases (auto-update source). */
export const UPDATE_REPO = 'doctorBax/dizo';

function versionParts(v: string): number[] {
  return v.replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const a = versionParts(candidate);
  const b = versionParts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

const PROBE_PHASES = ['connecting', 'connected', 'degraded', 'switching', 'reconnecting'];

export class AppController extends EventEmitter implements EngineHost {
  readonly opts: ControllerOptions;
  readonly store: DataStore;
  readonly core: CoreManager;
  readonly network: ConnectivityMonitor;
  readonly engine: TunnelEngine;
  readonly traffic: TrafficCollector;
  readonly reporter: ErrorReporter;
  private lastReportedFailure = '';
  private autoUpdateTimer: NodeJS.Timeout | null = null;
  private updating = new Set<string>();
  /** Bumped whenever subscriptions/servers are wholesale replaced or a subscription is removed. */
  private dataEpoch = 0;
  private dataBroadcastScheduled = false;
  private coreVersion: string | null = null;
  private disposed = false;
  private prevPhase: TunnelSnapshot['phase'] = 'disconnected';

  constructor(opts: ControllerOptions) {
    super();
    this.opts = opts;
    this.store = new DataStore(opts.dataDir, opts.binDir);
    // macOS port: TUN is not wired on macOS (it needs a privileged helper), so force system proxy
    // mode and a disabled kill switch even if an imported backup/config asked for TUN.
    if (process.platform === 'darwin') {
      this.store.dataRef.settings.connectionMode = 'system-proxy';
      this.store.dataRef.settings.killSwitch = false;
    }
    this.reporter = new ErrorReporter({
      appVersion: opts.appVersion,
      systemLocale: opts.systemLocale,
      enabled: () => this.store.dataRef.settings.sendErrorReports === true,
      language: () => this.store.dataRef.settings.language,
      fetcher: opts.httpFetch,
    });
    this.core = new CoreManager({
      binPath: path.join(opts.binDir, coreBinaryName()),
      binDir: opts.binDir,
      dataDir: opts.dataDir,
      getState: () => ({
        settings: this.store.dataRef.settings,
        servers: this.store.dataRef.servers,
        subscriptions: this.store.dataRef.subscriptions,
      }),
      onCoreChange: (client) => {
        if (this.core.mode() === 'tunnel' || client === null) this.traffic.attach(client);
      },
      onProxyPort: () => {
        /* port is read through getProxyPort() */
      },
      onLog: (line) => {
        if (line.level !== 'error') return;
        const source = line.source === 'core' ? 'core' : line.text.startsWith('subscription') ? 'subscription' : 'app';
        this.reporter.report(source, line.text);
      },
    });
    this.core.recoverCrashProxy();

    this.network = new ConnectivityMonitor();
    this.traffic = new TrafficCollector({
      loadDaily: () => this.store.loadDailyTraffic(),
      saveDaily: (d) => this.store.saveDailyTraffic(d),
      onState: (s) => this.emit('traffic', s),
      isSessionActive: () => {
        const s = this.engine?.getSnapshot();
        return !!s && s.networkOnline && PROBE_PHASES.includes(s.phase);
      },
    });
    this.engine = new TunnelEngine(this, this.core, this.network, systemClock);
    this.engine.onSettingsChanged();
  }

  start(): void {
    // Network monitor starts when the engine/subscribes; ConnectivityMonitor auto-starts on onChange.
    void this.network.checkNow().then(() => {
      const snap = this.engine.getSnapshot();
      this.emit('snapshot', snap);
      this.emit('ping', this.engine.getPing());
    });
    // Subscription auto-update loop.
    this.autoUpdateTimer = setInterval(() => void this.runAutoUpdates(), 5 * 60_000);
    setTimeout(() => void this.runAutoUpdates(), 20_000);
  }

  dispose(): void {
    this.disposed = true;
    if (this.autoUpdateTimer) clearInterval(this.autoUpdateTimer);
    this.engine.dispose();
    this.traffic.dispose();
    this.network.stop();
    this.store.flush();
  }

  // ================================================================ EngineHost

  now(): number {
    return Date.now();
  }

  getSettings(): AppSettings {
    return this.store.dataRef.settings;
  }

  getServers(): ServerProfile[] {
    return this.store.dataRef.servers;
  }

  getSubscriptions(): Subscription[] {
    return this.store.dataRef.subscriptions;
  }

  getProxyPort(): number | null {
    return this.core.getProxyPort();
  }

  getCoreVersion(): string | null {
    return this.coreVersion;
  }

  updateServer(id: string, patch: Partial<ServerProfile>): void {
    const arr = this.store.dataRef.servers;
    const i = arr.findIndex((s) => s.id === id);
    if (i < 0) return;
    arr[i] = { ...arr[i], ...patch };
    this.store.save();
    this.scheduleDataBroadcast();
  }

  setLastServer(id: string | null): void {
    if (this.store.dataRef.settings.lastServerId === id) return;
    this.store.dataRef.settings.lastServerId = id;
    this.store.save();
    // Keep the renderer's settings in sync (e.g. «Сбросить настройки» must not write a stale id back).
    this.scheduleDataBroadcast();
  }

  emitSnapshot(s: TunnelSnapshot): void {
    // Session lifecycle hooks for the traffic collector.
    if (s.phase === 'connecting' && this.prevPhase !== 'connecting' && this.prevPhase !== 'switching' && this.prevPhase !== 'reconnecting') {
      this.traffic.resetSession();
    }
    if (this.prevPhase === 'connected' && s.phase !== 'connected' && s.phase !== 'degraded' && s.phase !== 'switching') {
      // leaving an active session
    }
    this.prevPhase = s.phase;
    this.coreVersion = s.coreVersion ?? this.coreVersion;
    if (s.lastError) {
      const key = `${s.phase}|${s.lastError}|${s.phaseSince}`;
      if (s.phase === 'failed' && key !== this.lastReportedFailure) {
        this.lastReportedFailure = key;
        this.reporter.report('tunnel', `tunnel ${s.phase}: ${s.lastError}`, { phase: s.phase });
      }
    } else {
      this.lastReportedFailure = '';
    }
    this.emit('snapshot', s);
  }

  emitPing(p: PingState): void {
    this.emit('ping', p);
  }

  emitEvent(_e: EngineEvent): void {
    /* events are part of the snapshot */
  }

  log(_level: string, text: string): void {
    this.core.logApp(_level, text);
  }

  dataChanged(): void {
    this.store.save();
    this.scheduleDataBroadcast();
  }

  emitPingProgress(done: number, total: number, running: boolean): void {
    this.emit('progress', { done, total, running });
  }

  // ================================================================ bootstrap

  getRules(): RulesView {
    return this.core.getRulesView();
  }

  getAppInfo(): AppInfo {
    return {
      version: this.opts.appVersion,
      coreVersion: this.core.getVersion(),
      platform: process.platform,
      dataDir: this.opts.dataDir,
      systemLocale: this.opts.systemLocale,
      isElevated: this.opts.isElevated(),
    };
  }

  getBootstrap(): Bootstrap {
    return {
      settings: { ...this.store.dataRef.settings },
      servers: this.store.dataRef.servers.map((s) => ({ ...s })),
      subscriptions: this.store.dataRef.subscriptions.map((s) => ({ ...s })),
      tunnel: this.engine.getSnapshot(),
      ping: this.engine.getPing(),
      traffic: this.traffic.getState(),
      appInfo: this.getAppInfo(),
      rules: this.getRules(),
    };
  }

  private dataPayload() {
    return {
      servers: this.store.dataRef.servers.map((s) => ({ ...s })),
      subscriptions: this.store.dataRef.subscriptions.map((s) => ({ ...s })),
      settings: { ...this.store.dataRef.settings },
      rules: this.getRules(),
    };
  }

  private scheduleDataBroadcast(): void {
    if (this.dataBroadcastScheduled) return;
    this.dataBroadcastScheduled = true;
    setTimeout(() => {
      this.dataBroadcastScheduled = false;
      if (this.disposed) return;
      this.emit('data', this.dataPayload());
    }, 40);
  }

  private broadcastDataNow(): void {
    this.emit('data', this.dataPayload());
  }

  // ================================================================ commands

  async handleCommand(cmd: RendererCommand): Promise<CommandResult> {
    try {
      switch (cmd.type) {
        case 'connect':
          if (this.store.dataRef.settings.connectionMode === 'tun' && !this.opts.isElevated()) {
            return { ok: false, error: 'tun_needs_admin' };
          }
          void this.engine.connect();
          return { ok: true };
        case 'disconnect':
          void this.engine.disconnect();
          return { ok: true };
        case 'toggle':
          if (!this.engine.isActive() && this.store.dataRef.settings.connectionMode === 'tun' && !this.opts.isElevated()) {
            return { ok: false, error: 'tun_needs_admin' };
          }
          void this.engine.toggle();
          return { ok: true };
        case 'selectServer':
          void this.engine.selectServer(cmd.serverId);
          return { ok: true };
        case 'remeasurePing':
          void this.engine.remeasurePing();
          return { ok: true };
        case 'pingAll':
          void this.engine.pingAll();
          return { ok: true };
        case 'pingServer':
          void this.engine.pingServer(cmd.serverId);
          return { ok: true };
        case 'addSubscription':
          return await this.addSubscription(cmd.input);
        case 'editSubscription':
          return await this.editSubscription(cmd.subscriptionId, cmd.patch);
        case 'updateSubscription':
          return await this.updateSubscription(cmd.subscriptionId);
        case 'updateAllSubscriptions': {
          const subs = this.store.dataRef.subscriptions;
          for (const sub of subs) await this.updateSubscription(sub.id);
          return { ok: true };
        }
        case 'removeSubscription':
          return await this.removeSubscription(cmd.subscriptionId);
        case 'importLinks':
          return this.importLinks(cmd.text);
        case 'importFromFile':
          return await this.importFromFile();
        case 'addManualServer':
          return this.addManualServer(cmd.text, cmd.name);
        case 'togglePin':
          return this.toggleServerFlag(cmd.serverId, 'pinned');
        case 'toggleHide':
          return await this.toggleServerFlag(cmd.serverId, 'hidden');
        case 'removeServer':
          return await this.removeServer(cmd.serverId);
        case 'updateSettings':
          return await this.updateSettings(cmd.patch);
        case 'getConnections': {
          const data: ConnectionsState = await this.core.getConnections();
          return { ok: true, data };
        }
        case 'closeConnection':
          await this.core.closeConnection(cmd.id);
          return { ok: true };
        case 'closeAllConnections':
          await this.core.closeAllConnections();
          return { ok: true };
        case 'getLogs': {
          const data: LogLine[] = this.core.getLogs();
          return { ok: true, data };
        }
        case 'getRules':
          return { ok: true, data: this.getRules() };
        case 'listAppChoices':
          return { ok: true, data: (await this.opts.listAppChoices?.()) ?? [] };
        case 'pickExecutable':
          return { ok: true, data: (await this.opts.pickExecutable?.()) ?? null };
        case 'exportData':
          return await this.exportData();
        case 'importData':
          return await this.importData();
        case 'openExternal':
          if (/^https?:\/\//i.test(cmd.url)) this.opts.openExternal(cmd.url);
          return { ok: true };
        case 'windowTheme':
          this.emit('windowTheme', cmd.theme);
          return { ok: true };
        case 'checkUpdate':
          return await this.checkUpdate();
        case 'installUpdate':
          return await this.installUpdate(cmd.url);
        default:
          return { ok: false, error: 'unknown command' };
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // ================================================================ updates

  private async checkUpdate(): Promise<CommandResult> {
    const current = this.opts.appVersion;
    const base: UpdateInfo = {
      current,
      latest: current,
      available: false,
      url: null,
      assetUrl: null,
      assetName: null,
      notes: null,
      error: null,
    };
    try {
      const res = await (this.opts.httpFetch ?? fetch)(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
        headers: { 'User-Agent': 'Dizo-Updater', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) return { ok: true, data: base };
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const j = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
        body?: string;
        assets?: { name?: string; browser_download_url?: string }[];
      };
      const latest = String(j.tag_name ?? '').replace(/^v/i, '');
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      const assetPattern =
        process.platform === 'darwin'
          ? new RegExp(`^Dizo-.*-${arch}\\.dmg$`, 'i')
          : /^Dizo-Setup-.*\.exe$/i;
      const assets = Array.isArray(j.assets) ? j.assets : [];
      const asset =
        assets.find((a) => assetPattern.test(String(a.name ?? ''))) ??
        (process.platform === 'darwin' ? assets.find((a) => /^Dizo-.*\.dmg$/i.test(String(a.name ?? ''))) : undefined);
      const available = !!latest && isNewerVersion(latest, current);
      return {
        ok: true,
        data: {
          current,
          latest: latest || current,
          available,
          url: j.html_url ?? null,
          assetUrl: asset?.browser_download_url ?? null,
          assetName: asset?.name ?? null,
          notes: j.body ?? null,
          error: null,
        } satisfies UpdateInfo,
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private async installUpdate(url: string): Promise<CommandResult> {
    if (!/^https:\/\/(github\.com|objects\.githubusercontent\.com|github-releases\.githubusercontent\.com)\//i.test(url)) {
      return { ok: false, error: 'bad_update_url' };
    }
    try {
      const isMac = process.platform === 'darwin';
      const fileName = path.basename(new URL(url).pathname).replace(/[^A-Za-z0-9._-]/g, '_') || (isMac ? 'Dizo.dmg' : 'Dizo-Setup.exe');
      const dest = path.join(isMac ? appDownloadsDir() : os.tmpdir(), fileName);
      this.core.logApp('info', `downloading update: ${fileName}`);
      const res = await (this.opts.httpFetch ?? fetch)(url, {
        headers: { 'User-Agent': 'Dizo-Updater' },
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1024) return { ok: false, error: 'empty_update' };
      fs.writeFileSync(dest, buf);
      if (isMac) {
        // Unsigned/ad-hoc macOS builds cannot replace themselves silently: open the DMG in Finder
        // so the user can drag Dizo into Applications, then quit themselves before relaunching.
        this.core.logApp('info', `opening update image: ${dest}`);
        const child = spawn('open', [dest], { detached: true, stdio: 'ignore' });
        child.unref();
        return { ok: true, data: { manualInstall: true } };
      }
      this.core.logApp('info', `running installer: ${dest}`);
      const child = spawn(dest, ['/S'], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => this.opts.quitApp?.(), 900);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // ================================================================ settings

  private async updateSettings(patch: Partial<AppSettings>): Promise<CommandResult> {
    const prev = this.store.dataRef.settings;
    const candidate: Partial<AppSettings> = { ...prev, ...patch };
    if (patch.rulesConfig) candidate.rulesConfig = { ...prev.rulesConfig, ...patch.rulesConfig };
    // Backward compatibility: old callers/backups set the boolean greenAccent instead of accentColor.
    if (patch.greenAccent !== undefined && patch.accentColor === undefined) {
      candidate.accentColor = patch.greenAccent ? 'green' : 'mono';
    }
    const next = sanitizeSettings(candidate);
    if (process.platform === 'darwin') {
      next.connectionMode = 'system-proxy';
      next.killSwitch = false;
    }
    const modeChanged = next.connectionMode !== prev.connectionMode;
    const routingChanged = next.routingMode !== prev.routingMode;
    // Toggling a rule only changes the running config in "rules" mode (smart is a fixed preset).
    const rulesChanged =
      next.routingMode === 'rules' &&
      prev.routingMode === 'rules' &&
      (Object.keys(next.rulesConfig) as (keyof AppSettings['rulesConfig'])[]).some(
        (k) => next.rulesConfig[k] !== prev.rulesConfig[k],
      );
    const customChanged =
      JSON.stringify(next.customRules) !== JSON.stringify(prev.customRules) &&
      (next.routingMode === 'smart' || next.routingMode === 'rules') &&
      (prev.routingMode === 'smart' || prev.routingMode === 'rules');
    const appsChanged = JSON.stringify(next.appRules) !== JSON.stringify(prev.appRules);
    const killChanged = next.killSwitch !== prev.killSwitch && next.connectionMode === 'tun';
    if (modeChanged && next.connectionMode === 'tun' && !this.opts.isElevated()) {
      const canElevate = this.opts.canElevate?.() ?? false;
      this.core.logApp('warn', canElevate ? 'TUN needs elevation: requesting UAC relaunch' : 'TUN rejected: administrator rights are required');
      if (canElevate) {
        // Persist the choice so the elevated instance starts in TUN mode; main relaunches us.
        this.store.dataRef.settings = next;
        this.store.save();
        this.broadcastDataNow();
      }
      // Otherwise nothing is saved: the setting simply stays on the previous mode.
      return { ok: false, error: 'tun_needs_admin' };
    }
    this.store.dataRef.settings = next;
    this.store.save();
    if ('autoStart' in patch && patch.autoStart !== prev.autoStart) {
      try {
        this.opts.setAutoStart(!!next.autoStart);
      } catch (e) {
        this.core.logApp('warn', `autostart failed: ${String(e)}`);
      }
    }
    this.engine.onSettingsChanged();
    this.broadcastDataNow();
    if (modeChanged || routingChanged || rulesChanged || customChanged || appsChanged || killChanged) {
      // Reconnect from any active phase so the new inbound (mixed ↔ tun) / routing rules take effect.
      if (this.engine.isActive()) {
        this.core.logApp(
          'info',
          modeChanged
            ? `mode → ${next.connectionMode}, reconnecting`
            : routingChanged
              ? `routing → ${next.routingMode}, reconnecting`
              : rulesChanged
                ? `rules → ${JSON.stringify(next.rulesConfig)}, reconnecting`
                : customChanged
                  ? `custom rules → ${next.customRules.length} rule(s), reconnecting`
                  : killChanged
                  ? `kill switch → ${next.killSwitch ? 'on' : 'off'}, reconnecting`
                  : `app rules → ${next.appRules.length} rule(s), reconnecting`,
        );
        await this.engine.disconnect();
        await this.engine.connect();
        this.broadcastDataNow();
      }
    }
    return { ok: true };
  }

  // ================================================================ subscriptions

  private pickFallbackServer(): string | null {
    const visible = this.store.dataRef.servers.filter((s) => !s.hidden);
    if (!visible.length) return null;
    const pinned = visible.find((s) => s.pinned);
    return (pinned ?? visible[0]).id;
  }

  private ensureSelectedServer(): void {
    const s = this.store.dataRef.settings;
    const servers = this.store.dataRef.servers;
    if (!s.lastServerId || !servers.some((x) => x.id === s.lastServerId && !x.hidden)) {
      s.lastServerId = this.pickFallbackServer();
    }
  }

  private async addSubscription(input: {
    url: string;
    name?: string;
    userAgentPreset?: Subscription['userAgentPreset'];
    customUserAgent?: string | null;
    sendHwid?: boolean;
    allowInsecureHttp?: boolean;
    autoUpdate?: boolean;
    updateIntervalMin?: number;
  }): Promise<CommandResult> {
    const allowHttp = !!input.allowInsecureHttp;
    const norm = normalizeSubUrl(input.url, allowHttp);
    if (!norm.ok) return { ok: false, error: norm.error };
    const draft = newSubscriptionRecord({ ...input, url: norm.url, allowInsecureHttp: allowHttp });
    let res;
    let parsed;
    try {
      const fetched = await fetchSubscriptionParsed(draft, this.store.dataRef.identity, this.opts.systemLocale, this.opts.httpFetch);
      res = fetched.res;
      parsed = fetched.parsed;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.core.logApp('error', `subscription fetch failed: ${msg}`);
      return { ok: false, error: msg };
    }
    const meta = parseSubscriptionMeta(res.headers, res.body);
    if (parsed.profiles.length === 0) {
      const detail = parsed.errors[0] ? ` (${parsed.errors[0]})` : '';
      return { ok: false, error: `Серверы не найдены в ответе подписки${detail}` };
    }
    draft.name = input.name?.trim() || meta.title || 'Подписка';
    draft.lastUpdatedAt = Date.now();
    draft.expireAt = meta.expireAt;
    draft.totalBytes = meta.totalBytes;
    draft.usedBytes = meta.usedBytes;
    draft.routing = parsed.routing ?? null;
    if (meta.updateIntervalMin) draft.updateIntervalMin = meta.updateIntervalMin;

    const merged = mergeSubscriptionProfiles(this.store.dataRef.servers, draft.id, parsed.profiles);
    this.store.dataRef.subscriptions.push(draft);
    this.store.dataRef.servers = merged.servers;
    if (!this.store.dataRef.settings.lastServerId) this.store.dataRef.settings.lastServerId = merged.servers.find((s) => s.subscriptionId === draft.id)?.id ?? null;
    this.engine.onDataChanged();
    this.store.saveNow();
    this.broadcastDataNow();
    this.emit('snapshot', this.engine.getSnapshot());
    const data: ImportResult = { ok: true, added: merged.added, skipped: merged.skipped, subscriptionId: draft.id };
    return { ok: true, data };
  }

  private async editSubscription(id: string, patch: EditSubscriptionInput): Promise<CommandResult> {
    const sub = this.store.dataRef.subscriptions.find((s) => s.id === id);
    if (!sub) return { ok: false, error: 'Подписка не найдена' };
    const hadError = !!sub.lastError;
    let refresh = false;
    const nextAllowHttp = patch.allowInsecureHttp !== undefined ? !!patch.allowInsecureHttp : sub.allowInsecureHttp;
    if (patch.url !== undefined) {
      const norm = normalizeSubUrl(patch.url, nextAllowHttp);
      if (!norm.ok) return { ok: false, error: norm.error };
      if (norm.url !== sub.url) {
        sub.url = norm.url;
        refresh = true;
      }
    } else if (!nextAllowHttp && /^http:/i.test(sub.url)) {
      return { ok: false, error: 'Ссылка без TLS запрещена (включите «Разрешить HTTP» в дополнительных настройках)' };
    }
    if (nextAllowHttp !== sub.allowInsecureHttp) {
      sub.allowInsecureHttp = nextAllowHttp;
      refresh = true;
    }
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (name) sub.name = name;
    }
    if (patch.userAgentPreset !== undefined) {
      const preset = ['dizo', 'happ', 'incy', 'v2rayn', 'clash', 'custom'].includes(patch.userAgentPreset) ? patch.userAgentPreset : sub.userAgentPreset;
      const custom = preset === 'custom' ? (patch.customUserAgent ?? sub.customUserAgent ?? '').trim() || null : null;
      if (preset !== sub.userAgentPreset || custom !== sub.customUserAgent) refresh = true;
      sub.userAgentPreset = preset;
      sub.customUserAgent = custom;
    } else if (patch.customUserAgent !== undefined && sub.userAgentPreset === 'custom') {
      const custom = (patch.customUserAgent ?? '').trim() || null;
      if (custom !== sub.customUserAgent) refresh = true;
      sub.customUserAgent = custom;
    }
    if (patch.sendHwid !== undefined && !!patch.sendHwid !== sub.sendHwid) {
      sub.sendHwid = !!patch.sendHwid;
      refresh = true;
    }
    if (patch.autoUpdate !== undefined) sub.autoUpdate = !!patch.autoUpdate;
    if (patch.updateIntervalMin !== undefined && Number.isFinite(patch.updateIntervalMin)) {
      sub.updateIntervalMin = Math.max(1, Math.min(MAX_UPDATE_INTERVAL_MIN, Math.round(patch.updateIntervalMin)));
    }
    sub.lastError = null;
    this.store.saveNow();
    this.broadcastDataNow();
    if (refresh || hadError) {
      // If a previous refresh for this subscription is still running (it may be using the old
      // URL/headers), wait for it to finish so the edited settings are actually fetched again.
      const deadline = Date.now() + 90_000;
      while (this.updating.has(id) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return await this.updateSubscription(id);
    }
    return { ok: true };
  }

  private async updateSubscription(id: string): Promise<CommandResult> {
    const sub = this.store.dataRef.subscriptions.find((s) => s.id === id);
    if (!sub) return { ok: false, error: 'Подписка не найдена' };
    if (this.updating.has(id)) return { ok: true };
    const epoch = this.dataEpoch;
    const stillValid = () => epoch === this.dataEpoch && this.store.dataRef.subscriptions.includes(sub);
    this.updating.add(id);
    try {
      const fetched = await fetchSubscriptionParsed(sub, this.store.dataRef.identity, this.opts.systemLocale, this.opts.httpFetch);
      const res = fetched.res;
      const parsed = fetched.parsed;
      // The subscription may have been deleted or the data replaced while the request was in flight.
      if (!stillValid()) return { ok: true };
      const meta = parseSubscriptionMeta(res.headers, res.body);
      if (parsed.profiles.length === 0) {
        throw new Error(parsed.errors[0] ? `Серверы не найдены (${parsed.errors[0]})` : 'Серверы не найдены в ответе');
      }
      const prevIds = this.store.dataRef.servers.filter((s) => s.subscriptionId === id).map((s) => s.id);
      const merged = mergeSubscriptionProfiles(this.store.dataRef.servers, id, parsed.profiles);
      const nextIds = new Set(merged.servers.map((s) => s.id));
      const removedIds = prevIds.filter((x) => !nextIds.has(x));
      this.store.dataRef.servers = merged.servers;
      sub.lastError = null;
      sub.lastUpdatedAt = Date.now();
      if (meta.title && (sub.name === 'Подписка' || !sub.name)) sub.name = meta.title;
      sub.expireAt = meta.expireAt ?? sub.expireAt;
      sub.totalBytes = meta.totalBytes ?? sub.totalBytes;
      sub.usedBytes = meta.usedBytes ?? sub.usedBytes;
      sub.routing = parsed.routing ?? null;
      if (meta.updateIntervalMin) sub.updateIntervalMin = meta.updateIntervalMin;
      const snapNow = this.engine.getSnapshot();
      const affected =
        removedIds.length > 0 && ((!!snapNow.serverId && removedIds.includes(snapNow.serverId)) || (!!snapNow.targetServerId && removedIds.includes(snapNow.targetServerId)));
      if (affected) {
        // A refresh dropped the active server (or the in-flight switch target): retarget the live tunnel.
        await this.afterServersRemoved(removedIds, snapNow.serverId);
      } else {
        this.ensureSelectedServer();
        this.engine.onDataChanged();
        this.store.saveNow();
        this.broadcastDataNow();
        this.emit('snapshot', this.engine.getSnapshot());
      }
      const data: ImportResult = { ok: true, added: merged.added, skipped: merged.skipped, subscriptionId: id };
      return { ok: true, data };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.core.logApp('error', `subscription refresh failed: ${msg}`);
      if (!stillValid()) return { ok: true };
      sub.lastError = msg;
      this.store.saveNow();
      this.broadcastDataNow();
      return { ok: false, error: msg };
    } finally {
      this.updating.delete(id);
    }
  }

  private async runAutoUpdates(): Promise<void> {
    if (this.disposed) return;
    const now = Date.now();
    for (const sub of this.store.dataRef.subscriptions) {
      if (!sub.autoUpdate) continue;
      const due = sub.lastUpdatedAt == null || now - sub.lastUpdatedAt >= sub.updateIntervalMin * 60_000;
      if (due && !this.updating.has(sub.id)) {
        await this.updateSubscription(sub.id);
      }
    }
  }

  private async removeSubscription(id: string): Promise<CommandResult> {
    const idx = this.store.dataRef.subscriptions.findIndex((s) => s.id === id);
    if (idx < 0) return { ok: false, error: 'Подписка не найдена' };
    this.dataEpoch++;
    const currentId = this.engine.getSnapshot().serverId;
    const removed = this.store.dataRef.servers.filter((s) => s.subscriptionId === id);
    this.store.dataRef.subscriptions.splice(idx, 1);
    this.store.dataRef.servers = this.store.dataRef.servers.filter((s) => s.subscriptionId !== id);
    await this.afterServersRemoved(removed.map((s) => s.id), currentId);
    return { ok: true };
  }

  private async afterServersRemoved(removedIds: string[], currentId: string | null): Promise<void> {
    this.ensureSelectedServer();
    const snap = this.engine.getSnapshot();
    // An in-flight switch may already be heading to a server that is being removed/hidden right now.
    const affected = (!!currentId && removedIds.includes(currentId)) || (!!snap.targetServerId && removedIds.includes(snap.targetServerId));
    const fallback = this.pickFallbackServer();
    if (affected) {
      if (!fallback) {
        if (this.engine.isActive()) await this.engine.disconnect();
      } else if (this.engine.isActive() && !['connected', 'degraded'].includes(snap.phase)) {
        // The engine's onDataChanged only retargets live tunnels; handle busy phases here.
        await this.engine.selectServer(fallback);
      }
    }
    this.engine.onDataChanged();
    this.store.saveNow();
    this.broadcastDataNow();
    this.emit('snapshot', this.engine.getSnapshot());
  }

  // ================================================================ manual imports

  private importParsed(text: string, nameOverride?: string): CommandResult {
    const parsed = parseLinks(text);
    if (parsed.profiles.length === 0) {
      return { ok: false, error: `Серверы не найдены${parsed.errors[0] ? `: ${parsed.errors[0]}` : ''}` };
    }
    if (nameOverride && parsed.profiles.length === 1) parsed.profiles[0].name = nameOverride;
    const appended = appendManualProfiles(this.store.dataRef.servers, parsed.profiles);
    this.store.dataRef.servers = appended.servers;
    this.ensureSelectedServer();
    this.engine.onDataChanged();
    this.store.saveNow();
    this.broadcastDataNow();
    this.emit('snapshot', this.engine.getSnapshot());
    const data: ImportResult = { ok: true, added: appended.added, skipped: appended.skipped };
    return { ok: true, data };
  }

  private importLinks(text: string): CommandResult {
    return this.importParsed(text);
  }

  private addManualServer(text: string, name?: string): CommandResult {
    return this.importParsed(text, name?.trim() || undefined);
  }

  private async importFromFile(): Promise<CommandResult> {
    const file = await this.opts.pickOpenPath();
    if (!file) return { ok: false, error: 'cancelled' };
    try {
      const stat = fs.statSync(file);
      if (stat.size > 8 * 1024 * 1024) return { ok: false, error: 'Файл слишком большой' };
      const text = fs.readFileSync(file, 'utf8');
      return this.importParsed(text);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private async toggleServerFlag(id: string, flag: 'pinned' | 'hidden'): Promise<CommandResult> {
    const s = this.store.dataRef.servers.find((x) => x.id === id);
    if (!s) return { ok: false, error: 'not_found' };
    s[flag] = !s[flag];
    if (flag === 'hidden' && s.hidden) {
      await this.afterServersRemoved([id], this.engine.getSnapshot().serverId);
    } else {
      this.store.saveNow();
      this.broadcastDataNow();
    }
    return { ok: true };
  }

  private async removeServer(id: string): Promise<CommandResult> {
    const idx = this.store.dataRef.servers.findIndex((s) => s.id === id);
    if (idx < 0) return { ok: false, error: 'not_found' };
    this.store.dataRef.servers.splice(idx, 1);
    await this.afterServersRemoved([id], this.engine.getSnapshot().serverId);
    return { ok: true };
  }

  // ================================================================ backup

  private async exportData(): Promise<CommandResult> {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const target = await this.opts.pickSavePath(`dizo-backup-${stamp}.json`);
    if (!target) return { ok: false, error: 'cancelled' };
    const payload = {
      app: 'dizo',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: this.store.dataRef.settings,
      subscriptions: this.store.dataRef.subscriptions,
      servers: this.store.dataRef.servers,
    };
    try {
      fs.writeFileSync(target, JSON.stringify(payload, null, 2));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  private async importData(): Promise<CommandResult> {
    const file = await this.opts.pickOpenPath();
    if (!file) return { ok: false, error: 'cancelled' };
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return { ok: false, error: 'Файл не является корректным JSON' };
    }
    if (!j || typeof j !== 'object' || !Array.isArray(j.servers)) {
      return { ok: false, error: 'Не похоже на резервную копию Dizo' };
    }
    if (this.engine.isActive()) await this.engine.disconnect();
    this.dataEpoch++;
    const lastId = (j.settings as Partial<AppSettings> | undefined)?.lastServerId ?? null;
    this.store.replaceData({
      settings: { ...DEFAULT_SETTINGS, ...(j.settings as Partial<AppSettings> | undefined), lastServerId: lastId },
      subscriptions: Array.isArray(j.subscriptions) ? (j.subscriptions as Subscription[]) : [],
      servers: j.servers as ServerProfile[],
    });
    // Apply the side effects that normally accompany settings changes.
    const s = this.store.dataRef.settings;
    if (s.connectionMode === 'tun' && !this.opts.isElevated()) s.connectionMode = 'system-proxy';
    try {
      this.opts.setAutoStart(!!s.autoStart);
    } catch (e) {
      this.core.logApp('warn', `autostart failed: ${String(e)}`);
    }
    this.ensureSelectedServer();
    this.engine.onSettingsChanged();
    this.engine.onDataChanged();
    this.store.saveNow();
    this.broadcastDataNow();
    this.emit('snapshot', this.engine.getSnapshot());
    return { ok: true };
  }

  /** Called by main on quit: stop everything synchronously-safe. */
  async shutdown(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.engine.disconnect();
    } catch {
      /* ignore */
    }
    this.dispose();
  }
}
