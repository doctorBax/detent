import type { EngineEvent, PingState, ServerProfile, SwitchReason, TunnelSnapshot } from '../../shared/types';
import {
  PROBE_URLS,
  PRIMARY_PROBE_URL,
  TUNING,
  orderFailoverCandidates,
  systemClock,
  type Cancel,
  type Clock,
  type CorePort,
  type EngineHost,
  type InternalState,
  type NetworkPort,
} from './ports';

/**
 * TunnelEngine — the single authority over connection state.
 *
 * Design notes (why it is built this way):
 *  - Every transition goes through explicit, guarded methods. Async work carries
 *    a generation token (`op`) and is discarded if a newer op superseded it, so
 *    a slow probe from an old state can never resurrect a stale server.
 *  - "Underlying internet is gone" (elevator, train) is a first-class state:
 *    `waiting-network`. While there, probes are suspended, failure counters are
 *    cleared and failover is frozen — the engine never jumps servers because the
 *    lift cut the signal. When the network returns, the *current* server is
 *    verified first; only a genuinely dead server triggers failover.
 *  - Failover is rate-limited by three independent brakes: fail threshold,
 *    minimum dwell between switches, and a switch budget per 10 minutes after
 *    which failover pauses for 5 minutes. No flapping.
 *  - Switching servers never restarts sing-box: every server is an outbound in
 *    one selector, so a switch is an atomic Clash API call followed by
 *    verification probes. The snapshot announces the target immediately, so the
 *    UI can never display "connected to old server" after a failover.
 */
export class TunnelEngine {
  private host: EngineHost;
  private core: CorePort;
  private network: NetworkPort;
  private clock: Clock;

  private st: InternalState;
  private ping: PingState = { serverId: null, ms: null, lossPct: null, measuring: false, at: null };
  private coreVersion: string | null = null;

  private op = 0;
  private seq = 0;
  private healthTimer: Cancel | null = null;
  private pauseTimer: Cancel | null = null;
  private reconnectTimer: Cancel | null = null;
  private searchTimer: Cancel | null = null;
  private idleTimer: Cancel | null = null;
  private netUnsub: Cancel | null = null;

  private failoverRunning = false;
  private searchRounds = 0;
  /** True when the Clash selector may no longer point at st.serverId (cancelled/failed/superseded switch). */
  private selectorDirty = false;
  private healthInFlight = false;
  private stopping = false;
  private pingMeasuring = false;
  private pingRun = 0;

  constructor(host: EngineHost, core: CorePort, network: NetworkPort, clock: Clock = systemClock) {
    this.host = host;
    this.core = core;
    this.network = network;
    this.clock = clock;

    const settings = host.getSettings();
    const servers = host.getServers();
    const initial = this.pickInitialServer(servers, settings.lastServerId);
    const initialId = initial?.id ?? null;

    this.st = {
      phase: 'disconnected',
      desired: false,
      serverId: initialId,
      targetServerId: null,
      fromServerId: null,
      switchReason: null,
      sessionSince: null,
      sessionBaseMs: 0,
      phaseSince: clock.now(),
      networkOnline: network.isOnline(),
      consecutiveFails: 0,
      recentProbes: [],
      lastSwitchAt: 0,
      autoSwitchTimes: [],
      failoverPausedUntil: null,
      lastError: null,
      attempt: 0,
      autoSwitchCount: 0,
      lastAutoSwitchAt: null,
      lastAutoSwitchFrom: null,
      lastAutoSwitchToId: null,
      events: [],
    };
    this.ping = { serverId: initialId, ms: initial?.lastDelayMs ?? null, lossPct: null, measuring: false, at: initial?.lastProbeAt ?? null };

    core.onExit((info) => this.handleCoreExit(info));
    this.netUnsub = network.onChange((online) => this.handleNetwork(online));
  }

  // ------------------------------------------------------------------ public API

  getSnapshot(): TunnelSnapshot {
    return this.buildSnapshot();
  }

  getPing(): PingState {
    return { ...this.ping };
  }

  isActive(): boolean {
    return this.st.desired;
  }

  dispose(): void {
    this.stopping = true;
    this.op++;
    this.clearAllTimers();
    this.netUnsub?.();
    this.netUnsub = null;
    void this.core.stop().catch(() => undefined);
  }

  async toggle(): Promise<void> {
    if (this.st.desired) await this.disconnect();
    else await this.connect();
  }

  async connect(explicitServerId?: string): Promise<void> {
    const servers = this.visibleServers();
    const wanted = explicitServerId
      ? servers.find((s) => s.id === explicitServerId) ?? this.host.getServers().find((s) => s.id === explicitServerId)
      : null;

    if (this.st.desired) {
      // Already connected or connecting. A different explicit server means "switch".
      if (wanted && wanted.id !== this.st.serverId) await this.selectServer(wanted.id);
      else if (wanted && wanted.id === this.st.serverId && this.st.phase === 'connected') {
        this.host.setLastServer(wanted.id);
      }
      return;
    }

    const target = wanted ?? this.pickInitialServer(servers, this.host.getSettings().lastServerId);
    if (!target) {
      this.st.lastError = 'no_servers';
      this.failWith('no_servers', 'Нет доступных серверов');
      return;
    }

    this.cancelAllOperations();
    const myOp = ++this.op;
    const now = this.now();
    this.st.desired = true;
    this.st.serverId = target.id;
    this.st.targetServerId = target.id;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.lastError = null;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.attempt = 0;
    this.st.sessionSince = null;
    this.st.sessionBaseMs = 0;
    this.st.lastSwitchAt = 0;
    this.st.autoSwitchTimes = [];
    this.st.failoverPausedUntil = null;
    this.st.autoSwitchCount = 0;
    this.st.lastAutoSwitchAt = null;
    this.st.lastAutoSwitchFrom = null;
    this.st.lastAutoSwitchToId = null;
    this.searchRounds = 0;
    this.failoverRunning = false;
    this.selectorDirty = false;
    this.pingMeasuring = false;
    this.host.setLastServer(target.id);
    this.publishPing({ serverId: target.id, ms: null, lossPct: null, measuring: false, at: null });
    this.pushEvent('connect', `Подключение: ${target.name}`, undefined, { name: target.name });

    if (!this.ensureNetworkOnline()) {
      this.setPhase('waiting-network');
      this.st.phaseSince = now;
      this.emit();
      return;
    }

    this.setPhase('connecting', now);
    this.emit();
    await this.startCoreAndVerify(myOp);
  }

  async disconnect(): Promise<void> {
    if (!this.st.desired && this.st.phase === 'disconnected') return;
    this.cancelAllOperations();
    const myOp = ++this.op;
    this.foldSessionTimer();
    this.st.desired = false;
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.failoverPausedUntil = null;
    this.setPhase('disconnecting');
    this.emit();

    try {
      if (this.core.running() && this.core.mode() === 'tunnel') await this.core.stop();
    } catch (e) {
      this.log('warn', `stop failed: ${String(e)}`);
    }
    if (myOp !== this.op) return;

    this.st.sessionSince = null;
    this.st.sessionBaseMs = 0;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.lastError = null;
    this.st.attempt = 0;
    this.st.autoSwitchTimes = [];
    this.setPhase('disconnected');
    this.publishPing({ serverId: this.st.serverId, ms: null, lossPct: null, measuring: false, at: null });
    this.pushEvent('disconnect', 'Отключено');
    this.emit();
  }

  async selectServer(serverId: string): Promise<void> {
    const server = this.host.getServers().find((s) => s.id === serverId);
    if (!server) return;
    const now = this.now();

    if (!this.st.desired || this.st.phase === 'disconnected' || this.st.phase === 'failed') {
      this.st.serverId = serverId;
      this.st.targetServerId = null;
      this.st.fromServerId = null;
      this.st.switchReason = null;
      this.st.lastError = null;
      if (this.st.phase === 'failed') this.setPhase('disconnected');
      this.host.setLastServer(serverId);
      this.publishPing({ serverId, ms: server.lastDelayMs, lossPct: null, measuring: false, at: server.lastProbeAt });
      this.emit();
      return;
    }

    if (serverId === this.st.serverId && (this.st.phase === 'connected' || this.st.phase === 'degraded')) {
      this.host.setLastServer(serverId);
      return;
    }

    // A switch while the tunnel is up (or coming up). Restart the flow targeting the new server.
    this.cancelOperationTimers();
    const myOp = ++this.op;
    this.foldSessionTimer();
    this.failoverRunning = false;
    this.searchRounds = 0;
    const from = this.st.serverId;
    this.st.desired = true;
    this.st.targetServerId = serverId;
    this.st.fromServerId = from && from !== serverId ? from : null;
    this.st.switchReason = 'user';
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.lastError = null;
    this.st.failoverPausedUntil = null;
    this.host.setLastServer(serverId);
    this.pushEvent('user-switch', `Переключение на ${server.name}`, undefined, { name: server.name });

    if (!this.ensureNetworkOnline()) {
      this.st.serverId = serverId;
      this.st.targetServerId = null;
      this.st.fromServerId = null;
      this.st.switchReason = null;
      this.setPhase('waiting-network');
      this.emit();
      // The Clash API is local, so the selector can follow the user's choice even without internet;
      // otherwise traffic would keep using the old server after the network returns.
      if (this.core.running() && this.core.mode() === 'tunnel') await this.syncSelector(true);
      return;
    }

    if (!this.core.running() || this.core.mode() !== 'tunnel' || !this.coreReady() || !this.coreIncludes(serverId)) {
      // Nothing running, only a probe core, a core that is still starting, or a server that is not
      // part of the running config (added/updated after the core started): cold-start on the new
      // server with a fresh config.
      this.st.serverId = serverId;
      this.setPhase('connecting');
      this.emit();
      await this.startCoreAndVerify(myOp);
      return;
    }

    this.setPhase('switching');
    this.emit();
    await this.switchAndVerify(myOp, serverId, 'user', from);
  }

  /** Re-measure the ping of the selected server (tap on the Home ping readout). */
  async remeasurePing(): Promise<void> {
    const id = this.st.serverId;
    if (!id || this.pingMeasuring) return;
    const myOp = this.op;
    this.pingMeasuring = true;
    this.setPing({ ...this.ping, serverId: id, measuring: true });
    this.host.emitPing(this.getPing());

    const ok = await this.ensureCoreForPing(id);
    if (!ok) {
      this.pingMeasuring = false;
      if (this.st.serverId === id) {
        this.setPing({ ...this.ping, measuring: false });
        this.host.emitPing(this.getPing());
      }
      return;
    }

    let ms: number | null = null;
    try {
      ms = await this.pingCore(id, PRIMARY_PROBE_URL, TUNING.PING_TIMEOUT_MS);
    } catch {
      ms = null;
    }
    const now = this.now();
    this.pingMeasuring = false;
    this.host.updateServer(id, { lastDelayMs: ms, lastProbeAt: now });
    this.host.dataChanged();
    // A late result for a server the user already switched away from must not overwrite the readout.
    if (myOp === this.op && this.st.serverId === id) {
      this.publishPing({ serverId: id, ms, lossPct: this.st.phase === 'disconnected' ? null : this.ping.lossPct, measuring: false, at: now });
    }
    this.scheduleProbeCoreIdle();
  }

  /** Measure every visible server in parallel (bounded). Works disconnected via a probe-only core. */
  async pingAll(): Promise<void> {
    const targets = this.visibleServers().map((s) => s.id);
    await this.runPingSweep(targets);
  }

  async pingServer(serverId: string): Promise<void> {
    const server = this.host.getServers().find((s) => s.id === serverId);
    if (!server) return;
    const ok = await this.ensureCoreForPing(serverId);
    if (!ok) return;
    await this.testOneForSweep(serverId);
    this.scheduleProbeCoreIdle();
  }

  onSettingsChanged(): void {
    const s = this.host.getSettings();
    if (!s.failover && this.st.phase === 'switching' && this.st.switchReason === 'auto') {
      // User switched failover off while searching or while a candidate was being verified:
      // stop everything and fall back to the real state (degraded on the current server).
      this.cancelSearch(true);
      this.emit();
      return;
    }
    if (s.failover && this.st.failoverPausedUntil == null && this.st.phase === 'degraded') {
      // Allow the next health probe to evaluate failover immediately.
      this.scheduleHealth(this.op);
    }
    this.emit();
  }

  onDataChanged(): void {
    const servers = this.host.getServers();
    const current = this.st.serverId ? servers.find((s) => s.id === this.st.serverId && !s.hidden) : null;
    if (!current) {
      const fallback = this.pickInitialServer(this.visibleServers(), this.host.getSettings().lastServerId);
      if (fallback) {
        if (this.st.desired) {
          // Active tunnel (any phase) whose server vanished: move to the fallback unless already heading there.
          if (this.st.targetServerId !== fallback.id) void this.selectServer(fallback.id);
        } else if (this.st.phase === 'disconnected' || this.st.phase === 'failed') {
          this.st.serverId = fallback.id;
          this.st.targetServerId = null;
          this.publishPing({ serverId: fallback.id, ms: fallback.lastDelayMs, lossPct: null, measuring: false, at: fallback.lastProbeAt });
          this.host.setLastServer(fallback.id);
          this.emit();
        }
      } else if (this.st.phase === 'disconnected') {
        this.st.serverId = null;
        this.publishPing({ serverId: null, ms: null, lossPct: null, measuring: false, at: null });
        this.emit();
      }
    } else {
      // Adopt a changed preference (e.g. imported backup) while idle: lastServerId wins over the old pick.
      if (!this.st.desired && (this.st.phase === 'disconnected' || this.st.phase === 'failed')) {
        const pref = this.pickInitialServer(this.visibleServers(), this.host.getSettings().lastServerId);
        if (pref && pref.id !== this.st.serverId) {
          this.st.serverId = pref.id;
          this.st.targetServerId = null;
          this.publishPing({ serverId: pref.id, ms: pref.lastDelayMs, lossPct: null, measuring: false, at: pref.lastProbeAt });
          this.emit();
          return;
        }
      }
      this.emit();
    }
  }

  // ------------------------------------------------------------------ network

  handleNetwork(online: boolean): void {
    if (this.stopping) return;
    if (online === this.st.networkOnline) return;
    this.st.networkOnline = online;
    const now = this.now();

    if (!online) {
      const active = ['connected', 'degraded', 'connecting', 'switching', 'reconnecting'].includes(this.st.phase);
      if (!this.st.desired || !active) {
        // Nothing to freeze (disconnected, disconnecting, already waiting or failed).
        // Do not bump `op` here: an in-flight disconnect() must be allowed to finish.
        this.emit();
        return;
      }
      this.pushEvent('network-offline', 'Нет сети — авто-переключение приостановлено');
      this.log('info', 'network offline: freezing probes and failover');
      this.cancelOperationTimers();
      this.op++; // invalidate every in-flight probe/verification
      this.failoverRunning = false;
      this.searchRounds = 0;
      this.healthInFlight = false;
      if (this.st.phase === 'connected' || this.st.phase === 'degraded') {
        this.foldSessionTimer(now);
      }
      this.st.consecutiveFails = 0;
      this.st.recentProbes = [];
      this.st.targetServerId = null;
      this.st.fromServerId = null;
      this.st.switchReason = null;
      this.st.failoverPausedUntil = null;
      this.st.attempt = 0;
      this.setPhase('waiting-network', now);
      this.pingMeasuring = false;
      this.emitPingProgress(0, 0, false);
      this.publishPing({ serverId: this.st.serverId, ms: null, lossPct: null, measuring: false, at: null });
      this.emit();
      return;
    }

    // Network came back.
    if (this.st.desired) {
      this.pushEvent('network-online', 'Сеть вернулась — проверяем сервер');
      this.log('info', 'network online: verifying current server');
    }
    if (!this.st.desired || this.st.phase !== 'waiting-network') {
      this.emit();
      return;
    }

    this.cancelOperationTimers();
    const myOp = ++this.op;
    this.st.targetServerId = this.st.serverId;
    this.st.attempt = 0;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.lastError = null;

    if (this.core.running() && this.core.mode() === 'tunnel') {
      this.setPhase('reconnecting', now);
      this.emit();
      void this.resumeAfterNetwork(myOp);
    } else {
      this.setPhase('connecting', now);
      this.emit();
      void this.startCoreAndVerify(myOp);
    }
  }

  private async resumeAfterNetwork(myOp: number): Promise<void> {
    // The user may have picked another server while offline, or an interrupted switch may have moved
    // the selector: make the selector match the engine's server before verifying.
    if (this.selectorDirty) {
      await this.syncSelector();
      if (myOp !== this.op) return;
    }
    for (let i = 0; i < TUNING.VERIFY_ATTEMPTS; i++) {
      if (myOp !== this.op) return;
      if (!this.ensureNetworkOnline()) {
        this.handleNetwork(false);
        return;
      }
      const r = await this.probeActive();
      if (myOp !== this.op) return;
      if (r.ok) {
        this.onResumedConnected(myOp, r.ms);
        return;
      }
      if (i < TUNING.VERIFY_ATTEMPTS - 1) await this.wait(TUNING.VERIFY_GAP_MS);
    }
    if (myOp !== this.op) return;
    if (!this.ensureNetworkOnline()) {
      this.handleNetwork(false);
      return;
    }
    await this.escalateUnreachable(myOp, 'Сервер недоступен');
  }

  private onResumedConnected(myOp: number, ms: number): void {
    if (myOp !== this.op) return;
    if (!this.serverStillValid(this.st.serverId)) {
      // The server was removed/hidden while we were verifying: let onDataChanged retarget.
      this.onDataChanged();
      return;
    }
    const now = this.now();
    const id = this.st.serverId!;
    this.st.sessionSince = now; // continue from sessionBaseMs accumulated before the outage
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.lastError = null;
    this.st.attempt = 0;
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.setPhase('connected', now);
    this.host.updateServer(id, { lastUsedAt: now, lastDelayMs: ms, lastProbeAt: now });
    this.publishPing({ serverId: id, ms, lossPct: 0, measuring: false, at: now });
    this.pushEvent('connected', `Подключено: ${this.nameOf(id) ?? ''}`, undefined, { name: this.nameOf(id) ?? '' });
    this.emit();
    this.scheduleHealth(myOp);
  }

  // ------------------------------------------------------------------ connect / verify

  private async startCoreAndVerify(myOp: number): Promise<void> {
    this.clearIdleTimer();
    let res;
    try {
      res = await this.core.start({ mode: 'tunnel', defaultServerId: this.st.serverId });
    } catch (e) {
      res = { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
    if (myOp !== this.op) return;
    if (!res.ok) {
      this.failWith('core_start_failed', res.error || 'Ядро не запустилось');
      return;
    }
    this.coreVersion = res.version;
    this.selectorDirty = false; // core.start() puts the selector on defaultServerId explicitly
    this.emit();

    for (let i = 0; i < TUNING.VERIFY_ATTEMPTS; i++) {
      if (myOp !== this.op) return;
      if (!this.ensureNetworkOnline()) {
        this.handleNetwork(false);
        return;
      }
      const r = await this.probeActive();
      if (myOp !== this.op) return;
      if (r.ok) {
        this.onInitialConnected(myOp, r.ms);
        return;
      }
      if (i < TUNING.VERIFY_ATTEMPTS - 1) await this.wait(TUNING.VERIFY_GAP_MS);
    }
    if (myOp !== this.op) return;
    if (!this.ensureNetworkOnline()) {
      this.handleNetwork(false);
      return;
    }
    await this.escalateUnreachable(myOp, 'Сервер не отвечает');
  }

  private onInitialConnected(myOp: number, ms: number): void {
    if (myOp !== this.op) return;
    if (!this.serverStillValid(this.st.serverId)) {
      // The server was removed/hidden during startup: retarget instead of finalizing a ghost state.
      this.onDataChanged();
      return;
    }
    const now = this.now();
    const id = this.st.serverId!;
    // sessionBaseMs is reset by connect(); a cold restart inside an existing session (e.g. selecting
    // a server that was added after the core started) keeps the timer continuous.
    this.st.sessionSince = now;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.lastError = null;
    this.st.attempt = 0;
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.lastSwitchAt = 0;
    this.setPhase('connected', now);
    this.host.updateServer(id, { lastUsedAt: now, lastDelayMs: ms, lastProbeAt: now });
    this.host.setLastServer(id);
    this.publishPing({ serverId: id, ms, lossPct: 0, measuring: false, at: now });
    this.pushEvent('connected', `Подключено: ${this.nameOf(id) ?? ''}`, undefined, { name: this.nameOf(id) ?? '' });
    this.emit();
    this.scheduleHealth(myOp);
  }

  private failWith(code: string, message: string): void {
    const wasDesired = this.st.desired;
    this.cancelOperationTimers();
    this.op++;
    this.failoverRunning = false;
    this.healthInFlight = false;
    this.foldSessionTimer();
    this.st.desired = false;
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.lastError = code;
    this.st.sessionSince = null;
    this.st.sessionBaseMs = 0;
    this.st.attempt = 0;
    this.st.failoverPausedUntil = null;
    this.selectorDirty = false;
    this.setPhase('failed');
    this.pushEvent('failed', message, code, { reason: message });
    this.log('error', `failed: ${code} — ${message}`);
    void this.stopCoreIfNotProbing();
    this.emit();
    void wasDesired;
  }

  private async stopCoreIfNotProbing(): Promise<void> {
    try {
      if (this.core.running() && this.core.mode() === 'tunnel') await this.core.stop();
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------ switching

  /**
   * Switch the running tunnel to `toId`: atomic selector call, then verification
   * probes. On failure behaves differently for user vs automatic switches.
   */
  private async switchAndVerify(myOp: number, toId: string, reason: SwitchReason, fromId: string | null): Promise<boolean> {
    if (myOp !== this.op) return false;
    this.st.targetServerId = toId;
    this.st.fromServerId = fromId && fromId !== toId ? fromId : null;
    this.st.switchReason = reason;
    this.setPhase('switching');
    this.emit();

    try {
      await this.core.selectOutbound(toId);
    } catch (e) {
      if (myOp !== this.op) return false; // superseded while the request was in flight
      this.log('warn', `selectOutbound failed: ${String(e)}`);
      if (reason === 'user') {
        this.st.serverId = toId;
        this.failWith('switch_failed', 'Не удалось переключиться на сервер');
      }
      return false;
    }
    if (myOp !== this.op) {
      // The selector moved but this switch was superseded (cancel / another selection): put it back.
      this.selectorDirty = true;
      await this.syncSelector();
      return false;
    }
    // From here on the selector is on `toId` while st.serverId is still the old server: remember that
    // the selector must be restored if the verification below does not complete.
    this.selectorDirty = true;

    for (let i = 0; i < TUNING.VERIFY_ATTEMPTS; i++) {
      if (myOp !== this.op) return false;
      if (!this.ensureNetworkOnline()) {
        this.handleNetwork(false);
        return false;
      }
      let ms: number;
      try {
        ms = await this.pingCore(toId, PRIMARY_PROBE_URL, TUNING.VERIFY_TIMEOUT_MS);
      } catch {
        if (i < TUNING.VERIFY_ATTEMPTS - 1) await this.wait(TUNING.VERIFY_GAP_MS);
        continue;
      }
      if (myOp !== this.op) return false;
      return this.completeSwitch(toId, ms, reason, fromId);
    }
    if (myOp !== this.op) return false;
    if (reason === 'user') {
      this.st.serverId = toId;
      this.failWith('server_unreachable', 'Сервер не отвечает');
    }
    return false;
  }

  private completeSwitch(toId: string, ms: number, reason: SwitchReason, fromId: string | null): boolean {
    if (!this.serverStillValid(toId)) {
      // Target vanished (removed/hidden) between probing and finalizing: do not adopt it.
      this.st.targetServerId = null;
      this.onDataChanged();
      return false;
    }
    const now = this.now();
    const fromName = this.nameOf(fromId ?? this.st.serverId) ?? '—';
    const toName = this.nameOf(toId) ?? '';
    this.st.serverId = toId;
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.lastError = null;
    this.st.attempt = 0;
    this.searchRounds = 0;
    this.selectorDirty = false; // selector is on toId, which becomes the current server now
    if (this.st.sessionSince == null) this.st.sessionSince = now;
    if (reason === 'auto') {
      // The dwell brake guards against automatic flapping only; a server the user picked
      // manually is allowed to fail over as soon as it is declared dead.
      this.st.lastSwitchAt = now;
      this.st.autoSwitchTimes.push(now);
      this.st.autoSwitchCount++;
      this.st.lastAutoSwitchAt = now;
      this.st.lastAutoSwitchFrom = fromName;
      this.st.lastAutoSwitchToId = toId;
      this.pushEvent('failover-done', `Авто-переключение: ${fromName} → ${toName}`, `delay=${ms}ms`, { from: fromName, to: toName });
    } else {
      this.pushEvent('info', `Переключено на ${toName}`, 'switched', { name: toName });
    }
    this.host.updateServer(toId, { lastUsedAt: now, lastDelayMs: ms, lastProbeAt: now });
    this.host.setLastServer(toId);
    this.setPhase('connected', now);
    this.publishPing({ serverId: toId, ms, lossPct: 0, measuring: false, at: now });
    this.emit();
    this.scheduleHealth(this.op);
    return true;
  }

  /**
   * What to do when the current server is unreachable after verification:
   * failover (unless the anti-flap pause is active), or fail the tunnel.
   */
  private async escalateUnreachable(myOp: number, message: string): Promise<void> {
    if (myOp !== this.op) return;
    const failover = this.host.getSettings().failover;
    const hasCandidates = orderFailoverCandidates(this.host.getServers(), this.st.serverId).length > 0;
    if (failover && hasCandidates) {
      if (this.st.failoverPausedUntil != null) {
        // Pause still active: stay on the current server in 'degraded' and keep probing for recovery.
        this.st.consecutiveFails = Math.max(this.st.consecutiveFails, TUNING.FAIL_THRESHOLD);
        if (this.st.sessionSince == null) this.st.sessionSince = this.now();
        this.setPhase('degraded');
        this.scheduleHealth(myOp);
        this.emit();
        return;
      }
      await this.beginFailover();
      return;
    }
    this.failWith('server_unreachable', message);
  }

  // ------------------------------------------------------------------ failover

  private async beginFailover(): Promise<void> {
    if (this.failoverRunning) return;
    if (this.st.failoverPausedUntil != null) return; // anti-flap pause is active
    const inSearchPhase = this.st.phase === 'switching' && this.st.switchReason === 'auto' && this.st.targetServerId == null;
    if (!['connected', 'degraded', 'reconnecting', 'connecting'].includes(this.st.phase) && !inSearchPhase) return;
    if (!this.ensureNetworkOnline()) return;
    const servers = this.host.getServers();
    const fromId = this.st.serverId;
    const ordered = orderFailoverCandidates(servers, fromId);
    if (ordered.length === 0) {
      this.failWith('no_servers', 'Нет резервных серверов');
      return;
    }

    this.failoverRunning = true;
    this.clearHealthTimer();
    const myOp = ++this.op;
    const now = this.now();
    const fromName = this.nameOf(fromId) ?? '—';
    this.foldSessionTimer(now);
    this.st.desired = true;
    this.st.fromServerId = fromId;
    this.st.targetServerId = null;
    this.st.switchReason = 'auto';
    this.setPhase('switching', now);
    this.pushEvent('failover-start', `Авто-переключение: ${fromName} не отвечает — ищем сервер`, `fails=${this.st.consecutiveFails}`, { from: fromName });
    this.emit();

    const tried = new Set<string>();
    const pool = ordered.map((s) => s.id);

    while (true) {
      if (myOp !== this.op) {
        return;
      }
      if (!this.ensureNetworkOnline()) {
        this.failoverRunning = false;
        this.handleNetwork(false);
        return;
      }
      if (!this.host.getSettings().failover) {
        this.cancelSearch(true);
        return;
      }
      if (tried.size >= TUNING.MAX_CANDIDATES_PER_ROUND) break;

      const batch = pool.filter((id) => !tried.has(id)).slice(0, TUNING.CANDIDATE_BATCH);
      if (batch.length === 0) break;
      batch.forEach((id) => tried.add(id));

      const probed = await Promise.all(
        batch.map(async (id) => {
          try {
            const ms = await this.core.delayTest(id, PRIMARY_PROBE_URL, TUNING.CANDIDATE_TIMEOUT_MS);
            const t = this.now();
            this.host.updateServer(id, { lastDelayMs: ms, lastProbeAt: t });
            return { id, ok: true as const, ms };
          } catch {
            this.host.updateServer(id, { lastDelayMs: null, lastProbeAt: this.now() });
            return { id, ok: false as const, ms: 0 };
          }
        }),
      );
      if (myOp !== this.op) return;

      const healthy = probed.filter((p) => p.ok).sort((a, b) => a.ms - b.ms);
      for (const cand of healthy) {
        if (myOp !== this.op) return;
        // Announce the target *before* switching so the UI moves in lockstep with the engine.
        this.st.targetServerId = cand.id;
        this.emit();
        const switched = await this.switchAndVerify(myOp, cand.id, 'auto', fromId);
        if (switched) {
          this.failoverRunning = false;
          this.host.dataChanged();
          return;
        }
        if (myOp !== this.op) return;
        this.st.targetServerId = null;
        this.emit();
        // Verification failed after the selector had already moved to the candidate:
        // put traffic back on the original server before probing the next candidate.
        if (this.selectorDirty) await this.syncSelector();
        if (myOp !== this.op) return;
      }
    }

    if (myOp !== this.op) return;
    // No healthy candidate in this round.
    this.searchRounds++;
    this.st.targetServerId = null;
    this.emit();
    if (this.searchRounds >= TUNING.SEARCH_MAX_ROUNDS) {
      this.failoverRunning = false;
      this.pushEvent('failover-failed', 'Нет доступных серверов', 'final');
      this.failWith('no_healthy_servers', 'Нет доступных серверов');
      return;
    }
    this.pushEvent('failover-failed', 'Нет доступных серверов — повторяем поиск', 'retry');
    this.searchTimer = this.clock.setTimer(() => {
      this.searchTimer = null;
      if (myOp !== this.op) return;
      this.failoverRunning = false;
      if (this.st.phase !== 'switching' || this.st.switchReason !== 'auto') return;
      void (async () => {
        if (!this.ensureNetworkOnline()) {
          this.handleNetwork(false);
          return;
        }
        if (!this.host.getSettings().failover) {
          this.cancelSearch(true);
          return;
        }
        // The original server may have come back while no candidate answered. Keeping it is
        // always better than staying in a search loop or ending in "failed".
        if (await this.tryResumeCurrent(myOp)) return;
        if (myOp !== this.op) return;
        if (this.st.phase !== 'switching' || this.st.switchReason !== 'auto') return;
        if (!this.ensureNetworkOnline()) {
          this.handleNetwork(false);
          return;
        }
        if (!this.host.getSettings().failover) {
          this.cancelSearch(true);
          return;
        }
        void this.beginFailover();
      })();
    }, TUNING.SEARCH_RETRY_MS);
  }

  /**
   * While a failover search is running, check whether the server we were on has recovered.
   * If it answers, resume "connected" on it — the user never switched away, so nothing jumps.
   */
  private async tryResumeCurrent(myOp: number): Promise<boolean> {
    if (myOp !== this.op) return false;
    const id = this.st.serverId;
    if (!id) return false;
    const r = await this.probeActive();
    if (myOp !== this.op) return false;
    if (!r.ok) return false;
    if (!this.host.getSettings().failover) {
      this.cancelSearch(true);
      return false;
    }
    if (!this.serverStillValid(id)) {
      this.onDataChanged();
      return false;
    }
    if (this.st.phase !== 'switching' || this.st.switchReason !== 'auto') return false;
    // A candidate may have failed verification after moving the selector: make sure the
    // selector really points at the server we are about to report as connected.
    if (this.selectorDirty) await this.syncSelector();
    if (myOp !== this.op) return false;
    if (this.st.phase !== 'switching' || this.st.switchReason !== 'auto') return false;
    const now = this.now();
    this.failoverRunning = false;
    this.searchRounds = 0;
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [true];
    this.st.lastError = null;
    this.st.attempt = 0;
    if (this.st.sessionSince == null) this.st.sessionSince = now;
    this.setPhase('connected', now);
    this.host.updateServer(id, { lastUsedAt: now, lastDelayMs: r.ms, lastProbeAt: now });
    this.publishPing({ serverId: id, ms: r.ms, lossPct: 0, measuring: false, at: now });
    this.pushEvent('recovered', `Связь восстановлена: ${this.nameOf(id) ?? ''}`, undefined, { name: this.nameOf(id) ?? '' });
    this.emit();
    this.scheduleHealth(myOp);
    return true;
  }

  /** Cancel a failover search; optionally fall back to "degraded" with the old server. */
  private cancelSearch(toDegraded: boolean): void {
    if (this.searchTimer) {
      this.searchTimer();
      this.searchTimer = null;
    }
    this.failoverRunning = false;
    if (toDegraded && this.st.phase === 'switching' && this.st.switchReason === 'auto') {
      const myOp = ++this.op; // invalidate any in-flight verification
      this.searchRounds = 0;
      this.st.targetServerId = null;
      this.st.fromServerId = null;
      this.st.switchReason = null;
      if (this.st.sessionSince == null) this.st.sessionSince = this.now(); // resume counting from sessionBaseMs
      this.setPhase('degraded');
      this.st.consecutiveFails = Math.max(this.st.consecutiveFails, TUNING.FAIL_THRESHOLD);
      // The selector may already have moved to a candidate that is being abandoned: put it back.
      if (this.selectorDirty) void this.syncSelector();
      this.scheduleHealth(myOp);
      this.emit();
    }
  }

  // ------------------------------------------------------------------ health loop

  private scheduleHealth(myOp: number): void {
    this.clearHealthTimer();
    if (myOp !== this.op) return;
    this.healthTimer = this.clock.setTimer(() => {
      this.healthTimer = null;
      void this.runHealthProbe(myOp);
    }, TUNING.HEALTH_INTERVAL_MS);
  }

  private async runHealthProbe(myOp: number): Promise<void> {
    if (myOp !== this.op) return;
    if (this.st.phase !== 'connected' && this.st.phase !== 'degraded') return;
    if (!this.st.networkOnline) return;
    if (this.healthInFlight) {
      this.scheduleHealth(myOp);
      return;
    }
    this.healthInFlight = true;
    const r = await this.probeActive();
    this.healthInFlight = false;
    if (myOp !== this.op) return;
    if (this.st.phase !== 'connected' && this.st.phase !== 'degraded') return;
    if (!this.st.networkOnline || !this.ensureNetworkOnline()) {
      this.handleNetwork(false);
      return;
    }

    const now = this.now();
    const id = this.st.serverId!;
    this.st.recentProbes.push(r.ok);
    if (this.st.recentProbes.length > TUNING.LOSS_WINDOW) this.st.recentProbes.shift();
    const lossPct = this.computeLoss();

    if (r.ok) {
      this.st.consecutiveFails = 0;
      this.host.updateServer(id, { lastDelayMs: r.ms, lastProbeAt: now });
      this.setPing({ serverId: id, ms: r.ms, lossPct, measuring: false, at: now });
      this.host.emitPing(this.getPing());
      if (this.st.phase === 'degraded') {
        // The timer was folded while degraded (or during a cancelled failover); resume it from sessionBaseMs.
        if (this.st.sessionSince == null) this.st.sessionSince = now;
        this.setPhase('connected', now);
        this.pushEvent('recovered', 'Связь восстановлена');
        this.emit();
      }
    } else {
      this.st.consecutiveFails++;
      this.setPing({ serverId: id, ms: null, lossPct, measuring: false, at: now });
      this.host.emitPing(this.getPing());
      this.log('warn', `health probe failed (${this.st.consecutiveFails}/${TUNING.FAIL_THRESHOLD}) for ${this.nameOf(id) ?? id}`);

      if (this.st.consecutiveFails >= TUNING.FAIL_THRESHOLD) {
        const settings = this.host.getSettings();
        if (settings.failover) {
          // Anti-flap brakes.
          const inWindow = this.st.autoSwitchTimes.filter((t) => now - t < TUNING.SWITCH_BUDGET_WINDOW_MS);
          this.st.autoSwitchTimes = inWindow;
          if (this.st.failoverPausedUntil == null && inWindow.length >= TUNING.MAX_SWITCHES_PER_WINDOW) {
            this.st.failoverPausedUntil = now + TUNING.FAILOVER_PAUSE_MS;
            if (this.st.phase !== 'degraded') this.setPhase('degraded', now);
            this.pushEvent('failover-paused', 'Авто-переключение приостановлено на 5 минут (слишком частые сбои)');
            this.emit();
            this.schedulePauseExpiry();
          } else if (this.st.failoverPausedUntil != null) {
            if (this.st.phase !== 'degraded') this.setPhase('degraded', now);
            this.emit();
          } else if (this.st.lastSwitchAt > 0 && now - this.st.lastSwitchAt < TUNING.MIN_SWITCH_INTERVAL_MS) {
            // Dwell brake: too soon after the previous switch. Keep counting; the next probe will re-evaluate.
            if (this.st.phase !== 'degraded') this.setPhase('degraded', now);
            this.log('info', 'failover dwell active, deferring switch');
            this.emit();
          } else if (orderFailoverCandidates(this.host.getServers(), this.st.serverId).length === 0) {
            // No backup servers configured: stay connected-but-degraded and keep probing for recovery.
            if (this.st.phase !== 'degraded') this.setPhase('degraded', now);
            this.emit();
          } else {
            await this.beginFailover();
            return;
          }
        } else if (this.st.phase !== 'degraded') {
          this.setPhase('degraded', now);
          this.emit();
        }
      }
      if (this.st.phase !== 'degraded') {
        // no phase change; snapshot unchanged
      }
    }
    this.scheduleHealth(myOp);
  }

  private schedulePauseExpiry(): void {
    if (this.pauseTimer) this.pauseTimer();
    const until = this.st.failoverPausedUntil;
    if (until == null) return;
    const delay = Math.max(0, until - this.now());
    this.pauseTimer = this.clock.setTimer(() => {
      this.pauseTimer = null;
      if (this.stopping) return;
      this.st.failoverPausedUntil = null;
      this.st.autoSwitchTimes = [];
      this.pushEvent('info', 'Авто-переключение снова активно', 'failover-resumed');
      this.emit();
    }, delay);
  }

  private computeLoss(): number | null {
    const arr = this.st.recentProbes;
    if (arr.length === 0) return null;
    const fails = arr.filter((x) => !x).length;
    return Math.round((fails / arr.length) * 100);
  }

  /** Probe the active server through the tunnel: primary URL, then the fallback URL. */
  private async probeActive(): Promise<{ ok: true; ms: number } | { ok: false; ms: 0 }> {
    const id = this.st.serverId;
    if (!id) return { ok: false, ms: 0 };
    for (const url of PROBE_URLS) {
      try {
        const ms = await this.pingCore(id, url, TUNING.HEALTH_PROBE_TIMEOUT_MS);
        return { ok: true, ms };
      } catch {
        /* try next URL */
      }
    }
    return { ok: false, ms: 0 };
  }

  // ------------------------------------------------------------------ core crash / reconnect

  handleCoreExit(info: { code: number | null; signal: string | null; lastLines: string[] }): void {
    if (this.stopping) return;
    if (this.core.mode() !== null) return; // a deliberate stop or restart in progress
    if (this.st.phase === 'disconnected' || this.st.phase === 'disconnecting' || this.st.phase === 'failed') {
      this.emit();
      return;
    }
    if (this.st.phase === 'waiting-network') {
      // Network is out; we'll start fresh when it returns.
      this.log('warn', `core exited while offline (code ${info.code})`);
      this.emit();
      return;
    }
    if (!this.st.desired) {
      this.emit();
      return;
    }

    this.cancelOperationTimers();
    // cancelOperationTimers() also drops the failover-pause timer; without re-arming it the pause
    // flag would stay set forever and failover would never resume.
    if (this.st.failoverPausedUntil != null) this.schedulePauseExpiry();
    this.op++;
    this.failoverRunning = false;
    this.healthInFlight = false;
    this.foldSessionTimer();
    this.st.attempt++;
    this.st.consecutiveFails = 0;
    this.st.recentProbes = [];
    this.st.targetServerId = null;
    this.st.fromServerId = null;
    this.st.switchReason = null;
    this.st.lastError = 'core_exited';
    this.pushEvent('core-restart', `Ядро завершилось неожиданно — перезапуск (${this.st.attempt})`, info.lastLines.slice(-1)[0], { n: this.st.attempt });
    this.log('error', `core exited code=${info.code} signal=${info.signal}`);

    if (this.st.attempt > TUNING.RECONNECT_BACKOFF_MS.length) {
      this.failWith('core_crashed', 'Ядро не удалось перезапустить');
      return;
    }
    const myOp = this.op;
    this.setPhase('reconnecting');
    this.emit();
    const delay = TUNING.RECONNECT_BACKOFF_MS[this.st.attempt - 1];
    this.reconnectTimer = this.clock.setTimer(() => {
      this.reconnectTimer = null;
      void this.doReconnect(myOp);
    }, delay);
  }

  private async doReconnect(myOp: number): Promise<void> {
    if (myOp !== this.op) return;
    if (!this.ensureNetworkOnline()) {
      this.handleNetwork(false);
      return;
    }
    this.clearIdleTimer();
    let res;
    try {
      res = await this.core.start({ mode: 'tunnel', defaultServerId: this.st.serverId });
    } catch (e) {
      res = { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
    if (myOp !== this.op) return;
    if (!res.ok) {
      this.st.attempt++;
      if (this.st.attempt > TUNING.RECONNECT_BACKOFF_MS.length) {
        this.failWith('core_crashed', 'Ядро не удалось перезапустить');
        return;
      }
      const delay = TUNING.RECONNECT_BACKOFF_MS[this.st.attempt - 1];
      this.reconnectTimer = this.clock.setTimer(() => {
        this.reconnectTimer = null;
        void this.doReconnect(myOp);
      }, delay);
      this.emit();
      return;
    }
    this.coreVersion = res.version;
    this.selectorDirty = false; // core.start() puts the selector on defaultServerId explicitly
    this.emit();

    for (let i = 0; i < TUNING.VERIFY_ATTEMPTS; i++) {
      if (myOp !== this.op) return;
      if (!this.ensureNetworkOnline()) {
        this.handleNetwork(false);
        return;
      }
      const r = await this.probeActive();
      if (myOp !== this.op) return;
      if (r.ok) {
        this.pushEvent('restored', 'Подключение восстановлено');
        this.onResumedConnected(myOp, r.ms);
        return;
      }
      if (i < TUNING.VERIFY_ATTEMPTS - 1) await this.wait(TUNING.VERIFY_GAP_MS);
    }
    if (myOp !== this.op) return;
    await this.escalateUnreachable(myOp, 'Сервер не отвечает');
  }

  // ------------------------------------------------------------------ ping sweep (list)

  private async ensureCoreForPing(serverIdForLog: string): Promise<boolean> {
    if (this.core.running()) {
      this.clearIdleTimer(); // keep a running probe core alive for the duration of this measurement
      return true;
    }
    if (this.st.desired && (this.st.phase === 'connecting' || this.st.phase === 'switching' || this.st.phase === 'reconnecting')) {
      // Tunnel is being established; ephemeral ping isn't possible right now.
      return false;
    }
    this.clearIdleTimer();
    this.pingRun++;
    let res;
    try {
      res = await this.core.start({ mode: 'probe', defaultServerId: null });
    } catch (e) {
      res = { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
    if (!res.ok) {
      this.log('warn', `probe core start failed for ${serverIdForLog}: ${res.error}`);
      return false;
    }
    this.coreVersion = res.version;
    this.emit();
    return true;
  }

  /** Keep-alive ping through the server when the core supports it, else the cold Clash URL-test. */
  private pingCore(serverId: string, url: string, timeoutMs: number): Promise<number> {
    return this.core.pingDelay ? this.core.pingDelay(serverId, url, timeoutMs) : this.core.delayTest(serverId, url, timeoutMs);
  }

  private async testOneForSweep(serverId: string): Promise<boolean> {
    try {
      const ms = await this.pingCore(serverId, PRIMARY_PROBE_URL, TUNING.PING_TIMEOUT_MS);
      const now = this.now();
      this.host.updateServer(serverId, { lastDelayMs: ms, lastProbeAt: now });
      if (this.st.serverId === serverId && !this.pingMeasuring) {
        this.setPing({ serverId, ms, lossPct: this.ping.lossPct, measuring: false, at: now });
        this.host.emitPing(this.getPing());
      }
      this.host.dataChanged();
      return true;
    } catch {
      const now = this.now();
      this.host.updateServer(serverId, { lastDelayMs: null, lastProbeAt: now });
      if (this.st.serverId === serverId && !this.pingMeasuring) {
        this.setPing({ serverId, ms: null, lossPct: this.ping.lossPct, measuring: false, at: now });
        this.host.emitPing(this.getPing());
      }
      this.host.dataChanged();
      return false;
    }
  }

  private async runPingSweep(ids: string[]): Promise<void> {
    if (this.pingMeasuring) return;
    if (ids.length === 0) return;
    const ok = await this.ensureCoreForPing('sweep');
    if (!ok) return;
    const myRun = ++this.pingRun;
    this.pingMeasuring = true;
    this.emitPingProgress(0, ids.length, true);
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        if (myRun !== this.pingRun) return;
        const id = ids[next++];
        await this.testOneForSweep(id);
        if (myRun !== this.pingRun) return;
        done++;
        this.emitPingProgress(done, ids.length, done < ids.length);
      }
    };
    const workers = Array.from({ length: Math.min(TUNING.PING_CONCURRENCY, ids.length) }, () => worker());
    await Promise.all(workers);
    if (myRun === this.pingRun) {
      this.pingMeasuring = false;
      this.emitPingProgress(done, ids.length, false);
      // The Home readout follows the selected server: publish its fresh sweep result.
      const active = this.st.serverId ? this.host.getServers().find((s) => s.id === this.st.serverId) : null;
      if (active && active.lastProbeAt != null && (this.st.phase === 'disconnected' || this.st.phase === 'connected' || this.st.phase === 'degraded' || this.st.phase === 'failed')) {
        this.setPing({ serverId: active.id, ms: active.lastDelayMs, lossPct: this.st.phase === 'disconnected' ? null : this.ping.lossPct, measuring: false, at: active.lastProbeAt });
        this.host.emitPing(this.getPing());
      }
    }
    this.scheduleProbeCoreIdle();
  }

  private scheduleProbeCoreIdle(): void {
    this.clearIdleTimer();
    this.idleTimer = this.clock.setTimer(() => {
      this.idleTimer = null;
      if (this.core.running() && this.core.mode() === 'probe' && !this.st.desired) {
        void this.core.stop().catch(() => undefined);
        this.emit();
      }
    }, TUNING.PROBE_CORE_IDLE_MS);
  }

  // ------------------------------------------------------------------ helpers

  private now(): number {
    return this.clock.now();
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.clock.setTimer(resolve, ms);
    });
  }

  /** Underlying network as seen right now (asks the port, not the cached flag). */
  private ensureNetworkOnline(): boolean {
    const online = this.network.isOnline();
    if (online !== this.st.networkOnline) {
      this.st.networkOnline = online;
    }
    return online;
  }

  private visibleServers(): ServerProfile[] {
    return this.host.getServers().filter((s) => !s.hidden);
  }

  private pickInitialServer(servers: ServerProfile[], preferred: string | null): ServerProfile | null {
    const visible = servers.filter((s) => !s.hidden);
    if (preferred) {
      const pref = visible.find((s) => s.id === preferred);
      if (pref) return pref;
    }
    const pinned = visible.find((s) => s.pinned);
    if (pinned) return pinned;
    return visible[0] ?? null;
  }

  private nameOf(id: string | null): string | null {
    if (!id) return null;
    return this.host.getServers().find((s) => s.id === id)?.name ?? null;
  }

  private subNameOf(id: string | null): string | null {
    if (!id) return null;
    const s = this.host.getServers().find((x) => x.id === id);
    if (!s?.subscriptionId) return null;
    return this.host.getSubscriptions().find((x) => x.id === s.subscriptionId)?.name ?? null;
  }

  private foldSessionTimer(now: number = this.now()): void {
    if (this.st.sessionSince != null) {
      this.st.sessionBaseMs += Math.max(0, now - this.st.sessionSince);
      this.st.sessionSince = null;
    }
  }

  private setPhase(phase: InternalState['phase'], at?: number): void {
    if (this.st.phase !== phase) {
      this.st.phase = phase;
      this.st.phaseSince = at ?? this.now();
    }
  }

  private setPing(p: PingState): void {
    this.ping = p;
  }

  private emitPingProgress(done: number, total: number, running: boolean): void {
    const hostAny = this.host as unknown as { emitPingProgress?: (done: number, total: number, running: boolean) => void };
    hostAny.emitPingProgress?.(done, total, running);
  }

  /** Whether the running core's config contains this server (a selector switch is only possible then). */
  private coreIncludes(serverId: string): boolean {
    return this.core.hasServer ? this.core.hasServer(serverId) : true;
  }

  /** Whether the running core is fully started (Clash API usable). Fakes without isReady() count as ready. */
  private coreReady(): boolean {
    return this.core.isReady ? this.core.isReady() : true;
  }

  private serverStillValid(id: string | null): boolean {
    return !!id && this.host.getServers().some((s) => s.id === id && !s.hidden);
  }

  /**
   * Put the Clash selector on the engine's current server (local, idempotent).
   * `force` is used when the user picks a server explicitly, even without a prior failed switch.
   */
  private async syncSelector(force = false): Promise<void> {
    const id = this.st.serverId;
    if (!id) return;
    if (!this.core.running() || this.core.mode() !== 'tunnel') {
      this.selectorDirty = false; // no tunnel core: the next start sets the selector explicitly
      return;
    }
    if (!this.coreIncludes(id)) {
      this.selectorDirty = false;
      return;
    }
    if (!force && !this.selectorDirty) return;
    try {
      await this.core.selectOutbound(id);
      this.selectorDirty = false;
    } catch (e) {
      this.log('warn', `selector sync failed: ${String(e)}`);
    }
  }

  /** Update the ping state AND push it to the renderer (the snapshot does not carry ping). */
  private publishPing(p: PingState): void {
    this.ping = p;
    this.host.emitPing(this.getPing());
  }

  private pushEvent(kind: EngineEvent['kind'], text: string, detail?: string, extra?: Partial<EngineEvent>): void {
    const ev: EngineEvent = { ts: this.now(), kind, text, detail, ...extra };
    this.st.events = [...this.st.events.slice(-59), ev];
    this.host.emitEvent(ev);
    this.host.log(kind === 'failed' || kind === 'failover-failed' || kind === 'probe-fail' ? 'error' : 'info', text);
  }

  private log(level: string, text: string): void {
    this.host.log(level, text);
  }

  private cancelOperationTimers(): void {
    this.clearHealthTimer();
    if (this.searchTimer) {
      this.searchTimer();
      this.searchTimer = null;
    }
    if (this.reconnectTimer) {
      this.reconnectTimer();
      this.reconnectTimer = null;
    }
    if (this.pauseTimer) {
      this.pauseTimer();
      this.pauseTimer = null;
    }
  }

  private cancelAllOperations(): void {
    this.cancelOperationTimers();
    this.clearIdleTimer();
    this.healthInFlight = false;
    this.failoverRunning = false;
    this.searchRounds = 0;
    this.pingRun++;
    if (this.pingMeasuring) {
      // A sweep that gets interrupted by connect/select/disconnect must not leave "running" stuck.
      this.pingMeasuring = false;
      this.emitPingProgress(0, 0, false);
    }
  }

  private clearHealthTimer(): void {
    if (this.healthTimer) {
      this.healthTimer();
      this.healthTimer = null;
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      this.idleTimer();
      this.idleTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.cancelOperationTimers();
    this.clearIdleTimer();
  }

  private emit(): void {
    this.seq++;
    this.host.emitSnapshot(this.buildSnapshot());
  }

  private buildSnapshot(): TunnelSnapshot {
    const servers = this.host.getServers();
    const nameOfId = (id: string | null) => (id ? servers.find((s) => s.id === id)?.name ?? null : null);
    return {
      seq: this.seq,
      phase: this.st.phase,
      serverId: this.st.serverId,
      serverName: nameOfId(this.st.serverId),
      subscriptionName: this.subNameOf(this.st.serverId),
      phaseSince: this.st.phaseSince,
      sessionSince: this.st.sessionSince,
      sessionBaseMs: this.st.sessionBaseMs,
      targetServerId: this.st.targetServerId,
      targetServerName: nameOfId(this.st.targetServerId),
      fromServerId: this.st.fromServerId,
      fromServerName: nameOfId(this.st.fromServerId),
      switchReason: this.st.switchReason,
      failoverEnabled: this.host.getSettings().failover,
      networkOnline: this.st.networkOnline,
      autoSwitchCount: this.st.autoSwitchCount,
      lastAutoSwitchAt: this.st.lastAutoSwitchAt,
      lastAutoSwitchFrom: this.st.lastAutoSwitchFrom,
      lastAutoSwitchToId: this.st.lastAutoSwitchToId,
      failoverPausedUntil: this.st.failoverPausedUntil,
      lastError: this.st.lastError,
      attempt: this.st.attempt,
      coreVersion: this.coreVersion,
      connectionMode: this.host.getSettings().connectionMode,
      proxyPort: this.host.getProxyPort(),
      events: [...this.st.events],
    };
  }
}
