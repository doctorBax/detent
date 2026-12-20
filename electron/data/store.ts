import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_SETTINGS,
  MAX_UPDATE_INTERVAL_MIN,
  normalizeAccent,
  normalizeAppRules,
  normalizeCustomRules,
  normalizeRuleToggles,
  normalizeSubRouteRules,
  type AppSettings,
  type ServerProfile,
  type Subscription,
} from '../../shared/types';

export interface Identity {
  /** 20-digit user id (first digit 1..9) — Happ-style spoof identity. */
  userId: string;
  /** 16 lowercase hex chars — HWID sent as x-hwid / X-Device-ID. */
  hwid: string;
}

export interface PersistedData {
  version: 1;
  settings: AppSettings;
  subscriptions: Subscription[];
  servers: ServerProfile[];
  identity: Identity;
}

function randomUserId(): string {
  let s = String(1 + crypto.randomInt(9));
  for (let i = 0; i < 19; i++) s += String(crypto.randomInt(10));
  return s;
}

function randomHwid(): string {
  return crypto.randomBytes(8).toString('hex');
}

export function sanitizeSettings(input: Partial<AppSettings> | undefined | null): AppSettings {
  const s = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  if (!['auto', 'dark', 'light'].includes(s.theme)) s.theme = 'auto';
  if (!['top', 'thumb'].includes(s.buttonPlacement)) s.buttonPlacement = 'top';
  if (!['system', 'ru', 'en'].includes(s.language)) s.language = 'system';
  if (!['system-proxy', 'tun'].includes(s.connectionMode)) s.connectionMode = 'system-proxy';
  if (!['smart', 'all', 'rules', 'subscription'].includes(s.routingMode)) s.routingMode = 'smart';
  s.rulesConfig = normalizeRuleToggles(s.rulesConfig);
  s.customRules = normalizeCustomRules(s.customRules);
  s.appRules = normalizeAppRules(s.appRules);
  s.killSwitch = !!s.killSwitch;
  s.autoReconnect = s.autoReconnect !== false;
  s.accentColor = normalizeAccent((input as Partial<AppSettings> | null | undefined)?.accentColor, (input as Partial<AppSettings> | null | undefined)?.greenAccent);
  s.greenAccent = s.accentColor !== 'mono';
  s.failover = s.failover !== false;
  s.showInspector = s.showInspector !== false;
  s.closeToTray = s.closeToTray !== false;
  s.autoStart = !!s.autoStart;
  s.sendErrorReports = s.sendErrorReports === true;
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
      name: typeof s.name === 'string' ? s.name : 'Subscription',
      url: s.url,
      userAgentPreset: (['dizo', 'happ', 'incy', 'v2rayn', 'clash', 'custom'].includes(s.userAgentPreset ?? '') ? s.userAgentPreset : 'happ') as Subscription['userAgentPreset'],
      customUserAgent: typeof s.customUserAgent === 'string' ? s.customUserAgent : null,
      sendHwid: !!s.sendHwid,
      allowInsecureHttp: !!s.allowInsecureHttp,
      autoUpdate: s.autoUpdate !== false,
      updateIntervalMin: typeof s.updateIntervalMin === 'number' ? Math.max(1, Math.min(MAX_UPDATE_INTERVAL_MIN, Math.round(s.updateIntervalMin))) : 24 * 60,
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

export class DataStore {
  readonly dir: string;
  readonly binDir: string;
  private data: PersistedData;
  private saveTimer: NodeJS.Timeout | null = null;
  private dirty = false;
  /** Set when the existing data file could not be read at startup: never overwrite it with defaults. */
  private writeBlocked = false;

  constructor(dataDir: string, binDir: string) {
    this.dir = dataDir;
    this.binDir = binDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.data = this.loadFromDisk();
  }

  get filePath(): string {
    return path.join(this.dir, 'dizo.json');
  }
  get proxyMarkerPath(): string {
    return path.join(this.dir, 'win-sysproxy.json');
  }
  get dailyTrafficPath(): string {
    return path.join(this.dir, 'daily-traffic.json');
  }
  get coreConfigPath(): string {
    return path.join(this.dir, 'sing-box.run.json');
  }
  get logsDir(): string {
    return path.join(this.dir, 'logs');
  }

  private emptyData(): PersistedData {
    return {
      version: 1,
      settings: { ...DEFAULT_SETTINGS },
      subscriptions: [],
      servers: [],
      identity: { userId: randomUserId(), hwid: randomHwid() },
    };
  }

  private loadFromDisk(): PersistedData {
    let text: string | null = null;
    try {
      if (fs.existsSync(this.filePath)) text = fs.readFileSync(this.filePath, 'utf8');
    } catch (e) {
      // The file exists but cannot be read right now (locked by AV/backup, permissions…).
      // That is NOT corruption: keep the file untouched and refuse to overwrite it this session.
      this.writeBlocked = true;
      console.error('[store] data file exists but cannot be read; saving is disabled for this session', e);
      return this.emptyData();
    }
    if (text != null) {
      try {
        const raw = JSON.parse(text) as Partial<PersistedData>;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SyntaxError('data file is not an object');
        const identity: Identity =
          raw.identity && typeof raw.identity.userId === 'string' && /^\d{20}$/.test(raw.identity.userId) && typeof raw.identity.hwid === 'string' && /^[0-9a-f]{16}$/.test(raw.identity.hwid)
            ? raw.identity
            : { userId: randomUserId(), hwid: randomHwid() };
        return {
          version: 1,
          settings: sanitizeSettings(raw.settings),
          subscriptions: sanitizeSubs(raw.subscriptions),
          servers: sanitizeServers(raw.servers),
          identity,
        };
      } catch (e) {
        // Corrupt file: keep a copy aside and start fresh.
        try {
          fs.copyFileSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
        } catch {
          /* ignore */
        }
      }
    }
    return this.emptyData();
  }

  get dataRef(): PersistedData {
    return this.data;
  }

  replaceData(next: { settings?: Partial<AppSettings>; subscriptions?: Subscription[]; servers?: ServerProfile[] }): void {
    if (next.settings) this.data.settings = sanitizeSettings({ ...this.data.settings, ...next.settings });
    if (next.subscriptions) this.data.subscriptions = sanitizeSubs(next.subscriptions);
    if (next.servers) this.data.servers = sanitizeServers(next.servers);
    this.saveNow();
  }

  /** Debounced save for hot paths (server ping results). */
  save(): void {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 400);
  }

  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.writeBlocked) return; // never overwrite a data file we could not read
    this.dirty = false;
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.filePath);
    } catch (e) {
      this.dirty = true; // keep the pending changes: flush()/the next save retries
      console.error('[store] save failed', e);
    }
  }

  flush(): void {
    if (this.dirty || this.saveTimer) this.saveNow();
  }

  // ---- daily traffic ----
  loadDailyTraffic(): { date: string; up: number; down: number }[] {
    const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const days: { date: string; up: number; down: number }[] = [];
    let stored: Record<string, { up: number; down: number }> = {};
    try {
      if (fs.existsSync(this.dailyTrafficPath)) {
        const j = JSON.parse(fs.readFileSync(this.dailyTrafficPath, 'utf8'));
        if (j && typeof j === 'object' && j.days && typeof j.days === 'object') stored = j.days;
      }
    } catch {
      stored = {};
    }
    const now = new Date();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const k = key(d);
      days.push({ date: k, up: Math.max(0, Number(stored[k]?.up) || 0), down: Math.max(0, Number(stored[k]?.down) || 0) });
    }
    return days;
  }

  saveDailyTraffic(daily: { date: string; up: number; down: number }[]): void {
    try {
      const days: Record<string, { up: number; down: number }> = {};
      for (const d of daily.slice(-30)) days[d.date] = { up: Math.max(0, Math.round(d.up)), down: Math.max(0, Math.round(d.down)) };
      const tmp = `${this.dailyTrafficPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, days }));
      fs.renameSync(tmp, this.dailyTrafficPath);
    } catch {
      /* best effort */
    }
  }
}
