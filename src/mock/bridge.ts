// Browser-only mock of the Electron bridge, used for design iteration,
// screenshots and UI e2e in plain Chromium (vite dev server).
// In the real app `window.dizo` is injected by the preload script.
import type {
  AddSubscriptionInput,
  AppSettings,
  Bootstrap,
  ConnectionsState,
  DizoBridge,
  EditSubscriptionInput,
  LogLine,
  PingState,
  RulesView,
  ServerProfile,
  Subscription,
  TrafficState,
  TunnelSnapshot,
} from '@shared/types';
import { DEFAULT_SETTINGS, normalizeAccent } from '@shared/types';

function makeOutbound(type: ServerProfile['type'], host: string, port: number) {
  return { type, server: host, server_port: port } as Record<string, unknown>;
}

function demoData(lang: 'ru' | 'en' = 'ru'): { servers: ServerProfile[]; subscriptions: Subscription[] } {
  const en = lang === 'en';
  const now = Date.now();
  const sub1: Subscription = {
    id: 'sub-nord',
    name: en ? 'North Wind' : 'Северный ветер',
    url: 'https://panel.example.com/sub/abc',
    userAgentPreset: 'happ',
    customUserAgent: null,
    sendHwid: true,
    allowInsecureHttp: false,
    autoUpdate: true,
    updateIntervalMin: 24,
    lastUpdatedAt: now - 3 * 3600_000,
    lastError: null,
    expireAt: Math.floor((now + 26 * 86400_000) / 1000),
    totalBytes: 500 * 1024 ** 3,
    usedBytes: 148 * 1024 ** 3,
  };
  const sub2: Subscription = {
    id: 'sub-reserve',
    name: en ? 'Backup' : 'Резерв',
    url: 'https://backup.example.com/sub/xyz',
    userAgentPreset: 'dizo',
    customUserAgent: null,
    sendHwid: false,
    allowInsecureHttp: false,
    autoUpdate: false,
    updateIntervalMin: 24,
    lastUpdatedAt: now - 9 * 86400_000,
    lastError: null,
    expireAt: null,
    totalBytes: null,
    usedBytes: null,
  };
  type Raw = [id: string, sid: string, name: string, host: string, port: number, type: ServerProfile['type'], delay: number | null, extra?: Partial<ServerProfile>];
  const raw: Raw[] = [
    ['nl-1', 'sub-nord', en ? '🇳🇱 Netherlands, Amsterdam-1' : '🇳🇱 Нидерланды, Амстердам-1', 'nl1.example.com', 443, 'vless', 38],
    ['de-1', 'sub-nord', en ? '🇩🇪 Germany, Frankfurt-1' : '🇩🇪 Германия, Франкфурт-1', 'de1.example.com', 443, 'vless', 42, { pinned: true }],
    ['de-2', 'sub-nord', en ? '🇩🇪 Germany, Frankfurt-2' : '🇩🇪 Германия, Франкфурт-2', 'de2.example.com', 443, 'vless', 47],
    ['de-3', 'sub-nord', en ? '🇩🇪 Germany, Berlin (backup)' : '🇩🇪 Германия, Берлин (резерв)', 'de3.example.com', 8443, 'vless', null],
    ['fi-1', 'sub-nord', en ? '🇫🇮 Finland, Helsinki-1' : '🇫🇮 Финляндия, Хельсинки-1', 'fi1.example.com', 443, 'vless', 61],
    ['tr-1', 'sub-nord', en ? '🇹🇷 Türkiye, Istanbul-1' : '🇹🇷 Турция, Стамбул-1', 'tr1.example.com', 443, 'vless', 96],
    ['us-1', 'sub-nord', en ? '🇺🇸 USA, New York-1' : '🇺🇸 США, Нью-Йорк-1', 'us1.example.com', 443, 'vless', 184],
    ['jp-1', 'sub-nord', en ? '🇯🇵 Japan, Tokyo-1' : '🇯🇵 Япония, Токио-1', 'jp1.example.com', 443, 'vless', 141, { hidden: true }],
    ['kz-1', 'sub-reserve', en ? '🇰🇿 Kazakhstan, Almaty-1' : '🇰🇿 Казахстан, Алматы-1', 'kz1.example.com', 443, 'vless', 74],
    ['pl-1', 'sub-reserve', en ? '🇵🇱 Poland, Warsaw-1' : '🇵🇱 Польша, Варшава-1', 'pl1.example.com', 443, 'trojan', 52],
    ['se-1', 'sub-reserve', en ? '🇸🇪 Sweden, Stockholm-1' : '🇸🇪 Швеция, Стокгольм-1', 'se1.example.com', 443, 'vless', null],
  ];
  const servers: ServerProfile[] = raw.map(([id, sid, name, host, port, type, delay, extra], i) => ({
    id,
    subscriptionId: sid,
    name,
    type,
    server: host,
    port,
    outbound: makeOutbound(type, host, port),
    pinned: false,
    hidden: false,
    order: i,
    lastUsedAt: id === 'de-1' ? now - 3600_000 : null,
    lastDelayMs: delay,
    lastProbeAt: delay != null ? now - 20_000 : null,
    countryCode: null,
    ...extra,
  }));
  return { servers, subscriptions: [sub1, sub2] };
}

const RULES: RulesView = {
  mode: 'smart',
  modeLabel: 'Умный',
  rules: [
    { id: 'private', title: 'Локальные сети', detail: '192.168.0.0/16 · 10.0.0.0/8 · 172.16.0.0/12 · 127.0.0.0/8', target: 'direct', kind: 'rule' },
    { id: 'local-domains', title: 'Локальные имена', detail: 'lan · local · localhost · home.arpa', target: 'direct', kind: 'rule' },
    { id: 'ads', title: 'Реклама и трекеры', detail: 'rule-set: geosite-ads', target: 'block', kind: 'rule' },
    { id: 'ru-domains', title: 'Российские домены', detail: 'rule-set: geosite-ru', target: 'direct', kind: 'rule' },
    { id: 'ru-ip', title: 'Российские IP', detail: 'rule-set: geoip-ru', target: 'direct', kind: 'rule' },
    { id: 'final', title: 'Всё остальное', detail: 'трафик, не совпавший с правилами выше', target: 'proxy', kind: 'final' },
  ],
  dns: ['dns-local → системный резолвер: локальные имена и прямые домены', 'dns-remote → https://1.1.1.1/dns-query через туннель: остальные домены'],
  ruleSets: [
    { tag: 'geosite-ads', url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ads-all.srs' },
    { tag: 'geosite-ru', url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ru.srs' },
    { tag: 'geoip-ru', url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geoip@rule-set/geoip-ru.srs' },
  ],
};

function phaseToSnapshot(inputPhase: TunnelSnapshot['phase'] | 'auto-switched', servers: ServerProfile[], settings: AppSettings): TunnelSnapshot {
  let phase: TunnelSnapshot['phase'] = inputPhase === 'auto-switched' ? 'connected' : inputPhase;
  const now = Date.now();
  const active = servers.find((s) => s.id === (settings.lastServerId ?? 'de-1')) ?? servers[0];
  const base: TunnelSnapshot = {
    seq: 1,
    phase,
    serverId: active.id,
    serverName: active.name,
    subscriptionName: settings.language === 'en' ? 'North Wind' : 'Северный ветер',
    phaseSince: now - 15_000,
    sessionSince: phase === 'connected' || phase === 'degraded' ? now - 874_000 : null,
    sessionBaseMs: 0,
    targetServerId: null,
    targetServerName: null,
    fromServerId: null,
    fromServerName: null,
    switchReason: null,
    failoverEnabled: settings.failover,
    networkOnline: phase !== 'waiting-network',
    autoSwitchCount: 0,
    lastAutoSwitchAt: null,
    lastAutoSwitchFrom: null,
    lastAutoSwitchToId: null,
    failoverPausedUntil: null,
    lastError: null,
    attempt: 0,
    coreVersion: '1.14.9',
    connectionMode: settings.connectionMode,
    proxyPort: 2080,
    events: [],
  };
  const ev = [
    { ts: now - 14 * 60_000, kind: 'connect' as const, text: `Подключение: ${active.name}` },
    { ts: now - 14 * 60_000 + 800, kind: 'connected' as const, text: `Подключено: ${active.name}` },
  ];
  base.events = ev;

  if (phase === 'connecting') {
    base.sessionSince = null;
    base.targetServerId = active.id;
    base.targetServerName = active.name;
    base.phaseSince = now - 1200;
  }
  if (phase === 'switching') {
    const b = servers[2];
    base.fromServerId = active.id;
    base.fromServerName = active.name;
    base.targetServerId = b.id;
    base.targetServerName = b.name;
    base.serverId = b.id;
    base.serverName = b.name;
    base.switchReason = 'auto';
    base.phaseSince = now - 900;
  }
  if (phase === 'degraded') {
    base.phaseSince = now - 6000;
  }
  if (phase === 'waiting-network') {
    base.sessionSince = null;
    base.sessionBaseMs = 874_000;
    base.networkOnline = false;
    base.events.push({ ts: now - 4000, kind: 'network-offline', text: 'Нет сети — авто-переключение приостановлено' });
  }
  if (phase === 'failed') {
    base.sessionSince = null;
    base.lastError = 'server_unreachable';
    base.events.push({ ts: now - 2000, kind: 'failed', text: 'Сервер не отвечает' });
  }
  if (inputPhase === 'auto-switched') {
    phase = 'connected';
    base.phase = 'connected';
    const from = servers[0];
    const to = servers[2];
    base.serverId = to.id;
    base.serverName = to.name;
    base.autoSwitchCount = 1;
    base.lastAutoSwitchAt = now - 25_000;
    base.lastAutoSwitchFrom = settings.language === 'en' ? '🇳🇱 Netherlands, Amsterdam-1' : '🇳🇱 Нидерланды, Амстердам-1';
    base.lastAutoSwitchToId = to.id;
    base.sessionSince = now - 874_000; // continuous session
    base.events.push(
      { ts: now - 28_000, kind: 'probe-fail', text: 'health probe failed (3/3)' },
      { ts: now - 27_000, kind: 'failover-start', text: `Авто-переключение: ${from.name} не отвечает — ищем сервер`, detail: 'fails=3' },
      { ts: now - 25_000, kind: 'failover-done', text: `Авто-переключение: ${from.name} → ${to.name}`, detail: 'delay=41ms' },
    );
  }
  return base;
}

export function createMockBridge(): DizoBridge {
  const params = new URLSearchParams(window.location.search);
  const { servers, subscriptions } = demoData(params.get('lang') === 'en' ? 'en' : 'ru');
  const initialPhase = (params.get('phase') as TunnelSnapshot['phase'] | 'auto-switched' | null) ?? 'disconnected';
  let settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    lastServerId: params.get('server') ?? 'de-1',
    buttonPlacement: params.get('placement') === 'thumb' ? 'thumb' : 'top',
    theme: params.get('theme') === 'light' ? 'light' : 'dark',
    accentColor: normalizeAccent(params.get('accent'), params.get('green') !== '0'),
    greenAccent: params.get('accent') ? params.get('accent') !== 'mono' : params.get('green') !== '0',
    failover: params.get('failover') !== '0',
    showInspector: params.get('inspector') !== '0',
    language: params.get('lang') === 'en' ? 'en' : params.get('lang') === 'ru' ? 'ru' : 'system',
    connectionMode: params.get('mode') === 'tun' ? 'tun' : 'system-proxy',
  };
  let snapshot = phaseToSnapshot(initialPhase, servers, settings);
  let ping: PingState = {
    serverId: snapshot.serverId,
    ms: ['connected', 'degraded'].includes(snapshot.phase) ? servers.find((s) => s.id === snapshot.serverId)?.lastDelayMs ?? 42 : null,
    lossPct: snapshot.phase === 'degraded' ? 33 : snapshot.phase === 'connected' ? 0 : null,
    measuring: false,
    at: Date.now() - 20_000,
  };
  const now = Date.now();
  const history = Array.from({ length: 300 }, (_, i) => {
    const t = now - (299 - i) * 1000;
    const k = i / 299;
    const down = Math.max(0, (Math.sin(i / 14) * 0.5 + 0.5) * 900_000 + (i % 17 === 0 ? 1_400_000 : 0) * Math.exp(-((i % 40) / 6)) + 120_000);
    const up = Math.max(0, down * 0.22 + Math.sin(i / 9) * 40_000);
    return { t, up: Math.round(k < 0.1 ? up * 0.2 : up), down: Math.round(k < 0.1 ? down * 0.3 : down) };
  });
  const today = new Date(now);
  const daily = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today.getTime() - (6 - i) * 86400_000);
    const base = 1.2e9 + Math.sin(i * 1.3) * 0.5e9 + (i % 4 === 0 ? 0.9e9 : 0);
    return {
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      down: Math.round(base),
      up: Math.round(base * 0.18),
    };
  });
  const traffic: TrafficState = {
    upBps: snapshot.phase === 'connected' ? 214_000 : 0,
    downBps: snapshot.phase === 'connected' ? 1_840_000 : 0,
    sessionUp: 182 * 1024 ** 2,
    sessionDown: 1.42 * 1024 ** 3,
    todayUp: 2.1 * 1024 ** 3,
    todayDown: 11.8 * 1024 ** 3,
    history,
    daily,
  };

  const listeners = {
    snapshot: new Set<(s: TunnelSnapshot) => void>(),
    ping: new Set<(p: PingState) => void>(),
    traffic: new Set<(t: TrafficState) => void>(),
    data: new Set<(d: { servers: ServerProfile[]; subscriptions: Subscription[]; settings: AppSettings; rules: RulesView }) => void>(),
    connections: new Set<(c: ConnectionsState) => void>(),
    progress: new Set<(p: { done: number; total: number; running: boolean }) => void>(),
    logs: new Set<(l: LogLine[]) => void>(),
  };

  const emitSnap = () => {
    snapshot = { ...snapshot, seq: snapshot.seq + 1 };
    listeners.snapshot.forEach((cb) => cb(snapshot));
  };
  const emitPing = () => listeners.ping.forEach((cb) => cb(ping));
  const emitData = () => listeners.data.forEach((cb) => cb({ servers, subscriptions, settings, rules: RULES }));
  const setPhase = (phase: TunnelSnapshot['phase'], patch: Partial<TunnelSnapshot> = {}) => {
    snapshot = { ...snapshot, phase, phaseSince: Date.now(), ...patch };
    emitSnap();
  };

  const nameOf = (id: string | null) => servers.find((s) => s.id === id)?.name ?? null;

  const mockConnections = (): ConnectionsState => {
    const t = Date.now();
    const entries = [
      { id: 'c1', host: 'rr3---sn-4g5e6nzz.googlevideo.com', destinationIP: '142.250.74.110', destinationPort: 443, network: 'tcp', rule: 'Match', rulePayload: '', chains: ['proxy', 's:de-1'], upload: 482_113, download: 8_913_442, start: new Date(t - 184_000).toISOString(), process: null },
      { id: 'c2', host: 'api.github.com', destinationIP: '140.82.121.6', destinationPort: 443, network: 'tcp', rule: 'domain_suffix', rulePayload: 'github.com', chains: ['proxy', 's:de-1'], upload: 96_221, download: 1_204_882, start: new Date(t - 61_000).toISOString(), process: null },
      { id: 'c3', host: 'cdn.jsdelivr.net', destinationIP: '104.16.85.20', destinationPort: 443, network: 'tcp', rule: 'Match', rulePayload: '', chains: ['proxy', 's:de-1'], upload: 41_500, download: 642_119, start: new Date(t - 22_000).toISOString(), process: null },
      { id: 'c4', host: 'ya.ru', destinationIP: '77.88.55.242', destinationPort: 443, network: 'tcp', rule: 'rule_set', rulePayload: 'category-ru', chains: ['direct'], upload: 12_004, download: 88_321, start: new Date(t - 9_000).toISOString(), process: null },
      { id: 'c5', host: 'mc.yandex.ru', destinationIP: '213.180.204.243', destinationPort: 443, network: 'tcp', rule: 'rule_set', rulePayload: 'ads', chains: ['block'], upload: 1_204, download: 0, start: new Date(t - 4_000).toISOString(), process: null },
    ];
    return { entries, uploadTotal: 633_042, downloadTotal: 10_848_764, at: t };
  };

  // Live traffic ticker in mock.
  let trafficTimer: number | null = null;
  const tickTraffic = () => {
    const connected = snapshot.phase === 'connected' || snapshot.phase === 'degraded' || snapshot.phase === 'switching';
    if (!connected) return;
    const last = traffic.history[traffic.history.length - 1];
    const down = Math.max(60_000, last.down + (Math.sin(Date.now() / 5000) * 260_000 + (Math.sin(Date.now() / 1700) * 140_000)) - (last.down - 1_500_000) * 0.25);
    const up = Math.max(20_000, down * 0.2 + Math.sin(Date.now() / 3100) * 50_000);
    traffic.history = [...traffic.history.slice(1), { t: Date.now(), up: Math.round(up), down: Math.round(down) }];
    traffic.downBps = Math.round(down);
    traffic.upBps = Math.round(up);
    listeners.traffic.forEach((cb) => cb({ ...traffic }));
  };
  trafficTimer = window.setInterval(tickTraffic, 1000);
  void trafficTimer;

  const bridge: DizoBridge = {
    isElectron: true,
    readClipboard: async () => {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return '';
      }
    },
    async bootstrap(): Promise<Bootstrap> {
      return {
        settings,
        servers,
        subscriptions,
        tunnel: snapshot,
        ping,
        traffic: { ...traffic },
        appInfo: { version: '0.1.16', coreVersion: '1.14.9', platform: 'win32', dataDir: 'C:\\Users\\user\\AppData\\Roaming\\Dizo', systemLocale: params.get('lang') === 'en' ? 'en-US' : 'ru-RU', isElevated: false },
        rules: RULES,
      };
    },
    async command(cmd) {
      switch (cmd.type) {
        case 'connect':
        case 'toggle': {
          if (snapshot.phase === 'connected' || snapshot.phase === 'connecting' || snapshot.phase === 'degraded') {
            setPhase('disconnected', { sessionSince: null, sessionBaseMs: 0, targetServerId: null, lastError: null });
            ping = { ...ping, ms: null, lossPct: null };
            emitPing();
            return { ok: true };
          }
          const id = snapshot.serverId ?? settings.lastServerId ?? servers[0].id;
          setPhase('connecting', { serverId: id, serverName: nameOf(id), targetServerId: id, targetServerName: nameOf(id), lastError: null, sessionSince: null });
          window.setTimeout(() => {
            const ms = servers.find((s) => s.id === id)?.lastDelayMs ?? 42;
            snapshot = { ...snapshot, phase: 'connected', phaseSince: Date.now(), sessionSince: Date.now(), targetServerId: null, targetServerName: null };
            ping = { serverId: id, ms, lossPct: 0, measuring: false, at: Date.now() };
            emitSnap();
            emitPing();
          }, 1400);
          return { ok: true };
        }
        case 'disconnect': {
          setPhase('disconnected', { sessionSince: null, sessionBaseMs: 0, targetServerId: null, lastError: null });
          ping = { ...ping, ms: null, lossPct: null };
          emitPing();
          return { ok: true };
        }
        case 'selectServer': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (!s) return { ok: false, error: 'not_found' };
          settings = { ...settings, lastServerId: s.id };
          if (['connected', 'degraded', 'connecting', 'switching'].includes(snapshot.phase)) {
            const from = snapshot.serverId;
            snapshot = { ...snapshot, phase: 'switching', phaseSince: Date.now(), serverId: s.id, serverName: s.name, fromServerId: from, fromServerName: nameOf(from), targetServerId: s.id, targetServerName: s.name, switchReason: 'user' };
            emitSnap();
            window.setTimeout(() => {
              snapshot = { ...snapshot, phase: 'connected', phaseSince: Date.now(), fromServerId: null, fromServerName: null, targetServerId: null, targetServerName: null, switchReason: null, sessionSince: snapshot.sessionSince ?? Date.now() };
              ping = { serverId: s.id, ms: s.lastDelayMs ?? 45, lossPct: 0, measuring: false, at: Date.now() };
              emitSnap();
              emitPing();
            }, 900);
          } else {
            snapshot = { ...snapshot, serverId: s.id, serverName: s.name };
            ping = { ...ping, serverId: s.id, ms: s.lastDelayMs };
            emitSnap();
            emitPing();
          }
          emitData();
          return { ok: true };
        }
        case 'remeasurePing': {
          if (ping.measuring) return { ok: true };
          ping = { ...ping, measuring: true };
          emitPing();
          window.setTimeout(() => {
            const id = snapshot.serverId;
            const s = servers.find((x) => x.id === id);
            const ms = s?.lastDelayMs ?? 42;
            ping = { serverId: id, ms, lossPct: ping.lossPct, measuring: false, at: Date.now() };
            emitPing();
          }, 750);
          return { ok: true };
        }
        case 'pingAll': {
          const targets = servers.filter((s) => !s.hidden);
          let done = 0;
          listeners.progress.forEach((cb) => cb({ done: 0, total: targets.length, running: true }));
          targets.forEach((s, i) => {
            window.setTimeout(() => {
              done++;
              const sv = servers.find((x) => x.id === s.id)!;
              sv.lastDelayMs = [38, 52, 61, 120, null, 44, 176, 83, 95][(i + 1) % 9];
              sv.lastProbeAt = Date.now();
              emitData();
              listeners.progress.forEach((cb) => cb({ done, total: targets.length, running: done < targets.length }));
            }, 180 + i * 130);
          });
          return { ok: true };
        }
        case 'pingServer': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (s) {
            s.lastDelayMs = 30 + Math.floor(Math.random() * 80);
            s.lastProbeAt = Date.now();
            emitData();
          }
          return { ok: true };
        }
        case 'togglePin': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (s) s.pinned = !s.pinned;
          emitData();
          return { ok: true };
        }
        case 'toggleHide': {
          const s = servers.find((x) => x.id === cmd.serverId);
          if (s) s.hidden = !s.hidden;
          emitData();
          return { ok: true };
        }
        case 'removeServer': {
          const i = servers.findIndex((x) => x.id === cmd.serverId);
          if (i >= 0) servers.splice(i, 1);
          emitData();
          return { ok: true };
        }
        case 'removeSubscription': {
          for (let i = servers.length - 1; i >= 0; i--) if (servers[i].subscriptionId === cmd.subscriptionId) servers.splice(i, 1);
          const si = subscriptions.findIndex((x) => x.id === cmd.subscriptionId);
          if (si >= 0) subscriptions.splice(si, 1);
          emitData();
          return { ok: true };
        }
        case 'addSubscription': {
          const inp = cmd.input as AddSubscriptionInput;
          if (!inp.url || !/^https?:\/\//.test(inp.url)) return { ok: false, error: 'Некорректная ссылка' };
          await new Promise((r) => setTimeout(r, 900));
          const id = `sub-${Date.now()}`;
          subscriptions.push({ id, name: inp.name || 'Новая подписка', url: inp.url, userAgentPreset: inp.userAgentPreset ?? 'happ', customUserAgent: inp.customUserAgent ?? null, sendHwid: inp.sendHwid !== false, allowInsecureHttp: !!inp.allowInsecureHttp, autoUpdate: inp.autoUpdate ?? true, updateIntervalMin: inp.updateIntervalMin ?? 24, lastUpdatedAt: Date.now(), lastError: null, expireAt: null, totalBytes: null, usedBytes: null });
          servers.unshift({ id: `${id}-1`, subscriptionId: id, name: '🇩🇪 Германия, Новый-1', type: 'vless', server: 'new1.example.com', port: 443, outbound: {}, pinned: false, hidden: false, order: 0, lastUsedAt: null, lastDelayMs: null, lastProbeAt: null, countryCode: 'DE' });
          emitData();
          return { ok: true, data: { added: 1, skipped: 0, subscriptionId: id } };
        }
        case 'editSubscription': {
          const sub = subscriptions.find((x) => x.id === cmd.subscriptionId);
          if (!sub) return { ok: false, error: 'Подписка не найдена' };
          const p = cmd.patch as EditSubscriptionInput;
          if (p.url !== undefined) {
            if (!/^https?:\/\//.test(p.url)) return { ok: false, error: 'Некорректная ссылка' };
            sub.url = p.url;
          }
          if (p.name !== undefined && p.name.trim()) sub.name = p.name.trim();
          if (p.userAgentPreset !== undefined) sub.userAgentPreset = p.userAgentPreset;
          if (p.customUserAgent !== undefined) sub.customUserAgent = p.customUserAgent;
          if (p.sendHwid !== undefined) sub.sendHwid = !!p.sendHwid;
          if (p.allowInsecureHttp !== undefined) sub.allowInsecureHttp = !!p.allowInsecureHttp;
          if (p.autoUpdate !== undefined) sub.autoUpdate = !!p.autoUpdate;
          if (p.updateIntervalMin !== undefined) sub.updateIntervalMin = p.updateIntervalMin;
          await new Promise((r) => setTimeout(r, 400));
          sub.lastUpdatedAt = Date.now();
          sub.lastError = null;
          emitData();
          return { ok: true };
        }
        case 'updateSubscription': {
          await new Promise((r) => setTimeout(r, 800));
          const sub = subscriptions.find((x) => x.id === cmd.subscriptionId);
          if (sub) sub.lastUpdatedAt = Date.now();
          emitData();
          return { ok: true };
        }
        case 'updateAllSubscriptions': {
          subscriptions.forEach((s) => (s.lastUpdatedAt = Date.now()));
          emitData();
          return { ok: true };
        }
        case 'importLinks':
        case 'addManualServer': {
          const text = cmd.text ?? '';
          const lines = text.split(/\r?\n/).filter((l) => l.trim());
          if (!lines.length) return { ok: false, error: 'Пусто' };
          let added = 0;
          lines.forEach((line, i) => {
            const id = `manual-${Date.now()}-${i}`;
            const nm = 'name' in cmd && cmd.name ? cmd.name : `Новый сервер ${servers.length + 1}`;
            servers.push({ id, subscriptionId: null, name: nm, type: 'vless', server: 'manual.example.com', port: 443, outbound: {}, pinned: false, hidden: false, order: servers.length, lastUsedAt: null, lastDelayMs: null, lastProbeAt: null, countryCode: null });
            added++;
          });
          emitData();
          return { ok: true, data: { added, skipped: 0 } };
        }
        case 'importFromFile': {
          await new Promise((r) => setTimeout(r, 300));
          return { ok: true, data: { added: 2, skipped: 0 } };
        }
        case 'updateSettings': {
          const patch = { ...cmd.patch } as Partial<AppSettings>;
          if (patch.greenAccent !== undefined && patch.accentColor === undefined) {
            patch.accentColor = patch.greenAccent ? 'green' : 'mono';
          }
          settings = { ...settings, ...patch };
          settings.accentColor = normalizeAccent(settings.accentColor, settings.greenAccent);
          settings.greenAccent = settings.accentColor !== 'mono';
          emitData();
          snapshot = { ...snapshot, failoverEnabled: settings.failover, connectionMode: settings.connectionMode };
          emitSnap();
          return { ok: true };
        }
        case 'getConnections': {
          const c = snapshot.phase === 'connected' || snapshot.phase === 'degraded' || snapshot.phase === 'switching' ? mockConnections() : { entries: [], uploadTotal: 0, downloadTotal: 0, at: Date.now() };
          listeners.connections.forEach((cb) => cb(c));
          return { ok: true, data: c };
        }
        case 'closeConnection':
        case 'closeAllConnections':
          return { ok: true };
        case 'getLogs': {
          const l: LogLine[] = snapshot.events.map((e) => ({ ts: e.ts, source: 'app' as const, level: 'info', text: e.text }));
          l.push({ ts: Date.now() - 8000, source: 'core', level: 'info', text: 'sing-box 1.14.9: started' });
          l.push({ ts: Date.now() - 7900, source: 'core', level: 'info', text: 'router: loaded rule-set category-ru' });
          l.push({ ts: Date.now() - 7800, source: 'core', level: 'info', text: 'mixed: listening at 127.0.0.1:2080' });
          listeners.logs.forEach((cb) => cb(l));
          return { ok: true, data: l };
        }
        case 'getRules':
          return { ok: true, data: RULES };
        case 'listAppChoices': {
          const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
          return {
            ok: true,
            data: ['chrome.exe', 'steam.exe', 'Telegram.exe', 'Discord.exe', 'qbittorrent.exe'].map((name) => ({
              id: name,
              name,
              label: name,
              icon,
            })),
          };
        }
        case 'pickExecutable':
          return {
            ok: true,
            data: {
              id: 'notepad.exe',
              name: 'notepad.exe',
              label: 'notepad.exe',
              icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            },
          };
        case 'exportData': {
          const blob = new Blob([JSON.stringify({ servers, subscriptions, settings }, null, 2)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'dizo-backup.json';
          a.click();
          return { ok: true };
        }
        case 'importData':
          return { ok: false, error: 'Недоступно в браузере' };
        case 'openExternal':
          window.open(cmd.url, '_blank');
          return { ok: true };
        case 'windowTheme':
          return { ok: true };
        case 'checkUpdate':
          return {
            ok: true,
            data: { current: '0.1.16', latest: '0.1.16', available: false, url: null, assetUrl: null, assetName: null, notes: null, error: null },
          };
        case 'installUpdate':
          return { ok: true };
        default:
          return { ok: true };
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
  return bridge;
}
