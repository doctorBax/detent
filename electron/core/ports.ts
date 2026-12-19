import type {
  AppSettings,
  ConnectionMode,
  EngineEvent,
  PingState,
  ServerProfile,
  Subscription,
  SwitchReason,
  TunnelPhase,
  TunnelSnapshot,
} from '../../shared/types';

export type Cancel = () => void;

export interface Clock {
  now(): number;
  setTimer(fn: () => void, ms: number): Cancel;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

/** Result of asking the core to start. */
export type CoreStartResult = { ok: true; version: string } | { ok: false; error: string };

/**
 * Port to the sing-box process. The engine never talks to sing-box directly:
 * everything goes through this narrow interface so the state machine is
 * deterministic and testable with fakes.
 */
export interface CorePort {
  /** Start (or restart with fresh config) sing-box. Tunnel mode sets the default selector to `defaultServerId`. */
  start(opts: { mode: 'tunnel' | 'probe'; defaultServerId: string | null }): Promise<CoreStartResult>;
  stop(): Promise<void>;
  running(): boolean;
  mode(): 'tunnel' | 'probe' | null;
  /** Switch the `proxy` selector to the outbound of the given server (Clash API PUT /proxies/proxy). */
  selectOutbound(serverId: string): Promise<void>;
  /** URL-test one specific outbound through Clash API. Resolves with latency in ms or rejects. */
  delayTest(serverId: string, url: string, timeoutMs: number): Promise<number>;
  /** Optional: Happ-style keep-alive ping through the server (falls back to delayTest when absent). */
  pingDelay?(serverId: string, url: string, timeoutMs: number): Promise<number>;
  /** Called by the core adapter when the process exits unexpectedly (not via stop()). */
  onExit(cb: (info: { code: number | null; signal: string | null; lastLines: string[] }) => void): void;
  /** Optional: whether the currently built config contains this server (absent in simple test fakes). */
  hasServer?(serverId: string): boolean;
  /** Optional: whether the running core finished starting and its Clash API is usable (absent in fakes = true). */
  isReady?(): boolean;
}

export interface NetworkPort {
  isOnline(): boolean;
  onChange(cb: (online: boolean) => void): Cancel;
}

/** Everything the engine needs from the outside world (storage, profile data, event fan-out). */
export interface EngineHost {
  now(): number;
  getSettings(): AppSettings;
  getServers(): ServerProfile[];
  getSubscriptions(): Subscription[];
  getProxyPort(): number | null;
  getCoreVersion(): string | null;
  updateServer(id: string, patch: Partial<ServerProfile>): void;
  setLastServer(id: string | null): void;
  emitSnapshot(s: TunnelSnapshot): void;
  emitPing(p: PingState): void;
  emitEvent(e: EngineEvent): void;
  log(level: string, text: string): void;
  /** Notify that persisted data changed (server records). */
  dataChanged(): void;
}

export interface InternalState {
  phase: TunnelPhase;
  /** User intent: the tunnel should be up (or is coming up). */
  desired: boolean;
  serverId: string | null;
  targetServerId: string | null;
  fromServerId: string | null;
  switchReason: SwitchReason | null;
  sessionSince: number | null;
  sessionBaseMs: number;
  phaseSince: number;
  networkOnline: boolean;
  consecutiveFails: number;
  recentProbes: boolean[];
  lastSwitchAt: number;
  autoSwitchTimes: number[];
  failoverPausedUntil: number | null;
  lastError: string | null;
  attempt: number;
  autoSwitchCount: number;
  lastAutoSwitchAt: number | null;
  lastAutoSwitchFrom: string | null;
  lastAutoSwitchToId: string | null;
  events: EngineEvent[];
}

export const PROBE_URLS = [
  'https://www.gstatic.com/generate_204',
  'https://cp.cloudflare.com/generate_204',
] as const;

export const PRIMARY_PROBE_URL = PROBE_URLS[0];

/** Hosts used by health probes — filtered out of the traffic inspector. */
export const PROBE_HOSTS = ['www.gstatic.com', 'cp.cloudflare.com', 'gstatic.com'];

export const TUNING = {
  /** Health probe cadence while connected (ms after previous probe completes). */
  HEALTH_INTERVAL_MS: 3500,
  HEALTH_PROBE_TIMEOUT_MS: 2500,
  /** Consecutive failed probe rounds before the server is declared dead. */
  FAIL_THRESHOLD: 3,
  /** Loss% window: last N probe results. */
  LOSS_WINDOW: 12,
  /** Probe attempts right after connecting / switching. */
  VERIFY_ATTEMPTS: 3,
  VERIFY_GAP_MS: 900,
  VERIFY_TIMEOUT_MS: 2800,
  /** Minimum time between two automatic switches. */
  MIN_SWITCH_INTERVAL_MS: 45_000,
  /** Anti-flap budget: at most MAX switches per WINDOW, then pause. */
  SWITCH_BUDGET_WINDOW_MS: 10 * 60_000,
  MAX_SWITCHES_PER_WINDOW: 3,
  FAILOVER_PAUSE_MS: 5 * 60_000,
  /** Candidate search. */
  CANDIDATE_BATCH: 4,
  MAX_CANDIDATES_PER_ROUND: 8,
  CANDIDATE_TIMEOUT_MS: 2800,
  SEARCH_RETRY_MS: 8000,
  SEARCH_MAX_ROUNDS: 6,
  /** Core crash reconnect backoff (ms). */
  RECONNECT_BACKOFF_MS: [1000, 2000, 4000, 8000, 8000],
  /** Idle probe core is stopped after this long without use. */
  PROBE_CORE_IDLE_MS: 90_000,
  /** Ping sweep. */
  PING_TIMEOUT_MS: 3000,
  PING_CONCURRENCY: 6,
} as const;

export interface SnapshotMeta {
  connectionMode: ConnectionMode;
}

/** Order failover candidates: known-good & fastest first, never-tested next, recently-failed last. */
export function orderFailoverCandidates(servers: ServerProfile[], excludeId: string | null): ServerProfile[] {
  const pool = servers.filter((s) => !s.hidden && s.id !== excludeId);
  const rank = (s: ServerProfile): [number, number, number] => {
    // tier 0: has a recent successful delay; tier 1: never probed; tier 2: probed and failed
    let tier = 1;
    if (s.lastDelayMs != null && s.lastDelayMs > 0) tier = 0;
    else if (s.lastProbeAt != null && s.lastDelayMs == null) tier = 2;
    const delay = s.lastDelayMs ?? Number.MAX_SAFE_INTEGER;
    return [tier, delay, s.order];
  };
  return [...pool].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra[0] !== rb[0]) return ra[0] - rb[0];
    if (ra[1] !== rb[1]) return ra[1] - rb[1];
    // same subscription first as a gentle preference
    const sa = a.subscriptionId ?? '';
    const sb = b.subscriptionId ?? '';
    if (sa !== sb) return sa < sb ? -1 : 1;
    return ra[2] - rb[2];
  });
}

export function formatBytesShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 Б';
  if (n < 1024) return `${Math.round(n)} Б`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} КБ`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} МБ`;
  return `${(n / 1024 ** 3).toFixed(2)} ГБ`;
}
