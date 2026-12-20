// Android implementation of the desktop UI's DizoBridge contract (window.dizo).
//
// The Android WebView renders the exact same React app as Windows (src/App.tsx); this module is
// what the Electron main process would otherwise be: it owns the persisted data (localStorage),
// builds sing-box configs with the shared builder, drives the native VpnService / ProbeRunner via
// DizoNative, implements failover health checks, subscription fetching/auto-updates, the Clash
// API traffic inspector, backup export/import and app logs — and maps all of it into the
// TunnelSnapshot / PingState / TrafficState / ConnectionsState shapes the UI renders.

import {
  MAX_UPDATE_INTERVAL_MIN,
  DEFAULT_SETTINGS,
  normalizeAccent,
  normalizeAppRules,
  normalizeCustomRules,
  normalizeRuleToggles,
  normalizeSubRouteRules,
  type AddSubscriptionInput,
  type AppInfo,
  type AppSettings,
  type Bootstrap,
  type CommandResult,
  type ConnectionEntry,
  type ConnectionsState,
  type DailyTraffic,
  type DizoBridge,
  type EditSubscriptionInput,
  type EngineEvent,
  type ImportResult,
  type LogLine,
  type PingAllProgress,
  type PingState,
  type RendererCommand,
  type RoutingMode,
  type RulesView,
  type ServerProfile,
  type Subscription,
  type SwitchReason,
  type TrafficPoint,
  type TrafficState,
  type TunnelPhase,
  type TunnelSnapshot,
  type UaPreset,
  type UpdateInfo,
} from '../../../shared/types';
import type { Identity } from '../../../electron/data/store';
import { parseLinks } from '../../../electron/profiles/links';
import {
  buildSubscriptionHeaders,
  normalizeSubUrl,
  parseSubscriptionMeta,
  stripIdentityHeaders,
} from '../../../electron/profiles/subscription';
import { appendManualProfiles, mergeSubscriptionProfiles, newSubscriptionRecord } from '../../../electron/profiles/service';
import { buildConfig, pickSubscriptionRules, PROBE_URL_PRIMARY, routePlan, serverTag } from '../../../electron/singbox/config';
import { ANALYTICS_ENDPOINT, buildAnalyticsPayload } from '../../../shared/analytics';

interface NativeInfo {
  version: string;
  coreVersion: string;
  filesDir: string;
  sdkInt: number;
  locale: string;
  model: string;
}

interface HttpResult {
  id: string;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  error?: string;
}

interface DizoNative {
  getInfo(): string;
  httpFetch(id: string, url: string, headersJson: string, timeoutMs?: number): void;
  httpDelete?(id: string, url: string, headersJson: string, timeoutMs?: number): void;
  copyToClipboard?(text: string): void;
  readClipboard?(): string;
  openUrl?(url: string): void;
  setTheme?(dark: boolean): void;
  setServerName?(name: string): void;
  vpnStart(id: string, configJson: string, clashPort: number, killSwitch?: boolean): void;
  vpnStop(): void;
  vpnStatus(): string;
  networkStatus?(): boolean;
  probeStart(id: string, configJson: string, clashPort: number, secret: string, targetsJson: string): void;
  reportError?(url: string, json: string): void;
  listApps?(): string;
  installUpdate?(url: string): void;
  exitApp(): void;
}

declare global {
  interface Window {
    DizoNative?: DizoNative;
    __dizoFromNative?: (type: string, payload: string) => void;
    __dizoBack?: () => void;
    __dizoTileToggle?: () => void;
    __dizoResume?: () => void;
    __dizoTestHooks?: Record<string, unknown>;
  }
}

type NativeVpnState = 'disconnected' | 'connecting' | 'connected' | 'disconnecting' | 'failed';

const STORE_KEY = 'dizo.android.v1';
const ERR_NOT_BACKUP = 'Не похоже на резервную копию Dizo';
const ERR_BAD_JSON = 'Файл не является корректным JSON';

function randomHex(n: number): string {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  let s = '';
  for (let i = 0; i < n; i++) s += a[i].toString(16).padStart(2, '0');
  return s;
}

function randomId(prefix: string, bytes: number): string {
  return prefix + randomHex(bytes);
}

function newIdentity(): Identity {
  const arr = new Uint32Array(20);
  crypto.getRandomValues(arr);
  let userId = '';
  for (let i = 0; i < 20; i++) userId += String(arr[i] % 10);
  if (userId[0] === '0') userId = '1' + userId.slice(1);
  return { userId, hwid: randomHex(8) };
}

function cloneServers(list: ServerProfile[]): ServerProfile[] {
  return list.map((s) => ({ ...s }));
}

function cloneSubs(list: Subscription[]): Subscription[] {
  return list.map((s) => ({ ...s }));
}

function dateKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function sanitizeSettings(input: (Partial<AppSettings> & { selectedId?: unknown }) | null | undefined): AppSettings {
  const src = (input && typeof input === 'object' ? input : {}) as Partial<AppSettings> & { selectedId?: unknown };
  const s: AppSettings = { ...DEFAULT_SETTINGS, ...src } as AppSettings;
  if (!['auto', 'dark', 'light'].includes(s.theme)) s.theme = 'auto';
  if (!['top', 'thumb'].includes(s.buttonPlacement)) s.buttonPlacement = 'top';
  if (!['system', 'ru', 'en'].includes(s.language)) s.language = 'system';
  if (!['smart', 'all', 'rules', 'subscription'].includes(s.routingMode)) s.routingMode = 'smart';
  s.rulesConfig = normalizeRuleToggles(src.rulesConfig);
  s.customRules = normalizeCustomRules(src.customRules);
  s.appRules = normalizeAppRules(src.appRules);
  s.killSwitch = !!src.killSwitch;
  s.autoReconnect = src.autoReconnect !== false;
  s.accentColor = normalizeAccent((src as Partial<AppSettings>).accentColor, (src as Partial<AppSettings>).greenAccent);
  // The previous Android UI stored the selection under `selectedId`; migrate it.
  if (typeof src.selectedId === 'string' && !src.lastServerId) s.lastServerId = src.selectedId;
  s.lastServerId = typeof s.lastServerId === 'string' ? s.lastServerId : null;
  s.greenAccent = s.accentColor !== 'mono';
  s.failover = src.failover !== false;
  s.showInspector = src.showInspector !== false;
  // Android-only transport: VpnService is always a TUN; there is no tray or OS autostart.
  s.connectionMode = 'tun';
  s.closeToTray = false;
  s.autoStart = false;
  s.sendErrorReports = src.sendErrorReports === true;
  return s;
}

function sanitizeServers(list: unknown): ServerProfile[] {
  if (!Array.isArray(list)) return [];
  const out: ServerProfile[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Partial<ServerProfile>;
    if (typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.server !== 'string' || typeof s.outbound !== 'object' || s.outbound == null) continue;
    out.push({
      id: s.id,
      subscriptionId: typeof s.subscriptionId === 'string' ? s.subscriptionId : null,
      name: s.name,
      type: (s.type ?? 'vless') as ServerProfile['type'],
      server: s.server,
      port: typeof s.port === 'number' ? s.port : 443,
      outbound: s.outbound as Record<string, unknown>,
      group:
        s.group && typeof s.group === 'object' && Array.isArray(s.group.outbounds) && s.group.outbounds.length > 0
          ? { strategy: 'urltest' as const, outbounds: s.group.outbounds.filter((o): o is Record<string, unknown> => !!o && typeof o === 'object') }
          : null,
      pinned: !!s.pinned,
      hidden: !!s.hidden,
      order: typeof s.order === 'number' ? s.order : out.length,
      lastUsedAt: typeof s.lastUsedAt === 'number' ? s.lastUsedAt : null,
      lastDelayMs: typeof s.lastDelayMs === 'number' ? s.lastDelayMs : null,
      lastProbeAt: typeof s.lastProbeAt === 'number' ? s.lastProbeAt : null,
      countryCode: typeof s.countryCode === 'string' ? s.countryCode : null,
    });
  }
  return out;
}

function sanitizeSubs(list: unknown): Subscription[] {
  if (!Array.isArray(list)) return [];
  const out: Subscription[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Partial<Subscription>;
    if (typeof s.id !== 'string' || typeof s.url !== 'string') continue;
    out.push({
      id: s.id,
      name: typeof s.name === 'string' ? s.name : 'Подписка',
      url: s.url,
      userAgentPreset: (['dizo', 'happ', 'incy', 'v2rayn', 'clash', 'custom'].includes(s.userAgentPreset ?? '')
        ? s.userAgentPreset
        : 'dizo') as UaPreset,
      customUserAgent: typeof s.customUserAgent === 'string' ? s.customUserAgent : null,
      sendHwid: !!s.sendHwid,
      allowInsecureHttp: !!s.allowInsecureHttp,
      autoUpdate: s.autoUpdate !== false,
      updateIntervalMin:
        typeof s.updateIntervalMin === 'number'
          ? Math.max(1, Math.min(MAX_UPDATE_INTERVAL_MIN, Math.round(s.updateIntervalMin)))
          : 24 * 60,
      lastUpdatedAt: typeof s.lastUpdatedAt === 'number' ? s.lastUpdatedAt : null,
      lastError: typeof s.lastError === 'string' ? s.lastError : null,
      expireAt: typeof s.expireAt === 'number' ? s.expireAt : null,
      totalBytes: typeof s.totalBytes === 'number' ? s.totalBytes : null,
      usedBytes: typeof s.usedBytes === 'number' ? s.usedBytes : null,
      routing: normalizeSubRouteRules(s.routing),
    });
  }
  return out;
}

const ROUTING_LABELS: Record<RoutingMode, string> = {
  smart: 'Умный',
  all: 'Весь трафик',
  rules: 'По правилам',
  subscription: 'Из подписки',
};

export function createAndroidBridge(): DizoBridge {
  const Native: DizoNative | undefined = window.DizoNative;
  const hooks: Record<string, unknown> = window.__dizoTestHooks && typeof window.__dizoTestHooks === 'object' ? window.__dizoTestHooks : {};
  const hookNum = (name: string, fallback: number): number => {
    const v = hooks[name];
    return typeof v === 'number' && v >= 0 ? v : fallback;
  };
  const HEALTH_FIRST_MS = hookNum('healthFirstMs', 10000);
  const HEALTH_INTERVAL_MS = hookNum('healthIntervalMs', 12000);
  const HEALTH_RETRY_MS = hookNum('healthRetryMs', 2500);
  const FAILOVER_COOLDOWN_MS = hookNum('failoverCooldownMs', 45000);
  const TRAFFIC_POLL_MS = hookNum('trafficPollMs', 1000);
  // Starting/reloading the tun makes Android reshuffle its networks; a "network changed" event
  // right after our own vpnStart must not trigger another reconnect (infinite loop).
  const NETWORK_RECONNECT_COOLDOWN_MS = hookNum('networkCooldownMs', 5000);
  // While Android reports "no network" the tunnel may already be working again (network monitor
  // events can be missed while the WebView is backgrounded). Re-check through a real probe.
  const WAITING_RETRY_MS = hookNum('waitingRetryMs', 4000);

  let info: NativeInfo = { version: '0.1.13', coreVersion: '1.14.9', filesDir: '', sdkInt: 0, locale: 'ru-RU', model: '' };

  // ------------------------------------------------------------------ persisted data

  let settings: AppSettings = sanitizeSettings(null);
  let servers: ServerProfile[] = [];
  let subscriptions: Subscription[] = [];
  let identity: Identity = newIdentity();
  let daily: Record<string, { up: number; down: number }> = {};
  let savedTunnel: { port: number; secret: string } | null = null;

  function load(): void {
    settings = sanitizeSettings(null);
    servers = [];
    subscriptions = [];
    identity = newIdentity();
    daily = {};
    savedTunnel = null;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as Record<string, unknown>;
      settings = sanitizeSettings(p.settings as Partial<AppSettings>);
      servers = sanitizeServers(p.servers);
      subscriptions = sanitizeSubs(p.subscriptions);
      const id = p.identity as Partial<Identity> | undefined;
      if (id && typeof id.userId === 'string' && typeof id.hwid === 'string' && id.userId && id.hwid) {
        identity = { userId: id.userId, hwid: id.hwid };
      }
      const dd = p.daily;
      if (dd && typeof dd === 'object') {
        for (const [k, v] of Object.entries(dd as Record<string, unknown>)) {
          const e = v as { up?: unknown; down?: unknown } | null;
          if (e && typeof e.up === 'number' && typeof e.down === 'number') daily[k] = { up: e.up, down: e.down };
        }
      }
      const tun = p.tunnel as { port?: unknown; secret?: unknown } | null | undefined;
      if (tun && typeof tun.port === 'number' && typeof tun.secret === 'string') savedTunnel = { port: tun.port, secret: tun.secret };
    } catch {
      /* corrupted storage → defaults */
    }
  }

  function save(): void {
    try {
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify({ version: 2, settings, servers, subscriptions, identity, daily, tunnel: savedTunnel }),
      );
    } catch {
      /* storage full — ignore */
    }
    syncNotificationServer();
  }

  // ------------------------------------------------------------------ listeners / events

  const listeners = {
    snapshot: new Set<(s: TunnelSnapshot) => void>(),
    ping: new Set<(p: PingState) => void>(),
    traffic: new Set<(t: TrafficState) => void>(),
    data: new Set<(d: { servers: ServerProfile[]; subscriptions: Subscription[]; settings: AppSettings; rules: RulesView }) => void>(),
    connections: new Set<(c: ConnectionsState) => void>(),
    progress: new Set<(p: PingAllProgress) => void>(),
    logs: new Set<(l: LogLine[]) => void>(),
  };

  function emitSnapshot(): void {
    const s = snapshot();
    listeners.snapshot.forEach((cb) => cb(s));
  }

  function emitPing(): void {
    const p = pingState();
    listeners.ping.forEach((cb) => cb(p));
  }

  function emitTraffic(): void {
    const t = buildTraffic();
    listeners.traffic.forEach((cb) => cb(t));
  }

  function emitData(): void {
    const payload = {
      servers: cloneServers(servers),
      subscriptions: cloneSubs(subscriptions),
      settings: { ...settings },
      rules: rulesView(),
    };
    listeners.data.forEach((cb) => cb(payload));
  }

  function emitAll(): void {
    emitData();
    emitSnapshot();
    emitPing();
  }

  function emitProgress(): void {
    const p = { ...probeProgress };
    listeners.progress.forEach((cb) => cb(p));
  }

  // ------------------------------------------------------------------ native HTTP

  const pendingHttp = new Map<string, (r: HttpResult) => void>();
  let reqSeq = 0;

  function nativeRequest(method: 'GET' | 'DELETE', url: string, headers: Record<string, string>, timeoutMs = 25000): Promise<HttpResult> {
    return new Promise((resolve) => {
      if (!Native) {
        resolve({ id: '', error: 'no native bridge' });
        return;
      }
      const id = 'h' + ++reqSeq + '_' + Date.now();
      const timer = window.setTimeout(() => {
        if (pendingHttp.delete(id)) resolve({ id, error: 'timeout' });
      }, timeoutMs + 1500);
      pendingHttp.set(id, (r) => {
        window.clearTimeout(timer);
        resolve(r);
      });
      // HttpURLConnection negotiates gzip itself and transparently decodes it — but only when the
      // caller does not set Accept-Encoding. Passing Happ's explicit `accept-encoding: gzip`
      // through yields raw gzip bytes, which the parser cannot read ("unrecognised line").
      const safeHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === 'accept-encoding') continue;
        safeHeaders[k] = v;
      }
      try {
        if (method === 'DELETE') {
          if (typeof Native.httpDelete !== 'function') {
            pendingHttp.delete(id);
            window.clearTimeout(timer);
            resolve({ id, error: 'delete unsupported' });
            return;
          }
          Native.httpDelete(id, url, JSON.stringify(safeHeaders), timeoutMs);
        } else {
          Native.httpFetch(id, url, JSON.stringify(safeHeaders), timeoutMs);
        }
      } catch (e) {
        pendingHttp.delete(id);
        window.clearTimeout(timer);
        resolve({ id, error: String(e) });
      }
    });
  }

  function nativeHttp(url: string, headers: Record<string, string>, timeoutMs = 25000): Promise<HttpResult> {
    return nativeRequest('GET', url, headers, timeoutMs);
  }

  // ------------------------------------------------------------------ runtime state

  let vpnState: NativeVpnState = 'disconnected';
  let phase: TunnelPhase = 'disconnected';
  let phaseSince = Date.now();
  let desired = false;
  let sessionSince: number | null = null;
  let sessionBaseMs = 0;
  let targetServerId: string | null = null;
  let targetServerName: string | null = null;
  let fromServerId: string | null = null;
  let fromServerName: string | null = null;
  let switchReason: SwitchReason | null = null;
  let lastError: string | null = null;
  let attempt = 0;
  let autoSwitchCount = 0;
  let lastAutoSwitchAt: number | null = null;
  let lastAutoSwitchFrom: string | null = null;
  let lastAutoSwitchToId: string | null = null;
  let networkOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  let events: EngineEvent[] = [];
  let logs: LogLine[] = [];
  let snapshotSeq = 0;
  let tunnelApi: { port: number; secret: string } | null = null;

  // failover
  let healthTimer: number | null = null;
  let healthInFlight = false;
  let healthFails = 0;
  let failoverBusy = false;
  let failoverAttempt = 0;
  let failoverTried: string[] = [];
  let failoverFromName: string | null = null;
  let failoverFromId: string | null = null;

  // auto-reconnect after unexpected drops / network switches
  let reconnectTimer: number | null = null;
  let reconnectAttempts = 0;
  let lastVpnStartAt = 0;
  let lastNativeConnectedAt = 0;

  function clearReconnectTimer(): void {
    if (reconnectTimer != null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  let waitingTimer: number | null = null;
  let waitingProbeInFlight = false;

  function clearWaitingRecovery(): void {
    if (waitingTimer != null) {
      window.clearTimeout(waitingTimer);
      waitingTimer = null;
    }
  }

  // traffic
  let history: TrafficPoint[] = [];
  let carryDown = 0;
  let carryUp = 0;
  let lastTotals: { down: number; up: number } | null = null;
  let lastAt = 0;
  let sessionDown = 0;
  let sessionUp = 0;
  let curDownBps = 0;
  let curUpBps = 0;
  let trafficTimer: number | null = null;
  let trafficInFlight = false;
  let dailyDirty = false;
  let dailySavedAt = 0;

  // ping / probe
  let probing = false;
  let probeRunId = '';
  let probeSeq = 0;
  let probeProgress: PingAllProgress = { done: 0, total: 0, running: false };
  const probeTagToServer = new Map<string, string>();
  let pingMeasuring = false;
  let pingMeasureServerId: string | null = null;

  // ------------------------------------------------------------------ helpers

  function visibleServers(): ServerProfile[] {
    return servers.filter((s) => !s.hidden);
  }

  function selectedServer(): ServerProfile | null {
    return servers.find((s) => s.id === settings.lastServerId && !s.hidden) ?? null;
  }

  let lastNotificationServer = '';
  function syncNotificationServer(): void {
    const name = selectedServer()?.name ?? '';
    if (name === lastNotificationServer) return;
    lastNotificationServer = name;
    try {
      Native?.setServerName?.(name);
    } catch {
      /* older native shell without notification support */
    }
  }

  function ensureSelected(): void {
    const visible = visibleServers();
    if (!settings.lastServerId || !visible.some((s) => s.id === settings.lastServerId)) {
      const pinned = visible.find((s) => s.pinned);
      settings.lastServerId = (pinned ?? visible[0])?.id ?? null;
    }
    syncNotificationServer();
  }

  function isActive(): boolean {
    return phase === 'connected' || phase === 'degraded' || phase === 'connecting' || phase === 'switching' || phase === 'reconnecting';
  }

  function pushEvent(ev: Omit<EngineEvent, 'ts'>): void {
    events.push({ ts: Date.now(), ...ev });
    if (events.length > 200) events = events.slice(-200);
  }

  function reportError(source: string, message: string, context?: Record<string, unknown>): void {
    try {
      if (settings.sendErrorReports !== true) return;
      if (typeof Native?.reportError !== 'function') return;
      const payload = buildAnalyticsPayload(
        {
          appVersion: info.version,
          platform: 'android',
          arch: 'android',
          osRelease: info.sdkInt ? `Android SDK ${info.sdkInt}` : 'Android',
          language: settings.language === 'system' ? info.locale || navigator.language || 'ru-RU' : settings.language,
        },
        source,
        message,
        context,
      );
      Native.reportError(ANALYTICS_ENDPOINT, JSON.stringify(payload));
    } catch {
      /* analytics must never break the app */
    }
  }

  function logApp(level: string, text: string): void {
    logs.push({ ts: Date.now(), source: 'app', level, text });
    if (logs.length > 400) logs = logs.slice(-400);
    if (level === 'error') {
      const source = text.startsWith('connect failed') ? 'tunnel' : text.startsWith('subscription') ? 'subscription' : 'app';
      reportError(source, text);
    }
  }

  function rulesView(): RulesView {
    const mode = settings.routingMode;
    const subRules =
      mode === 'subscription'
        ? pickSubscriptionRules(selectedServer()?.id ?? settings.lastServerId ?? null, servers, subscriptions)
        : null;
    // Keep disabled rules in the list in "rules" mode so the UI can show their switches.
    const plan = routePlan(mode, settings.rulesConfig, {
      includeDisabled: true,
      subscriptionRules: subRules,
      customRules: settings.customRules,
      appRules: settings.appRules,
      appRuleKind: 'package',
    });
    return {
      mode,
      modeLabel: ROUTING_LABELS[mode] ?? mode,
      rules: plan.rules,
      dns: ['local → системный резолвер', 'https://dns.google/dns-query → через туннель'],
      ruleSets: plan.ruleSets,
    };
  }

  function snapshot(): TunnelSnapshot {
    const sel = selectedServer();
    const sub = sel?.subscriptionId ? subscriptions.find((x) => x.id === sel.subscriptionId) : null;
    return {
      seq: ++snapshotSeq,
      phase,
      serverId: sel?.id ?? null,
      serverName: sel?.name ?? null,
      subscriptionName: sub?.name ?? null,
      phaseSince,
      sessionSince,
      sessionBaseMs,
      targetServerId,
      targetServerName,
      fromServerId,
      fromServerName,
      switchReason,
      failoverEnabled: settings.failover,
      networkOnline,
      autoSwitchCount,
      lastAutoSwitchAt,
      lastAutoSwitchFrom,
      lastAutoSwitchToId,
      failoverPausedUntil: null,
      lastError,
      attempt,
      coreVersion: info.coreVersion || '1.14.9',
      connectionMode: 'tun',
      proxyPort: null,
      events: events.slice(),
    };
  }

  function pingState(): PingState {
    const sel = selectedServer();
    const measuring = pingMeasuring && (pingMeasureServerId == null || pingMeasureServerId === sel?.id);
    return { serverId: sel?.id ?? null, ms: sel?.lastDelayMs ?? null, lossPct: null, measuring, at: sel?.lastProbeAt ?? null };
  }

  function dailyArray(): DailyTraffic[] {
    const out: DailyTraffic[] = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = dateKey(d.getTime());
      const v = daily[key];
      out.push({ date: key, up: v?.up ?? 0, down: v?.down ?? 0 });
    }
    return out;
  }

  function buildTraffic(): TrafficState {
    const today = daily[dateKey(Date.now())] ?? { up: 0, down: 0 };
    return {
      upBps: curUpBps,
      downBps: curDownBps,
      sessionUp,
      sessionDown,
      todayUp: today.up,
      todayDown: today.down,
      history: history.slice(),
      daily: dailyArray(),
    };
  }

  // ------------------------------------------------------------------ tunnel config

  function buildTunnelConfig(serverId: string, clashPort: number, secret: string): string {
    const visible = visibleServers();
    const built = buildConfig({
      servers: visible,
      settings: {
        routingMode: settings.routingMode,
        connectionMode: 'tun',
        rulesConfig: settings.rulesConfig,
        customRules: settings.customRules,
        appRules: settings.appRules,
      },
      subscriptions,
      mode: 'tunnel',
      proxyPort: 0,
      clashPort,
      clashSecret: secret,
      cachePath: info.filesDir ? `${info.filesDir}/cache.db` : null,
      logLevel: 'warn',
      defaultServerId: serverId,
      includeRuleSets: settings.routingMode !== 'all',
      // The Android tun advertises IPv6, but VPN servers are commonly IPv4-only; reject IPv6
      // inside the tunnel so apps fall back to IPv4 instead of hanging/closing connections.
      blockIpv6: true,
      appRuleKind: 'package',
    });
    const cfg = built.config as Record<string, any>;
    if (cfg.dns) cfg.dns.strategy = 'ipv4_only';
    // libbox builds the tun from the platform VpnService (openTun) and ignores interface_name.
    // 9000 MTU on Android VpnService makes apps emit oversized UDP/QUIC datagrams that get dropped
    // upstream; standard 1500 keeps QUIC inside the tunnel healthy.
    if (Array.isArray(cfg.inbounds)) {
      for (const ib of cfg.inbounds) {
        if (!ib || ib.type !== 'tun') continue;
        delete ib.interface_name;
        ib.mtu = 1500;
      }
    }
    return JSON.stringify(cfg);
  }

  function mapErrorKey(raw: string | null | undefined): string {
    const s = (raw ?? '').toLowerCase();
    if (s.includes('permission') || s.includes('prepare') || s.includes('consent')) return 'other';
    if (
      s.includes('start') ||
      s.includes('reload') ||
      s.includes('router') ||
      s.includes('initialize') ||
      s.includes('rule-set') ||
      s.includes('no available')
    ) {
      return 'core_start_failed';
    }
    if (!s) return 'other';
    return 'server_unreachable';
  }

  // ------------------------------------------------------------------ traffic + connections

  function apiBase(): string | null {
    return tunnelApi ? `http://127.0.0.1:${tunnelApi.port}` : null;
  }

  function apiAuth(): Record<string, string> {
    return tunnelApi ? { Authorization: `Bearer ${tunnelApi.secret}` } : {};
  }

  function trafficActive(): boolean {
    return !!tunnelApi && (phase === 'connected' || phase === 'switching' || phase === 'degraded');
  }

  function stopTrafficPolling(): void {
    if (trafficTimer != null) {
      window.clearTimeout(trafficTimer);
      trafficTimer = null;
    }
    trafficInFlight = false;
  }

  function startTrafficPolling(): void {
    if (trafficTimer == null && !trafficInFlight && trafficActive()) {
      trafficTimer = window.setTimeout(trafficTick, 200);
    }
  }

  function trafficTick(): void {
    trafficTimer = null;
    if (!trafficActive()) return;
    const base = apiBase();
    if (!base) return;
    if (trafficInFlight) {
      trafficTimer = window.setTimeout(trafficTick, TRAFFIC_POLL_MS);
      return;
    }
    trafficInFlight = true;
    nativeHttp(`${base}/connections`, apiAuth(), 4000)
      .then((res) => {
        trafficInFlight = false;
        if (!trafficActive()) return;
        if (!res.error && typeof res.status === 'number' && res.status >= 200 && res.status < 300) {
          try {
            const j = JSON.parse(res.body || '{}');
            const down = typeof j.downloadTotal === 'number' ? j.downloadTotal : 0;
            const up = typeof j.uploadTotal === 'number' ? j.uploadTotal : 0;
            const now = Date.now();
            let dd = 0;
            let du = 0;
            if (lastTotals) {
              if (down >= lastTotals.down) {
                dd = down - lastTotals.down;
                du = Math.max(0, up - lastTotals.up);
              } else {
                // The core restarted between polls: everything in `total` is new traffic.
                dd = down;
                du = up;
              }
            }
            const dt = lastAt ? Math.max(100, now - lastAt) : TRAFFIC_POLL_MS;
            curDownBps = Math.round((dd / dt) * 1000);
            curUpBps = Math.round((du / dt) * 1000);
            lastTotals = { down, up };
            lastAt = now;
            sessionDown = carryDown + down;
            sessionUp = carryUp + up;
            history.push({ t: now, up: curUpBps, down: curDownBps });
            if (history.length > 300) history.splice(0, history.length - 300);
            if (dd > 0 || du > 0) {
              const key = dateKey(now);
              const day = daily[key] ?? { up: 0, down: 0 };
              day.down += dd;
              day.up += du;
              daily[key] = day;
              dailyDirty = true;
            }
            if (dailyDirty && now - dailySavedAt > 5000) {
              dailyDirty = false;
              dailySavedAt = now;
              save();
            }
            emitTraffic();
          } catch {
            /* ignore malformed body */
          }
        }
        if (trafficActive()) trafficTimer = window.setTimeout(trafficTick, TRAFFIC_POLL_MS);
      })
      .catch(() => {
        trafficInFlight = false;
        if (trafficActive()) trafficTimer = window.setTimeout(trafficTick, TRAFFIC_POLL_MS);
      });
  }

  function foldTrafficCarry(): void {
    if (lastTotals) {
      carryDown += lastTotals.down;
      carryUp += lastTotals.up;
    }
    lastTotals = null;
    lastAt = 0;
  }

  function resetTrafficFresh(): void {
    carryDown = 0;
    carryUp = 0;
    lastTotals = null;
    lastAt = 0;
    sessionDown = 0;
    sessionUp = 0;
    curDownBps = 0;
    curUpBps = 0;
  }

  function parseConnections(body: string): ConnectionsState | null {
    try {
      const j = JSON.parse(body || '{}');
      const raw = Array.isArray(j.connections) ? j.connections : [];
      const entries: ConnectionEntry[] = [];
      for (const c of raw) {
        if (!c || typeof c !== 'object') continue;
        const md = c.metadata && typeof c.metadata === 'object' ? c.metadata : {};
        entries.push({
          id: String(c.id ?? ''),
          host: String(md.host || ''),
          destinationIP: String(md.destinationIP || ''),
          destinationPort: Number(md.destinationPort) || 0,
          network: String(md.network || ''),
          rule: String(c.rule || ''),
          rulePayload: String(c.rulePayload || ''),
          chains: Array.isArray(c.chains) ? c.chains.map((x: unknown) => String(x)) : [],
          upload: typeof c.upload === 'number' ? c.upload : 0,
          download: typeof c.download === 'number' ? c.download : 0,
          start: typeof c.start === 'string' ? c.start : new Date().toISOString(),
          process: null,
        });
      }
      return {
        entries,
        uploadTotal: typeof j.uploadTotal === 'number' ? j.uploadTotal : 0,
        downloadTotal: typeof j.downloadTotal === 'number' ? j.downloadTotal : 0,
        at: Date.now(),
      };
    } catch {
      return null;
    }
  }

  async function readConnections(): Promise<ConnectionsState> {
    const empty: ConnectionsState = { entries: [], uploadTotal: 0, downloadTotal: 0, at: Date.now() };
    const base = apiBase();
    if (!base || !trafficActive()) return empty;
    const res = await nativeHttp(`${base}/connections`, apiAuth(), 4000);
    if (res.error || typeof res.status !== 'number' || res.status < 200 || res.status >= 300) return empty;
    return parseConnections(res.body ?? '') ?? empty;
  }

  // ------------------------------------------------------------------ health + failover

  function clearHealth(): void {
    if (healthTimer != null) {
      window.clearTimeout(healthTimer);
      healthTimer = null;
    }
  }

  function scheduleHealth(delay: number): void {
    clearHealth();
    if (phase !== 'connected' || !settings.failover || failoverBusy) return;
    healthTimer = window.setTimeout(healthTick, delay);
  }

  function healthTick(): void {
    healthTimer = null;
    if (phase !== 'connected' || !settings.failover || failoverBusy) return;
    if (!networkOnline) {
      healthFails = 0;
      scheduleHealth(HEALTH_INTERVAL_MS);
      return;
    }
    if (healthInFlight) {
      scheduleHealth(HEALTH_RETRY_MS);
      return;
    }
    healthInFlight = true;
    nativeHttp(PROBE_URL_PRIMARY, {}, 5000)
      .then((res) => {
        healthInFlight = false;
        if (phase !== 'connected' || failoverBusy || !settings.failover) return;
        const ok = !res.error && typeof res.status === 'number' && res.status >= 200 && res.status < 400;
        if (ok) {
          healthFails = 0;
          scheduleHealth(HEALTH_INTERVAL_MS);
        } else {
          healthFails++;
          if (healthFails >= 2) {
            healthFails = 0;
            triggerFailover();
          } else {
            scheduleHealth(HEALTH_RETRY_MS);
          }
        }
      })
      .catch(() => {
        healthInFlight = false;
        scheduleHealth(HEALTH_RETRY_MS);
      });
  }

  function nextFailoverCandidate(): ServerProfile | null {
    const exclude = new Set<string>([settings.lastServerId ?? '', ...failoverTried]);
    const list = visibleServers().filter((s) => !exclude.has(s.id));
    if (!list.length) return null;
    list.sort((a, b) => (a.lastDelayMs ?? Infinity) - (b.lastDelayMs ?? Infinity) || a.order - b.order);
    return list[0];
  }

  function triggerFailover(): void {
    if (failoverBusy || phase !== 'connected') return;
    if (!networkOnline) {
      scheduleHealth(HEALTH_INTERVAL_MS);
      return;
    }
    if (lastAutoSwitchAt && Date.now() - lastAutoSwitchAt < FAILOVER_COOLDOWN_MS) {
      scheduleHealth(HEALTH_INTERVAL_MS);
      return;
    }
    const cur = selectedServer();
    const next = nextFailoverCandidate();
    if (!next) {
      pushEvent({ kind: 'failover-failed', text: '', detail: 'final' });
      logApp('warn', 'failover failed: no servers left');
      scheduleHealth(HEALTH_INTERVAL_MS);
      return;
    }
    failoverBusy = true;
    failoverAttempt = 1;
    failoverFromName = cur?.name ?? null;
    failoverFromId = cur?.id ?? null;
    failoverTried = cur ? [cur.id, next.id] : [next.id];
    healthFails = 0;
    clearHealth();
    pushEvent({ kind: 'failover-start', text: '', from: cur?.name });
    logApp('warn', `health probe failed — failover from ${cur?.name ?? '—'} to ${next.name}`);
    connect(next.id, { switchReason: 'auto' });
  }

  function failoverAdvance(): boolean {
    if (!failoverBusy) return false;
    const next = nextFailoverCandidate();
    if (next && failoverAttempt < 3) {
      failoverAttempt++;
      failoverTried.push(next.id);
      logApp('warn', `failover retry → ${next.name}`);
      connect(next.id, { switchReason: 'auto' });
      return true;
    }
    failoverBusy = false;
    failoverAttempt = 0;
    failoverTried = [];
    failoverFromName = null;
    failoverFromId = null;
    pushEvent({ kind: 'failover-failed', text: '', detail: 'final' });
    logApp('warn', 'failover failed: no servers left');
    return false;
  }

  // ------------------------------------------------------------------ connection

  function connect(serverId?: string, opts?: { switchReason?: SwitchReason }): void {
    clearWaitingRecovery();
    const target = servers.find((s) => s.id === serverId && !s.hidden) ?? selectedServer() ?? visibleServers()[0] ?? null;
    if (!target) {
      lastError = 'no_servers';
      phase = 'failed';
      phaseSince = Date.now();
      desired = false;
      emitAll();
      return;
    }
    const prevPhase = phase;
    const wasActive = isActive();
    const prevSel = selectedServer();
    if (wasActive) {
      foldTrafficCarry();
      if (prevPhase === 'connected' || prevPhase === 'degraded' || !fromServerId) {
        fromServerId = prevSel?.id ?? fromServerId;
        fromServerName = prevSel?.name ?? fromServerName;
      }
      switchReason = opts?.switchReason ?? (failoverBusy ? 'auto' : 'user');
      phase = 'switching';
    } else {
      fromServerId = null;
      fromServerName = null;
      switchReason = null;
      sessionSince = null;
      sessionBaseMs = 0;
      resetTrafficFresh();
      lastError = null;
      phase = 'connecting';
    }
    if (failoverBusy) {
      switchReason = 'auto';
      phase = 'switching';
      if (!fromServerId) {
        fromServerId = failoverFromId ?? prevSel?.id ?? null;
        fromServerName = failoverFromName ?? prevSel?.name ?? null;
      }
    }
    settings.lastServerId = target.id;
    syncNotificationServer();
    targetServerId = target.id;
    targetServerName = target.name;
    attempt = 0;
    phaseSince = Date.now();
    desired = true;
    const clashPort = 20000 + Math.floor(Math.random() * 18000);
    const secret = randomHex(16);
    tunnelApi = { port: clashPort, secret };
    savedTunnel = tunnelApi;
    if (!wasActive) {
      pushEvent({ kind: 'connect', text: '', name: target.name });
      logApp('info', `connect: ${target.name}`);
    }
    save();
    emitData();
    emitSnapshot();
    emitPing();
    try {
      if (!Native) throw new Error('no native bridge');
      lastVpnStartAt = Date.now();
      Native.vpnStart('v' + ++reqSeq, buildTunnelConfig(target.id, clashPort, secret), clashPort, settings.killSwitch);
    } catch (e) {
      handleVpnFailed(e instanceof Error ? e.message : String(e));
    }
  }

  function disconnect(): void {
    if (phase === 'disconnected' || phase === 'disconnecting') return;
    clearReconnectTimer();
    clearWaitingRecovery();
    reconnectAttempts = 0;
    desired = false;
    failoverBusy = false;
    failoverAttempt = 0;
    failoverTried = [];
    failoverFromName = null;
    failoverFromId = null;
    if (sessionSince != null) {
      sessionBaseMs += Math.max(0, Date.now() - sessionSince);
      sessionSince = null;
    }
    phase = 'disconnecting';
    phaseSince = Date.now();
    targetServerId = null;
    targetServerName = null;
    fromServerId = null;
    fromServerName = null;
    switchReason = null;
    clearHealth();
    stopTrafficPolling();
    curDownBps = 0;
    curUpBps = 0;
    tunnelApi = null;
    savedTunnel = null;
    save();
    emitSnapshot();
    emitPing();
    emitTraffic();
    try {
      if (!Native) throw new Error('no native bridge');
      Native.vpnStop();
    } catch (e) {
      logApp('error', `vpnStop failed: ${e instanceof Error ? e.message : String(e)}`);
      finalizeDisconnected(false);
    }
  }

  function finalizeDisconnected(unexpected: boolean): void {
    clearWaitingRecovery();
    const wasActive = phase !== 'disconnected' && phase !== 'failed';
    // Unexpected VPN drop while the user wants to stay connected: retry a few times automatically.
    if (unexpected && settings.autoReconnect && networkOnline && reconnectAttempts < 3 && settings.lastServerId) {
      reconnectAttempts++;
      const target = servers.find((s) => s.id === settings.lastServerId) ?? null;
      phase = 'reconnecting';
      phaseSince = Date.now();
      attempt = reconnectAttempts;
      targetServerId = target?.id ?? settings.lastServerId;
      targetServerName = target?.name ?? null;
      fromServerId = null;
      fromServerName = null;
      switchReason = 'reconnect';
      lastError = null;
      clearHealth();
      stopTrafficPolling();
      tunnelApi = null;
      savedTunnel = null;
      desired = true;
      pushEvent({ kind: 'core-restart', text: '', n: reconnectAttempts });
      logApp('warn', `vpn stopped unexpectedly — reconnect attempt ${reconnectAttempts}`);
      save();
      emitSnapshot();
      emitPing();
      emitTraffic();
      clearReconnectTimer();
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (!desired || !networkOnline) return;
        connect(settings.lastServerId ?? target?.id ?? undefined, { switchReason: 'reconnect' });
      }, 1200 * reconnectAttempts);
      return;
    }
    clearReconnectTimer();
    reconnectAttempts = 0;
    if (unexpected) {
      lastError = 'core_crashed';
      phase = 'failed';
      pushEvent({ kind: 'failed', text: '', detail: 'core_crashed' });
      logApp('error', 'core stopped unexpectedly');
    } else {
      if (wasActive) pushEvent({ kind: 'disconnect', text: '' });
      lastError = null;
      phase = 'disconnected';
    }
    phaseSince = Date.now();
    desired = false;
    failoverBusy = false;
    failoverAttempt = 0;
    failoverTried = [];
    failoverFromName = null;
    failoverFromId = null;
    sessionSince = null;
    sessionBaseMs = 0;
    targetServerId = null;
    targetServerName = null;
    fromServerId = null;
    fromServerName = null;
    switchReason = null;
    attempt = 0;
    clearHealth();
    stopTrafficPolling();
    tunnelApi = null;
    savedTunnel = null;
    resetTrafficFresh();
    save();
    emitAll();
    emitTraffic();
  }

  function handleVpnFailed(errMsg: string): void {
    vpnState = 'failed';
    if (failoverBusy && failoverAdvance()) return;
    clearReconnectTimer();
    clearWaitingRecovery();
    reconnectAttempts = 0;
    desired = false;
    phase = 'failed';
    phaseSince = Date.now();
    sessionSince = null;
    sessionBaseMs = 0;
    targetServerId = null;
    targetServerName = null;
    fromServerId = null;
    fromServerName = null;
    switchReason = null;
    lastError = mapErrorKey(errMsg);
    pushEvent({ kind: 'failed', text: '', detail: lastError });
    logApp('error', `connect failed: ${errMsg}`);
    failoverBusy = false;
    failoverAttempt = 0;
    failoverTried = [];
    failoverFromName = null;
    failoverFromId = null;
    clearHealth();
    stopTrafficPolling();
    tunnelApi = null;
    savedTunnel = null;
    resetTrafficFresh();
    save();
    emitAll();
    emitTraffic();
  }

  function onNativeConnected(p: { since?: number }): void {
    vpnState = 'connected';
    lastNativeConnectedAt = Date.now();
    clearReconnectTimer();
    clearWaitingRecovery();
    reconnectAttempts = 0;
    const prevPhase = phase;
    const sel = selectedServer();
    if (failoverBusy) {
      failoverBusy = false;
      failoverAttempt = 0;
      failoverTried = [];
      lastAutoSwitchAt = Date.now();
      lastAutoSwitchFrom = failoverFromName;
      lastAutoSwitchToId = sel?.id ?? null;
      autoSwitchCount++;
      pushEvent({ kind: 'failover-done', text: '', from: lastAutoSwitchFrom ?? undefined, to: sel?.name });
      logApp('info', `failover done: ${lastAutoSwitchFrom ?? '—'} → ${sel?.name ?? '—'}`);
      failoverFromName = null;
      failoverFromId = null;
    }
    if (prevPhase === 'connecting') {
      pushEvent({ kind: 'connected', text: '', name: sel?.name });
      logApp('info', `connected: ${sel?.name ?? '—'}`);
    }
    if (sessionSince == null) sessionSince = typeof p.since === 'number' ? p.since : Date.now();
    phase = 'connected';
    phaseSince = Date.now();
    targetServerId = null;
    targetServerName = null;
    fromServerId = null;
    fromServerName = null;
    switchReason = null;
    lastError = null;
    attempt = 0;
    desired = true;
    if (sel) sel.lastUsedAt = Date.now();
    save();
    healthFails = 0;
    scheduleHealth(HEALTH_FIRST_MS);
    startTrafficPolling();
    emitData();
    emitSnapshot();
    emitPing();
    emitTraffic();
  }

  // ------------------------------------------------------------------ probe / ping

  function runProbe(ids: string[], remeasure = false): void {
    const visible = visibleServers();
    const list = visible.filter((s) => ids.includes(s.id));
    if (!list.length) {
      if (remeasure) {
        pingMeasuring = false;
        pingMeasureServerId = null;
        emitPing();
      }
      return;
    }
    if (probing) {
      if (remeasure) {
        pingMeasuring = false;
        pingMeasureServerId = null;
        emitPing();
      }
      return;
    }
    probing = true;
    probeRunId = 'p' + ++probeSeq;
    probeTagToServer.clear();
    const clashPort = 25000 + Math.floor(Math.random() * 14000);
    const baseMixedPort = 41000 + Math.floor(Math.random() * 4000);
    const secret = randomHex(16);
    const built = buildConfig({
      servers: visible,
      settings: { routingMode: 'all', connectionMode: 'tun' },
      mode: 'probe',
      proxyPort: 0,
      clashPort,
      clashSecret: secret,
      cachePath: null,
      defaultServerId: visible[0]?.id ?? null,
      logLevel: 'warn',
      includeRuleSets: false,
    });
    // One local mixed inbound per server, routed straight to that server's outbound. Native
    // ProbeRunner opens one SOCKS5+TLS keep-alive connection through each inbound (in parallel) and
    // measures request RTT over the reused connection — real proxy latency like Happ.
    const inbounds: { type: string; tag: string; listen: string; listen_port: number }[] = [];
    const probeRules: { inbound: string[]; action: string; outbound: string }[] = [];
    const targets: { id: string; tag: string; proxyPort: number }[] = [];
    list.forEach((s, i) => {
      const tag = built.tagByServerId[s.id] ?? serverTag(s.id);
      probeTagToServer.set(tag, s.id);
      const inTag = 'ka-' + i;
      const proxyPort = baseMixedPort + i;
      inbounds.push({ type: 'mixed', tag: inTag, listen: '127.0.0.1', listen_port: proxyPort });
      probeRules.push({ inbound: [inTag], action: 'route', outbound: tag });
      targets.push({ id: s.id, tag, proxyPort });
    });
    const baseRoute = (built.config as { route?: Record<string, unknown> }).route ?? {};
    const baseRules = Array.isArray(baseRoute.rules) ? (baseRoute.rules as unknown[]) : [];
    const probeConfig: Record<string, unknown> = {
      ...built.config,
      inbounds,
      route: { ...baseRoute, rules: [...probeRules, ...baseRules] },
    };
    probeProgress = { done: 0, total: list.length, running: true };
    emitProgress();
    try {
      if (!Native) throw new Error('no native bridge');
      Native.probeStart(probeRunId, JSON.stringify(probeConfig), clashPort, secret, JSON.stringify({ targets, url: PROBE_URL_PRIMARY }));
    } catch (e) {
      probing = false;
      pingMeasuring = false;
      pingMeasureServerId = null;
      probeProgress = { done: 0, total: 0, running: false };
      emitProgress();
      emitPing();
      logApp('warn', `probe start failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ------------------------------------------------------------------ subscriptions

  function normalizeHeaders(h: Record<string, string> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (h) for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
    return out;
  }

  async function fetchSubBody(sub: Pick<Subscription, 'url' | 'userAgentPreset' | 'customUserAgent' | 'sendHwid' | 'allowInsecureHttp'>): Promise<{ body: string; headers: Record<string, string> }> {
    const norm = normalizeSubUrl(sub.url, sub.allowInsecureHttp);
    if (!norm.ok) throw new Error(norm.error);
    const headers = buildSubscriptionHeaders(sub, identity, info.locale || navigator.language || 'ru-RU');
    const origin = new URL(norm.url).origin;
    let current = norm.url;
    for (let hop = 0; hop <= 8; hop++) {
      const hopHeaders = new URL(current).origin === origin ? headers : stripIdentityHeaders(headers);
      const res = await nativeHttp(current, hopHeaders, 20000);
      if (res.error) throw new Error(res.error === 'timeout' ? 'Таймаут соединения' : `Сеть недоступна: ${res.error}`);
      const status = res.status ?? 0;
      const h = normalizeHeaders(res.headers);
      if (status >= 300 && status < 400 && h['location']) {
        if (hop === 8) throw new Error('Слишком много перенаправлений');
        let next: URL;
        try {
          next = new URL(h['location'], current);
        } catch {
          throw new Error('Некорректное перенаправление');
        }
        const nextNorm = normalizeSubUrl(next.toString(), sub.allowInsecureHttp);
        if (!nextNorm.ok) throw new Error(nextNorm.error);
        current = nextNorm.url;
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
      const body = (res.body ?? '').replace(/^\uFEFF/, '');
      if (!body.trim()) throw new Error('Пустой ответ');
      return { body, headers: h };
    }
    throw new Error('Слишком много перенаправлений');
  }

  async function addSubscriptionCmd(input: AddSubscriptionInput): Promise<CommandResult> {
    const allowHttp = !!input.allowInsecureHttp;
    const norm = normalizeSubUrl(input.url, allowHttp);
    if (!norm.ok) return { ok: false, error: norm.error };
    const draft = newSubscriptionRecord({ ...input, url: norm.url, allowInsecureHttp: allowHttp });
    let res;
    try {
      res = await fetchSubBody(draft);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logApp('error', `subscription fetch failed: ${msg}`);
      return { ok: false, error: msg };
    }
    const meta = parseSubscriptionMeta(res.headers, res.body);
    const parsed = parseLinks(res.body);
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
    const merged = mergeSubscriptionProfiles(servers, draft.id, parsed.profiles);
    subscriptions.push(draft);
    servers = merged.servers;
    if (!settings.lastServerId) settings.lastServerId = merged.servers.find((s) => s.subscriptionId === draft.id)?.id ?? null;
    ensureSelected();
    save();
    emitAll();
    logApp('info', `subscription added: ${draft.name} (+${merged.added})`);
    const data: ImportResult = { ok: true, added: merged.added, skipped: merged.skipped, subscriptionId: draft.id };
    void pingAllVisible();
    return { ok: true, data };
  }

  async function editSubscriptionCmd(id: string, patch: EditSubscriptionInput): Promise<CommandResult> {
    const sub = subscriptions.find((s) => s.id === id);
    if (!sub) return { ok: false, error: 'Подписка не найдена' };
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
    save();
    emitAll();
    if (refresh) return await updateSubscriptionCmd(id);
    return { ok: true };
  }

  async function updateSubscriptionCmd(id: string): Promise<CommandResult> {
    const sub = subscriptions.find((s) => s.id === id);
    if (!sub) return { ok: false, error: 'Подписка не найдена' };
    try {
      const res = await fetchSubBody(sub);
      if (!subscriptions.includes(sub)) return { ok: true };
      const meta = parseSubscriptionMeta(res.headers, res.body);
      const parsed = parseLinks(res.body);
      if (parsed.profiles.length === 0) {
        throw new Error(parsed.errors[0] ? `Серверы не найдены (${parsed.errors[0]})` : 'Серверы не найдены в ответе');
      }
      const prevIds = servers.filter((s) => s.subscriptionId === id).map((s) => s.id);
      const merged = mergeSubscriptionProfiles(servers, id, parsed.profiles);
      const nextIds = new Set(merged.servers.map((s) => s.id));
      const removedIds = prevIds.filter((x) => !nextIds.has(x));
      const currentId = settings.lastServerId;
      servers = merged.servers;
      sub.lastError = null;
      sub.lastUpdatedAt = Date.now();
      if (meta.title && (sub.name === 'Подписка' || !sub.name)) sub.name = meta.title;
      sub.expireAt = meta.expireAt ?? sub.expireAt;
      sub.totalBytes = meta.totalBytes ?? sub.totalBytes;
      sub.usedBytes = meta.usedBytes ?? sub.usedBytes;
      sub.routing = parsed.routing ?? null;
      if (meta.updateIntervalMin) sub.updateIntervalMin = meta.updateIntervalMin;
      const affected = removedIds.length > 0 && !!currentId && removedIds.includes(currentId);
      if (affected) {
        afterServersRemoved(removedIds, currentId);
      } else {
        ensureSelected();
        save();
        emitAll();
      }
      const data: ImportResult = { ok: true, added: merged.added, skipped: merged.skipped, subscriptionId: id };
      return { ok: true, data };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logApp('error', `subscription refresh failed: ${msg}`);
      if (subscriptions.includes(sub)) {
        sub.lastError = msg;
        save();
        emitData();
      }
      return { ok: false, error: msg };
    }
  }

  async function runAutoUpdates(): Promise<void> {
    const now = Date.now();
    for (const sub of [...subscriptions]) {
      if (!sub.autoUpdate) continue;
      const due = sub.lastUpdatedAt == null || now - sub.lastUpdatedAt >= sub.updateIntervalMin * 60_000;
      if (due) await updateSubscriptionCmd(sub.id);
    }
  }

  function afterServersRemoved(removedIds: string[], currentId: string | null): void {
    const activeNow = isActive() && desired;
    ensureSelected();
    const targetGone = !!targetServerId && removedIds.includes(targetServerId);
    const affected = (!!currentId && removedIds.includes(currentId)) || targetGone || (!!settings.lastServerId && removedIds.includes(settings.lastServerId));
    // Note: ensureSelected() already moved lastServerId to the fallback; `currentId` is the old one.
    if (activeNow && affected) {
      const fallback = selectedServer();
      if (!fallback) disconnect();
      else connect(fallback.id, { switchReason: 'reconnect' });
      return;
    }
    save();
    emitAll();
  }

  function importParsed(text: string, nameOverride?: string): CommandResult {
    const parsed = parseLinks(text);
    if (parsed.profiles.length === 0) {
      return { ok: false, error: `Серверы не найдены${parsed.errors[0] ? `: ${parsed.errors[0]}` : ''}` };
    }
    if (nameOverride && parsed.profiles.length === 1) parsed.profiles[0].name = nameOverride;
    const appended = appendManualProfiles(servers, parsed.profiles);
    servers = appended.servers;
    ensureSelected();
    save();
    emitAll();
    logApp('info', `servers imported: +${appended.added}`);
    const data: ImportResult = { ok: true, added: appended.added, skipped: appended.skipped };
    if (appended.added > 0) void pingAllVisible();
    return { ok: true, data };
  }

  function pingAllVisible(): void {
    const ids = visibleServers().map((s) => s.id);
    if (ids.length) runProbe(ids);
  }

  // ------------------------------------------------------------------ backup

  function exportBackup(): CommandResult {
    const payload = {
      app: 'dizo',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      subscriptions,
      servers,
      identity,
    };
    const text = JSON.stringify(payload, null, 2);
    try {
      Native?.copyToClipboard?.(text);
    } catch {
      return { ok: false, error: 'Буфер обмена недоступен' };
    }
    logApp('info', 'backup exported to clipboard');
    return { ok: true };
  }

  function importBackup(): CommandResult {
    let text = '';
    try {
      text = Native?.readClipboard?.() ?? '';
    } catch {
      text = '';
    }
    if (!text.trim()) return { ok: false, error: ERR_NOT_BACKUP };
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(text);
    } catch {
      return { ok: false, error: ERR_BAD_JSON };
    }
    if (!j || typeof j !== 'object' || !Array.isArray(j.servers)) return { ok: false, error: ERR_NOT_BACKUP };
    if (phase !== 'disconnected' && phase !== 'failed') {
      desired = false;
      clearHealth();
      clearWaitingRecovery();
      stopTrafficPolling();
      try {
        Native?.vpnStop();
      } catch {
        /* ignore */
      }
      failoverBusy = false;
      failoverAttempt = 0;
      failoverTried = [];
      failoverFromName = null;
      failoverFromId = null;
      phase = 'disconnected';
      phaseSince = Date.now();
      sessionSince = null;
      sessionBaseMs = 0;
      targetServerId = null;
      targetServerName = null;
      fromServerId = null;
      fromServerName = null;
      switchReason = null;
      lastError = null;
      tunnelApi = null;
      savedTunnel = null;
      resetTrafficFresh();
      history = [];
    }
    const sIn = j.settings as (Partial<AppSettings> & { selectedId?: unknown }) | undefined;
    settings = sanitizeSettings({ ...DEFAULT_SETTINGS, ...(sIn ?? {}), lastServerId: sIn?.lastServerId ?? null });
    subscriptions = sanitizeSubs(j.subscriptions);
    servers = sanitizeServers(j.servers);
    ensureSelected();
    save();
    emitAll();
    emitTraffic();
    logApp('info', 'backup imported');
    return { ok: true };
  }

  // ------------------------------------------------------------------ network state

  /** Ask the native shell whether an upstream (non-VPN) network currently exists. */
  function nativeNetworkOnline(): boolean | null {
    try {
      if (Native && typeof Native.networkStatus === 'function') return !!Native.networkStatus();
    } catch {
      /* ignore */
    }
    return null;
  }

  /** Re-read the live VpnService state (events can be missed while the WebView is suspended). */
  function refreshNativeVpnState(): void {
    try {
      if (!Native) return;
      const st = JSON.parse(Native.vpnStatus()) as { state?: NativeVpnState; since?: number; error?: string };
      if (st.state) vpnState = st.state;
      if (vpnState === 'connected' && sessionSince == null && typeof st.since === 'number') sessionSince = st.since;
    } catch {
      /* ignore */
    }
  }

  /** Resume an established tunnel after the "no network" state (without restarting the VPN). */
  function resumeTunnelFromWaiting(): void {
    clearWaitingRecovery();
    phase = 'connected';
    phaseSince = Date.now();
    if (sessionSince == null) sessionSince = Date.now();
    lastError = null;
    healthFails = 0;
    scheduleHealth(HEALTH_FIRST_MS);
    startTrafficPolling();
    emitSnapshot();
    emitPing();
    emitTraffic();
  }

  function scheduleWaitingRecovery(delay = WAITING_RETRY_MS): void {
    clearWaitingRecovery();
    waitingTimer = window.setTimeout(() => {
      waitingTimer = null;
      probeWaitingNetwork();
    }, delay);
  }

  /**
   * Android's network callbacks / WebView `online` events can be missed while the app is in the
   * background, leaving the UI stuck on "Нет сети" even though the tunnel is alive and passing
   * traffic. Re-check the upstream state and, if needed, run a real HTTP probe through the tunnel;
   * a successful 2xx/3xx means we are back online and the tunnel should resume without rebuilding.
   */
  function probeWaitingNetwork(): void {
    if (phase !== 'waiting-network') return;
    if (waitingProbeInFlight) {
      scheduleWaitingRecovery();
      return;
    }
    if (nativeNetworkOnline() === true) {
      onOnline();
      return;
    }
    waitingProbeInFlight = true;
    nativeHttp(PROBE_URL_PRIMARY, {}, 4000)
      .then((res) => {
        waitingProbeInFlight = false;
        if (phase !== 'waiting-network') return;
        const ok = !res.error && typeof res.status === 'number' && res.status >= 200 && res.status < 400;
        if (!ok) {
          scheduleWaitingRecovery();
          return;
        }
        if (!networkOnline) {
          networkOnline = true;
          pushEvent({ kind: 'network-online', text: '' });
          logApp('info', 'network online (probe)');
        }
        if (vpnState !== 'connected') refreshNativeVpnState();
        if (vpnState === 'connected') resumeTunnelFromWaiting();
        else if (desired) connect(undefined, { switchReason: 'reconnect' });
        else emitSnapshot();
      })
      .catch(() => {
        waitingProbeInFlight = false;
        if (phase === 'waiting-network') scheduleWaitingRecovery();
      });
  }

  /** Called when a hidden WebView becomes visible (resume / visibilitychange / focus / pageshow). */
  function syncNetworkOnResume(): void {
    if (phase === 'waiting-network') {
      probeWaitingNetwork();
      return;
    }
    if (phase === 'disconnected' || phase === 'failed' || !desired) return;
    const online = nativeNetworkOnline();
    if (online === true && !networkOnline) onOnline();
    else if (online === false && networkOnline) onOffline();
  }

  function onOffline(): void {
    const was = networkOnline;
    networkOnline = false;
    if (was) {
      pushEvent({ kind: 'network-offline', text: '' });
      logApp('warn', 'network offline');
    }
    if (phase === 'connected' || phase === 'degraded') {
      if (sessionSince != null) {
        sessionBaseMs += Math.max(0, Date.now() - sessionSince);
        sessionSince = null;
      }
      phase = 'waiting-network';
      phaseSince = Date.now();
      clearHealth();
      stopTrafficPolling();
      curDownBps = 0;
      curUpBps = 0;
      emitSnapshot();
      emitTraffic();
      scheduleWaitingRecovery();
    } else {
      if (phase === 'waiting-network') scheduleWaitingRecovery();
      emitSnapshot();
    }
  }

  function onOnline(): void {
    const was = networkOnline;
    networkOnline = true;
    clearWaitingRecovery();
    if (!was) {
      pushEvent({ kind: 'network-online', text: '' });
      logApp('info', 'network online');
    }
    if (phase === 'waiting-network') {
      if (vpnState !== 'connected') refreshNativeVpnState();
      if (vpnState === 'connected') {
        resumeTunnelFromWaiting();
      } else if (desired) {
        connect(undefined, { switchReason: 'reconnect' });
      }
      return;
    }
    if (phase === 'connected' && settings.failover) scheduleHealth(1500);
    emitSnapshot();
  }

  // ------------------------------------------------------------------ native event receiver

  function handleNativeEvent(type: string, p: any): void {
    if (!p || typeof p !== 'object') return;
    if (type === 'http') {
      const cb = pendingHttp.get(p.id);
      if (cb) {
        pendingHttp.delete(p.id);
        cb(p as HttpResult);
      }
      return;
    }
    if (type === 'vpn') {
      const st = p.state as NativeVpnState;
      if (st === 'connected') {
        onNativeConnected(p);
      } else if (st === 'failed') {
        handleVpnFailed(typeof p.error === 'string' ? p.error : 'failed');
      } else if (st === 'disconnected') {
        vpnState = 'disconnected';
        const unexpected = desired && phase !== 'disconnecting' && phase !== 'waiting-network';
        finalizeDisconnected(unexpected);
      } else if (st === 'connecting') {
        vpnState = 'connecting';
        if (phase === 'disconnected' || phase === 'failed') {
          const sel = selectedServer();
          phase = 'connecting';
          phaseSince = Date.now();
          desired = true;
          targetServerId = sel?.id ?? null;
          targetServerName = sel?.name ?? null;
          lastError = null;
          emitSnapshot();
        }
      } else if (st === 'disconnecting') {
        vpnState = 'disconnecting';
      }
      return;
    }
    if (type === 'network') {
      const online = p.online !== false;
      const changed = !!p.changed;
      if (!online) {
        onOffline();
        return;
      }
      if (!networkOnline || phase === 'waiting-network') {
        onOnline();
        return;
      }
      // Only an established tunnel reacts to an underlying network switch. While connecting /
      // switching / reconnecting the tunnel is already being (re)built, and events that arrive
      // right after our own vpnStart/vpn connected are caused by the tun itself — reconnecting on
      // those restarts the VPN again and loops forever.
      if (changed && settings.autoReconnect && desired && (phase === 'connected' || phase === 'degraded')) {
        const settleLeft = NETWORK_RECONNECT_COOLDOWN_MS - (Date.now() - Math.max(lastVpnStartAt, lastNativeConnectedAt));
        if (settleLeft > 0) {
          logApp('info', 'network changed — ignored (tunnel just settled)');
          return;
        }
        logApp('info', 'network changed — reconnecting');
        connect(selectedServer()?.id, { switchReason: 'reconnect' });
      }
      return;
    }
    if (type === 'probe') {
      if (p.id !== probeRunId) return;
      const sid = probeTagToServer.get(p.tag) ?? probeTagToServer.get(p.id) ?? p.serverId;
      const srv = typeof sid === 'string' ? servers.find((s) => s.id === sid) : undefined;
      if (srv) {
        srv.lastDelayMs = typeof p.ms === 'number' && p.ms > 0 ? p.ms : null;
        srv.lastProbeAt = Date.now();
        save();
      }
      probeProgress = { ...probeProgress, done: Math.min(probeProgress.total, probeProgress.done + 1) };
      emitProgress();
      if (pingMeasureServerId && sid === pingMeasureServerId) {
        pingMeasuring = false;
        pingMeasureServerId = null;
      }
      emitData();
      emitPing();
      return;
    }
    if (type === 'update') {
      const st = typeof p.status === 'string' ? p.status : '';
      if (st === 'error') logApp('error', `update: ${typeof p.error === 'string' ? p.error : 'failed'}`);
      else if (st) logApp('info', `update: ${st}`);
      return;
    }
    if (type === 'probeDone') {
      if (p.id === probeRunId) {
        probing = false;
        probeProgress = { done: probeProgress.total, total: probeProgress.total, running: false };
        emitProgress();
        if (pingMeasuring) {
          pingMeasuring = false;
          pingMeasureServerId = null;
          emitPing();
        }
      }
    }
  }

  window.__dizoFromNative = (type: string, payload: string) => {
    try {
      handleNativeEvent(type, JSON.parse(payload));
    } catch (e) {
      // Never let a malformed native event break the UI.
      logApp('error', `native event ${type}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // Quick Settings tile asks the WebView to toggle the tunnel (see MainActivity/DizoTileService).
  window.__dizoTileToggle = () => {
    void command({ type: 'toggle' });
  };

  window.__dizoResume = () => syncNetworkOnResume();

  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncNetworkOnResume();
  });
  window.addEventListener('focus', () => syncNetworkOnResume());
  window.addEventListener('pageshow', () => syncNetworkOnResume());

  // ------------------------------------------------------------------ bootstrap

  function readNativeInfo(): void {
    try {
      if (Native) info = { ...info, ...JSON.parse(Native.getInfo()) };
    } catch {
      /* ignore */
    }
  }

  function appInfo(): AppInfo {
    return {
      version: info.version || '0.1.13',
      coreVersion: info.coreVersion || null,
      platform: 'android',
      dataDir: info.filesDir || '',
      systemLocale: info.locale || navigator.language || 'ru-RU',
      isElevated: false,
    };
  }

  function updateSettingsCmd(patch: Partial<AppSettings>): CommandResult {
    const prev = settings;
    // connectionMode is always TUN on Android (the desktop-only rows are hidden and a reset patch
    // carries DEFAULT_SETTINGS); sanitizeSettings forces the platform values.
    const next = sanitizeSettings({
      ...prev,
      ...patch,
      ...(patch.greenAccent !== undefined && patch.accentColor === undefined
        ? { accentColor: patch.greenAccent ? 'green' : 'mono' }
        : {}),
      ...(patch.rulesConfig ? { rulesConfig: { ...prev.rulesConfig, ...patch.rulesConfig } } : {}),
      connectionMode: 'tun',
      lastServerId: 'lastServerId' in patch ? patch.lastServerId ?? null : prev.lastServerId,
    });
    const routingChanged = next.routingMode !== prev.routingMode;
    // Toggling a rule only changes the running config in "rules" mode (smart is a fixed preset).
    const rulesChanged =
      next.routingMode === 'rules' &&
      prev.routingMode === 'rules' &&
      (Object.keys(next.rulesConfig) as (keyof AppSettings['rulesConfig'])[]).some(
        (k) => next.rulesConfig[k] !== prev.rulesConfig[k],
      );
    const killSwitchChanged = next.killSwitch !== prev.killSwitch;
    const appsChanged = JSON.stringify(next.appRules) !== JSON.stringify(prev.appRules);
    settings = next;
    syncNotificationServer();
    if (next.failover && !prev.failover) {
      healthFails = 0;
      if (phase === 'connected') scheduleHealth(HEALTH_FIRST_MS);
    }
    if (!next.failover) {
      clearHealth();
      healthFails = 0;
    }
    save();
    emitData();
    emitSnapshot();
    if ((routingChanged || rulesChanged || killSwitchChanged || appsChanged) && desired && isActive()) {
      connect(selectedServer()?.id, { switchReason: 'reconnect' });
    }
    return { ok: true };
  }

  // ------------------------------------------------------------------ updates

  const UPDATE_REPO = 'doctorBax/dizo';

  function isNewerVersion(candidate: string, current: string): boolean {
    const a = candidate.replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
    const b = current.replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      if (d !== 0) return d > 0;
    }
    return false;
  }

  async function checkUpdateCmd(): Promise<CommandResult> {
    const current = info.version || '0.1.13';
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
    if (!Native) return { ok: true, data: base };
    const res = await nativeHttp(
      `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`,
      { Accept: 'application/vnd.github+json', 'User-Agent': 'Dizo-Updater' },
      10000,
    );
    if (res.error) return { ok: false, error: res.error };
    if (res.status === 404) return { ok: true, data: base };
    if (typeof res.status !== 'number' || res.status < 200 || res.status >= 300) return { ok: false, error: `HTTP ${res.status ?? 0}` };
    try {
      const j = JSON.parse(res.body || '{}') as {
        tag_name?: string;
        html_url?: string;
        body?: string;
        assets?: { name?: string; browser_download_url?: string }[];
      };
      const latest = String(j.tag_name ?? '').replace(/^v/i, '');
      const asset = (Array.isArray(j.assets) ? j.assets : []).find((a) => /^Dizo-android-.*\.apk$/i.test(String(a.name ?? '')));
      const data: UpdateInfo = {
        current,
        latest: latest || current,
        available: !!latest && isNewerVersion(latest, current),
        url: j.html_url ?? null,
        assetUrl: asset?.browser_download_url ?? null,
        assetName: asset?.name ?? null,
        notes: j.body ?? null,
        error: null,
      };
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async function command(cmd: RendererCommand): Promise<CommandResult> {
    try {
      switch (cmd.type) {
        case 'connect': {
          if (phase === 'disconnected' || phase === 'failed') connect();
          return { ok: true };
        }
        case 'disconnect': {
          disconnect();
          return { ok: true };
        }
        case 'toggle': {
          if (isActive()) disconnect();
          else if (phase === 'disconnected' || phase === 'failed') connect();
          return { ok: true };
        }
        case 'selectServer': {
          const s = servers.find((x) => x.id === cmd.serverId && !x.hidden);
          if (!s) return { ok: false, error: 'not_found' };
          if (s.id === settings.lastServerId && (phase === 'connected' || phase === 'connecting' || phase === 'switching')) {
            return { ok: true };
          }
          if (isActive() && desired) {
            pushEvent({ kind: 'user-switch', text: '', name: s.name });
            logApp('info', `switch: ${s.name}`);
            connect(s.id, { switchReason: 'user' });
          } else {
            settings.lastServerId = s.id;
            save();
            emitAll();
          }
          return { ok: true };
        }
        case 'remeasurePing': {
          const sel = selectedServer();
          if (!sel || probing) return { ok: true };
          pingMeasuring = true;
          pingMeasureServerId = sel.id;
          emitPing();
          runProbe([sel.id], true);
          return { ok: true };
        }
        case 'pingAll': {
          pingAllVisible();
          return { ok: true };
        }
        case 'pingServer': {
          if (probing) return { ok: true };
          runProbe([cmd.serverId]);
          return { ok: true };
        }
        case 'addSubscription':
          return await addSubscriptionCmd(cmd.input);
        case 'editSubscription':
          return await editSubscriptionCmd(cmd.subscriptionId, cmd.patch);
        case 'updateSubscription':
          return await updateSubscriptionCmd(cmd.subscriptionId);
        case 'updateAllSubscriptions': {
          for (const sub of [...subscriptions]) await updateSubscriptionCmd(sub.id);
          return { ok: true };
        }
        case 'removeSubscription': {
          const sub = subscriptions.find((s) => s.id === cmd.subscriptionId);
          if (!sub) return { ok: false, error: 'Подписка не найдена' };
          const currentId = settings.lastServerId;
          const removed = servers.filter((s) => s.subscriptionId === cmd.subscriptionId).map((s) => s.id);
          subscriptions = subscriptions.filter((s) => s.id !== cmd.subscriptionId);
          servers = servers.filter((s) => s.subscriptionId !== cmd.subscriptionId);
          afterServersRemoved(removed, currentId);
          return { ok: true };
        }
        case 'importLinks':
          return importParsed(cmd.text);
        case 'importFromFile':
          return { ok: false, error: 'cancelled' };
        case 'addManualServer':
          return importParsed(cmd.text, cmd.name);
        case 'togglePin': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (!s) return { ok: false, error: 'not_found' };
          s.pinned = !s.pinned;
          save();
          emitData();
          return { ok: true };
        }
        case 'toggleHide': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (!s) return { ok: false, error: 'not_found' };
          const currentId = settings.lastServerId;
          s.hidden = !s.hidden;
          if (s.hidden) afterServersRemoved([s.id], currentId);
          else {
            ensureSelected();
            save();
            emitAll();
          }
          return { ok: true };
        }
        case 'removeServer': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (!s) return { ok: false, error: 'not_found' };
          const currentId = settings.lastServerId;
          servers = servers.filter((x) => x.id !== cmd.serverId);
          afterServersRemoved([s.id], currentId);
          return { ok: true };
        }
        case 'updateSettings':
          return updateSettingsCmd(cmd.patch);
        case 'getConnections': {
          const c = await readConnections();
          listeners.connections.forEach((cb) => cb(c));
          return { ok: true, data: c };
        }
        case 'closeConnection': {
          const base = apiBase();
          if (!base) return { ok: true };
          await nativeRequest('DELETE', `${base}/connections/${encodeURIComponent(cmd.id)}`, apiAuth(), 4000);
          return { ok: true };
        }
        case 'closeAllConnections': {
          const base = apiBase();
          if (!base) return { ok: true };
          await nativeRequest('DELETE', `${base}/connections`, apiAuth(), 4000);
          return { ok: true };
        }
        case 'getLogs':
          return { ok: true, data: logs.slice(-400) };
        case 'getRules':
          return { ok: true, data: rulesView() };
        case 'listAppChoices': {
          try {
            const raw = Native?.listApps?.();
            const arr = raw ? (JSON.parse(raw) as { name?: string; label?: string; icon?: string }[]) : [];
            const data = (Array.isArray(arr) ? arr : [])
              .filter((a) => typeof a?.name === 'string' && a.name)
              .map((a) => ({ id: a.name as string, name: a.name as string, label: a.label || (a.name as string), icon: a.icon || null }));
            return { ok: true, data };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }
        case 'pickExecutable':
          return { ok: true, data: null };
        case 'exportData':
          return exportBackup();
        case 'importData':
          return importBackup();
        case 'openExternal': {
          if (/^https?:\/\//i.test(cmd.url)) {
            try {
              Native?.openUrl?.(cmd.url);
            } catch {
              /* ignore */
            }
          }
          return { ok: true };
        }
        case 'windowTheme': {
          try {
            Native?.setTheme?.(cmd.theme === 'dark');
          } catch {
            /* ignore */
          }
          return { ok: true };
        }
        case 'checkUpdate':
          return await checkUpdateCmd();
        case 'installUpdate': {
          if (!/^https:\/\/(github\.com|objects\.githubusercontent\.com|github-releases\.githubusercontent\.com)\//i.test(cmd.url)) {
            return { ok: false, error: 'bad_update_url' };
          }
          try {
            if (typeof Native?.installUpdate === 'function') Native.installUpdate(cmd.url);
            else Native?.openUrl?.(cmd.url);
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
          return { ok: true };
        }
        default:
          return { ok: true };
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async function bootstrap(): Promise<Bootstrap> {
    readNativeInfo();
    load();
    try {
      if (Native) {
        const st = JSON.parse(Native.vpnStatus()) as { state?: NativeVpnState; since?: number; error?: string };
        vpnState = st.state ?? 'disconnected';
        if (vpnState === 'connected') {
          phase = 'connected';
          phaseSince = Date.now();
          sessionSince = typeof st.since === 'number' ? st.since : Date.now();
          desired = true;
          tunnelApi = savedTunnel;
        } else if (vpnState === 'connecting') {
          phase = 'connecting';
          phaseSince = Date.now();
          desired = true;
          const sel = selectedServer();
          targetServerId = sel?.id ?? null;
          targetServerName = sel?.name ?? null;
          tunnelApi = savedTunnel;
        } else {
          tunnelApi = null;
          savedTunnel = null;
        }
      }
    } catch {
      /* ignore */
    }
    ensureSelected();
    const ns = nativeNetworkOnline();
    if (ns !== null) networkOnline = ns;
    if (phase === 'connected') {
      if (!networkOnline) {
        // WebView opened while the system reports offline: the tunnel may still be alive, so show
        // the waiting state and verify immediately through a real probe instead of staying stuck.
        if (sessionSince != null) {
          sessionBaseMs += Math.max(0, Date.now() - sessionSince);
          sessionSince = null;
        }
        phase = 'waiting-network';
        phaseSince = Date.now();
        scheduleWaitingRecovery(0);
      } else {
        scheduleHealth(HEALTH_FIRST_MS);
        startTrafficPolling();
      }
    }
    logApp('info', `Dizo ${info.version} · sing-box ${info.coreVersion} · Android ${info.sdkInt}`);
    window.setTimeout(() => {
      void runAutoUpdates();
    }, 1500);
    window.setInterval(() => {
      void runAutoUpdates();
    }, 30 * 60_000);
    return {
      settings: { ...settings },
      servers: cloneServers(servers),
      subscriptions: cloneSubs(subscriptions),
      tunnel: snapshot(),
      ping: pingState(),
      traffic: buildTraffic(),
      appInfo: appInfo(),
      rules: rulesView(),
    };
  }

  return {
    isElectron: true,
    bootstrap,
    command,
    async readClipboard() {
      try {
        return Native?.readClipboard?.() ?? '';
      } catch {
        return '';
      }
    },
    onSnapshot(cb) {
      listeners.snapshot.add(cb);
      return () => listeners.snapshot.delete(cb);
    },
    onPing(cb) {
      listeners.ping.add(cb);
      return () => listeners.ping.delete(cb);
    },
    onTraffic(cb) {
      listeners.traffic.add(cb);
      return () => listeners.traffic.delete(cb);
    },
    onData(cb) {
      listeners.data.add(cb);
      return () => listeners.data.delete(cb);
    },
    onConnections(cb) {
      listeners.connections.add(cb);
      return () => listeners.connections.delete(cb);
    },
    onPingProgress(cb) {
      listeners.progress.add(cb);
      return () => listeners.progress.delete(cb);
    },
    onLogs(cb) {
      listeners.logs.add(cb);
      return () => listeners.logs.delete(cb);
    },
  };
}

