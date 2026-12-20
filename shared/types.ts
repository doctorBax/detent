// Shared contract between the Electron main process (engine) and the renderer UI.
// Keep this file dependency-free: it is imported by both sides.

export type ProtocolType =
  | 'vless'
  | 'vmess'
  | 'trojan'
  | 'shadowsocks'
  | 'hysteria2'
  | 'tuic'
  | 'wireguard'
  | 'socks'
  | 'http';

/**
 * Load-balanced "auto" server parsed from an Xray subscription balancer (leastLoad).
 * The app runs it as a sing-box `urltest` group over the member outbounds.
 */
export interface ServerGroup {
  strategy: 'urltest';
  outbounds: Record<string, unknown>[];
}

export interface ServerProfile {
  id: string;
  subscriptionId: string | null;
  name: string;
  type: ProtocolType;
  server: string;
  port: number;
  /** Complete sing-box outbound object (without `tag` — tag is assigned at build time). */
  outbound: Record<string, unknown>;
  /** Set when this profile is an auto-balancer group; `outbound` mirrors the first member. */
  group?: ServerGroup | null;
  pinned: boolean;
  hidden: boolean;
  /** Position within its subscription (or global order for manual servers). */
  order: number;
  lastUsedAt: number | null;
  lastDelayMs: number | null;
  lastProbeAt: number | null;
  /** ISO 3166-1 alpha-2 uppercase, derived from a leading flag emoji or server name. */
  countryCode: string | null;
}

export type UaPreset = 'dizo' | 'happ' | 'incy' | 'v2rayn' | 'clash' | 'custom';

/** Upper bound for subscription auto-update interval, in minutes (336 hours = 14 days). */
export const MAX_UPDATE_INTERVAL_MIN = 336 * 60;

export type RouteTarget = 'direct' | 'proxy' | 'block';

/** Portable routing rule parsed from a subscription (Clash `rules:` / Xray / sing-box `route.rules`). */
export interface SubRouteRule {
  kind: 'domain' | 'domain-suffix' | 'domain-keyword' | 'ip-cidr' | 'port' | 'geoip' | 'geosite' | 'process-name' | 'final';
  value: string;
  target: RouteTarget;
}

const SUB_RULE_KINDS = ['domain', 'domain-suffix', 'domain-keyword', 'ip-cidr', 'port', 'geoip', 'geosite', 'process-name', 'final'];

/** Validate and normalize a rule value for its matcher kind. Returns '' when unusable. */
export function cleanMatcherValue(kind: string, raw: unknown): string {
  let value = String(raw ?? '').trim().replace(/^["']|["']$/g, '').trim();
  if (!value || value.length > 200) return '';
  if (kind === 'domain' || kind === 'domain-suffix' || kind === 'domain-keyword') {
    return value.toLowerCase().replace(/^\.+|\.+$/g, '');
  }
  if (kind === 'ip-cidr') {
    // Bare IPs are accepted and compiled as single-host prefixes.
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return `${value}/32`;
    if (/^[0-9a-fA-F:]+$/.test(value) && value.includes(':')) return `${value}/128`;
    return /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(value) ? value : '';
  }
  if (kind === 'port') {
    const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(value);
    if (!m) return '';
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > 65535 || a > b) return '';
    return a === b ? String(a) : `${a}-${b}`;
  }
  if (kind === 'geoip') {
    const code = value.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return code === 'lan' || code === 'private' ? '' : code.toUpperCase();
  }
  if (kind === 'geosite') {
    return value.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  }
  if (kind === 'process-name') return value.slice(0, 120);
  return value;
}

export function normalizeSubRouteRules(input: unknown): SubRouteRule[] | null {
  if (!Array.isArray(input)) return null;
  const out: SubRouteRule[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<SubRouteRule>;
    if (typeof r.kind !== 'string' || !SUB_RULE_KINDS.includes(r.kind)) continue;
    if (r.target !== 'direct' && r.target !== 'proxy' && r.target !== 'block') continue;
    if (r.kind === 'final') {
      out.push({ kind: 'final', value: '', target: r.target });
    } else {
      const value = cleanMatcherValue(r.kind, r.value);
      if (!value) continue;
      out.push({ kind: r.kind, value, target: r.target });
    }
    if (out.length >= 500) break;
  }
  return out.length ? out : null;
}

/** User-defined routing rule (Happ/Incy-style custom rules). */
export type CustomRuleKind = 'domain' | 'domain-suffix' | 'domain-keyword' | 'ip-cidr' | 'port' | 'process-name' | 'geosite' | 'geoip';

export const CUSTOM_RULE_KINDS: CustomRuleKind[] = [
  'domain-suffix',
  'domain',
  'domain-keyword',
  'ip-cidr',
  'port',
  'process-name',
  'geosite',
  'geoip',
];

export interface CustomRouteRule {
  id: string;
  kind: CustomRuleKind;
  value: string;
  target: RouteTarget;
  enabled: boolean;
}

export function normalizeCustomRules(input: unknown): CustomRouteRule[] {
  if (!Array.isArray(input)) return [];
  const out: CustomRouteRule[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<CustomRouteRule>;
    if (typeof r.kind !== 'string' || !CUSTOM_RULE_KINDS.includes(r.kind)) continue;
    if (r.target !== 'direct' && r.target !== 'proxy' && r.target !== 'block') continue;
    const value = cleanMatcherValue(r.kind, r.value);
    if (!value) continue;
    const key = `${r.kind}:${value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(r.id) ? r.id : `rule${out.length}`;
    out.push({ id, kind: r.kind, value, target: r.target, enabled: r.enabled !== false });
    if (out.length >= 200) break;
  }
  return out;
}

export interface Subscription {
  id: string;
  name: string;
  url: string;
  userAgentPreset: UaPreset;
  customUserAgent: string | null;
  sendHwid: boolean;
  allowInsecureHttp: boolean;
  autoUpdate: boolean;
  updateIntervalMin: number;
  lastUpdatedAt: number | null;
  lastError: string | null;
  /** Unix seconds from `subscription-userinfo`, if the panel sent it. */
  expireAt: number | null;
  totalBytes: number | null;
  usedBytes: number | null;
  /** Routing rules shipped by the subscription (used by the "subscription" routing mode). */
  routing?: SubRouteRule[] | null;
}

export type ThemeSetting = 'auto' | 'dark' | 'light';
export type ButtonPlacement = 'top' | 'thumb';
export type LanguageSetting = 'system' | 'ru' | 'en';
export type ConnectionMode = 'system-proxy' | 'tun';
export type RoutingMode = 'smart' | 'all' | 'rules' | 'subscription';

/** Optional rules that can be switched on/off individually in the `rules` routing mode. */
export type RuleToggleKey = 'ruDomains' | 'ruIp' | 'ads';

export interface RuleToggles {
  ruDomains: boolean;
  ruIp: boolean;
  ads: boolean;
}

export const DEFAULT_RULE_TOGGLES: RuleToggles = {
  ruDomains: true,
  ruIp: true,
  ads: true,
};

export function normalizeRuleToggles(input: Partial<RuleToggles> | null | undefined): RuleToggles {
  return {
    ruDomains: input?.ruDomains !== false,
    ruIp: input?.ruIp !== false,
    ads: input?.ads !== false,
  };
}

export type AccentColor = 'green' | 'blue' | 'cyan' | 'amber' | 'pink' | 'mono';

export const ACCENT_COLORS: AccentColor[] = ['green', 'blue', 'cyan', 'amber', 'pink', 'mono'];

export function normalizeAccent(input: unknown, legacyGreenAccent?: unknown): AccentColor {
  if (typeof input === 'string' && (ACCENT_COLORS as string[]).includes(input)) return input as AccentColor;
  if (legacyGreenAccent === false) return 'mono';
  return 'green';
}

export type AppRuleTarget = 'proxy' | 'direct' | 'block';

/** Per-application routing rule (process name on desktop, package name on Android). */
export interface AppRule {
  id: string;
  process: string;
  target: AppRuleTarget;
  enabled: boolean;
  /** Human app name shown in the UI (Android label; desktop may omit). */
  label?: string | null;
  /** Small data-URL icon captured from the process/app list for display in the rules list. */
  icon?: string | null;
}

/** Entry returned by the process/app picker (running processes on desktop, installed apps on Android). */
export interface AppChoice {
  id: string;
  /** Process basename (desktop) or Android package name. */
  name: string;
  /** Display name (Android app label; defaults to name). */
  label?: string | null;
  icon?: string | null;
  path?: string | null;
}

/** Normalize process name: basename only, trimmed, bounded length. */
export function cleanProcessName(raw: string): string {
  let s = String(raw ?? '').trim().replace(/^["']|["']$/g, '');
  const cut = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (cut >= 0) s = s.slice(cut + 1);
  return s.trim().slice(0, 80);
}

export function normalizeAppRules(input: unknown): AppRule[] {
  if (!Array.isArray(input)) return [];
  const out: AppRule[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Partial<AppRule>;
    const process = cleanProcessName(typeof r.process === 'string' ? r.process : '');
    if (!process) continue;
    const key = process.toLowerCase();
    if (seen.has(key)) continue;
    if (r.target !== 'proxy' && r.target !== 'direct' && r.target !== 'block') continue;
    seen.add(key);
    const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(r.id) ? r.id : `app${out.length}`;
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 120) : null;
    const icon =
      typeof r.icon === 'string' &&
      r.icon.length <= 120000 &&
      /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(r.icon)
        ? r.icon
        : null;
    out.push({
      id,
      process,
      target: r.target,
      enabled: r.enabled !== false,
      ...(label ? { label } : {}),
      ...(icon ? { icon } : {}),
    });
    if (out.length >= 100) break;
  }
  return out;
}

export interface AppSettings {
  theme: ThemeSetting;
  /** Accent palette for the connected state and live indicators. */
  accentColor: AccentColor;
  /** @deprecated legacy boolean mirror of accentColor !== 'mono' (kept for old backups/API). */
  greenAccent: boolean;
  buttonPlacement: ButtonPlacement;
  language: LanguageSetting;
  failover: boolean;
  showInspector: boolean;
  connectionMode: ConnectionMode;
  routingMode: RoutingMode;
  /** Which optional rules are enabled in the `rules` routing mode (smart/all ignore this). */
  rulesConfig: RuleToggles;
  /** Custom routing rules applied in smart/rules modes, before the preset rule-sets. */
  customRules: CustomRouteRule[];
  /** Per-application rules (process name → proxy/direct/block). Desktop only. */
  appRules: AppRule[];
  /** Keep blocking direct traffic when the TUN tunnel drops (kill switch). */
  killSwitch: boolean;
  /** Reconnect automatically after network changes or unexpected drops. */
  autoReconnect: boolean;
  closeToTray: boolean;
  autoStart: boolean;
  /** Opt-in anonymous error reports to the analytics server (off by default). */
  sendErrorReports: boolean;
  lastServerId: string | null;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  accentColor: 'green',
  greenAccent: true,
  buttonPlacement: 'top',
  language: 'system',
  failover: true,
  showInspector: true,
  connectionMode: 'system-proxy',
  routingMode: 'smart',
  rulesConfig: { ...DEFAULT_RULE_TOGGLES },
  customRules: [],
  appRules: [],
  killSwitch: false,
  autoReconnect: true,
  closeToTray: true,
  autoStart: false,
  sendErrorReports: false,
  lastServerId: null,
};

export type TunnelPhase =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'degraded'
  | 'switching'
  | 'reconnecting'
  | 'waiting-network'
  | 'disconnecting'
  | 'failed';

export type SwitchReason = 'auto' | 'user' | 'reconnect';

export interface EngineEvent {
  ts: number;
  kind:
    | 'connect'
    | 'disconnect'
    | 'connected'
    | 'failed'
    | 'probe-fail'
    | 'failover-start'
    | 'failover-done'
    | 'failover-failed'
    | 'failover-paused'
    | 'network-offline'
    | 'network-online'
    | 'user-switch'
    | 'core-restart'
    | 'recovered'
    | 'restored'
    | 'info';
  text: string;
  detail?: string;
  /** Structured params for localized rendering in the UI. */
  name?: string;
  from?: string;
  to?: string;
  n?: number;
  reason?: string;
}

/**
 * The single authoritative snapshot rendered by the UI.
 * Every visual element derives from this object — never keep a second copy of
 * "which server is active" anywhere in the renderer.
 */
export interface TunnelSnapshot {
  seq: number;
  phase: TunnelPhase;
  /** Server the tunnel is actually on (or the target while connecting/switching). */
  serverId: string | null;
  serverName: string | null;
  subscriptionName: string | null;
  /** Epoch ms of the last transition into this phase. */
  phaseSince: number;
  /** Epoch ms when the current connected session started (null when not connected). */
  sessionSince: number | null;
  /** Accumulated connected ms from earlier segments of this session (pauses). */
  sessionBaseMs: number;
  /** Target of an in-flight switch/connect (may equal serverId for plain connect). */
  targetServerId: string | null;
  targetServerName: string | null;
  /** Source server during a switch. */
  fromServerId: string | null;
  fromServerName: string | null;
  switchReason: SwitchReason | null;
  failoverEnabled: boolean;
  /** Underlying internet availability (independent of the tunnel). */
  networkOnline: boolean;
  autoSwitchCount: number;
  lastAutoSwitchAt: number | null;
  lastAutoSwitchFrom: string | null;
  /** Server the last automatic failover moved to. The "auto-switched" notice is shown only while the tunnel is still on it. */
  lastAutoSwitchToId: string | null;
  /** Failover paused because of the anti-flap budget; phase stays connected/degraded. */
  failoverPausedUntil: number | null;
  lastError: string | null;
  attempt: number;
  coreVersion: string | null;
  connectionMode: ConnectionMode;
  proxyPort: number | null;
  events: EngineEvent[];
}

export interface PingState {
  serverId: string | null;
  ms: number | null;
  lossPct: number | null;
  measuring: boolean;
  at: number | null;
}

export interface TrafficPoint {
  t: number;
  up: number;
  down: number;
}

export interface DailyTraffic {
  /** YYYY-MM-DD in local time */
  date: string;
  up: number;
  down: number;
}

export interface TrafficState {
  upBps: number;
  downBps: number;
  sessionUp: number;
  sessionDown: number;
  todayUp: number;
  todayDown: number;
  history: TrafficPoint[];
  daily: DailyTraffic[];
}

export interface ConnectionEntry {
  id: string;
  host: string;
  destinationIP: string;
  destinationPort: number;
  network: string;
  rule: string;
  rulePayload: string;
  chains: string[];
  upload: number;
  download: number;
  start: string;
  process: string | null;
}

export interface ConnectionsState {
  entries: ConnectionEntry[];
  uploadTotal: number;
  downloadTotal: number;
  at: number;
}

export interface RuleView {
  id: string;
  title: string;
  detail: string;
  target: string;
  kind: 'rule' | 'final' | 'dns' | 'app';
  /** Matcher kind for custom/subscription rules, used by the UI to localize the rule type. */
  ruleKind?: string;
  /** Set on optional rules in `rules` mode; maps the row to a switch in settings.rulesConfig. */
  toggleKey?: RuleToggleKey;
  /** False when the rule is shown but switched off (its traffic falls through to the final rule). */
  enabled?: boolean;
  /** True for rules backed by a downloadable remote rule-set (omitted when rule-sets are disabled). */
  requiresRuleSet?: boolean;
}

export interface RulesView {
  mode: RoutingMode;
  modeLabel: string;
  rules: RuleView[];
  dns: string[];
  ruleSets: { tag: string; url: string }[];
}

export interface AppInfo {
  version: string;
  coreVersion: string | null;
  platform: string;
  dataDir: string;
  systemLocale: string;
  isElevated: boolean;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  /** Human-facing release page. */
  url: string | null;
  /** Direct asset download (installer / APK) when the release provides one. */
  assetUrl: string | null;
  assetName: string | null;
  notes: string | null;
  error: string | null;
}

export interface Bootstrap {
  settings: AppSettings;
  servers: ServerProfile[];
  subscriptions: Subscription[];
  tunnel: TunnelSnapshot;
  ping: PingState;
  traffic: TrafficState;
  appInfo: AppInfo;
  rules: RulesView;
}

export interface AddSubscriptionInput {
  url: string;
  name?: string;
  userAgentPreset?: UaPreset;
  customUserAgent?: string | null;
  sendHwid?: boolean;
  allowInsecureHttp?: boolean;
  autoUpdate?: boolean;
  updateIntervalMin?: number;
}

export interface EditSubscriptionInput {
  url?: string;
  name?: string;
  userAgentPreset?: UaPreset;
  customUserAgent?: string | null;
  sendHwid?: boolean;
  allowInsecureHttp?: boolean;
  autoUpdate?: boolean;
  updateIntervalMin?: number;
}

export interface ImportResult {
  ok: boolean;
  added: number;
  skipped: number;
  error?: string;
  subscriptionId?: string;
}

export interface PingAllProgress {
  done: number;
  total: number;
  running: boolean;
}

export interface LogLine {
  ts: number;
  source: 'core' | 'app';
  level: string;
  text: string;
}

export type RendererCommand =
  | { type: 'connect' }
  | { type: 'disconnect' }
  | { type: 'toggle' }
  | { type: 'selectServer'; serverId: string }
  | { type: 'remeasurePing' }
  | { type: 'pingAll' }
  | { type: 'pingServer'; serverId: string }
  | { type: 'addSubscription'; input: AddSubscriptionInput }
  | { type: 'editSubscription'; subscriptionId: string; patch: EditSubscriptionInput }
  | { type: 'updateSubscription'; subscriptionId: string }
  | { type: 'updateAllSubscriptions' }
  | { type: 'removeSubscription'; subscriptionId: string }
  | { type: 'importLinks'; text: string }
  | { type: 'importFromFile' }
  | { type: 'addManualServer'; text: string; name?: string }
  | { type: 'togglePin'; serverId: string }
  | { type: 'toggleHide'; serverId: string }
  | { type: 'removeServer'; serverId: string }
  | { type: 'updateSettings'; patch: Partial<AppSettings> }
  | { type: 'getConnections' }
  | { type: 'closeConnection'; id: string }
  | { type: 'closeAllConnections' }
  | { type: 'getLogs' }
  | { type: 'getRules' }
  | { type: 'listAppChoices' }
  | { type: 'pickExecutable' }
  | { type: 'exportData' }
  | { type: 'importData' }
  | { type: 'openExternal'; url: string }
  | { type: 'windowTheme'; theme: 'dark' | 'light' }
  | { type: 'checkUpdate' }
  | { type: 'installUpdate'; url: string };

export type CommandResult = { ok: boolean; error?: string; data?: unknown };

/** API exposed on `window.dizo` by the preload script. */
export interface DizoBridge {
  isElectron: true;
  bootstrap(): Promise<Bootstrap>;
  command(cmd: RendererCommand): Promise<CommandResult>;
  /** Read text from the OS clipboard (used by the paste buttons in forms). */
  readClipboard(): Promise<string>;
  onSnapshot(cb: (s: TunnelSnapshot) => void): () => void;
  onPing(cb: (p: PingState) => void): () => void;
  onTraffic(cb: (t: TrafficState) => void): () => void;
  onData(cb: (d: { servers: ServerProfile[]; subscriptions: Subscription[]; settings: AppSettings; rules: RulesView }) => void): () => void;
  onConnections(cb: (c: ConnectionsState) => void): () => void;
  onPingProgress(cb: (p: PingAllProgress) => void): () => void;
  onLogs(cb: (lines: LogLine[]) => void): () => void;
}

declare global {
  interface Window {
    dizo?: DizoBridge;
  }
}
