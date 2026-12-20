import { useSyncExternalStore } from 'react';
import {
  DEFAULT_SETTINGS,
  type AppInfo,
  type AppSettings,
  type ConnectionsState,
  type DetentBridge,
  type LogLine,
  type PingAllProgress,
  type PingState,
  type RendererCommand,
  type RulesView,
  type ServerProfile,
  type Subscription,
  type TrafficState,
  type TunnelSnapshot,
  type UpdateInfo,
} from '@shared/types';
import { createMockBridge } from '../mock/bridge';
import { withNavTransition, type NavTransitionKind } from '../lib/nav';

export type Tab = 'home' | 'stats' | 'settings';
export type Pushed =
  | null
  | 'servers'
  | 'rules'
  | 'logs'
  | 'apps'
  | 'settings-connection'
  | 'settings-routing'
  | 'settings-appearance'
  | 'settings-app'
  | 'settings-data'
  | 'settings-about';

export interface ToastItem {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

export interface ConfirmRequest {
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}

export interface UiState {
  ready: boolean;
  tab: Tab;
  pushed: Pushed;
  settings: AppSettings;
  servers: ServerProfile[];
  subscriptions: Subscription[];
  tunnel: TunnelSnapshot | null;
  ping: PingState;
  traffic: TrafficState;
  appInfo: AppInfo;
  rules: RulesView;
  connections: ConnectionsState;
  logs: LogLine[];
  pingProgress: PingAllProgress;
  statsTab: 'overview' | 'connections';
  addOpen: boolean;
  addTab: 'sub' | 'links' | 'file' | 'manual';
  toasts: ToastItem[];
  confirm: ConfirmRequest | null;
  updatingSubs: Record<string, boolean>;
  updatingAll: boolean;
  isMock: boolean;
  updateInfo: UpdateInfo | null;
}

const EMPTY_TRAFFIC: TrafficState = { upBps: 0, downBps: 0, sessionUp: 0, sessionDown: 0, todayUp: 0, todayDown: 0, history: [], daily: [] };
const EMPTY_CONNECTIONS: ConnectionsState = { entries: [], uploadTotal: 0, downloadTotal: 0, at: 0 };

function getBridge(): { bridge: DetentBridge; isMock: boolean } {
  if (typeof window !== 'undefined' && window.detent) return { bridge: window.detent, isMock: false };
  return { bridge: createMockBridge(), isMock: true };
}

const initial: UiState = {
  ready: false,
  tab: 'home',
  pushed: null,
  settings: DEFAULT_SETTINGS,
  servers: [],
  subscriptions: [],
  tunnel: null,
  ping: { serverId: null, ms: null, lossPct: null, measuring: false, at: null },
  traffic: EMPTY_TRAFFIC,
  appInfo: { version: '0.1.4', coreVersion: null, platform: '', dataDir: '', systemLocale: 'ru-RU', isElevated: false },
  rules: { mode: 'smart', modeLabel: '', rules: [], dns: [], ruleSets: [] },
  connections: EMPTY_CONNECTIONS,
  logs: [],
  pingProgress: { done: 0, total: 0, running: false },
  statsTab: 'overview',
  addOpen: false,
  addTab: 'sub',
  toasts: [],
  confirm: null,
  updatingSubs: {},
  updatingAll: false,
  isMock: false,
  updateInfo: null,
};

let bridgeRef: DetentBridge | null = null;
let toastSeq = 1;

/** Parent route for each pushed screen: moving to it (or to null) is a back/pop, anything else is a push. */
const PARENT: Partial<Record<Exclude<Pushed, null>, Pushed>> = {
  servers: null,
  rules: 'settings-routing',
  apps: 'settings-routing',
  logs: 'settings-data',
  'settings-connection': null,
  'settings-routing': null,
  'settings-appearance': null,
  'settings-app': null,
  'settings-data': null,
  'settings-about': null,
};

function navKind(from: Pushed, to: Pushed): NavTransitionKind {
  if (to === null) return 'pop';
  if (from != null && PARENT[from] === to) return 'pop';
  return 'push';
}

class Store {
  private state: UiState = initial;
  private listeners = new Set<() => void>();
  private started = false;

  getState = (): UiState => this.state;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private set(patch: Partial<UiState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  get bridge(): DetentBridge {
    if (!bridgeRef) bridgeRef = getBridge().bridge;
    return bridgeRef;
  }

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const { bridge, isMock } = getBridge();
    bridgeRef = bridge;
    const b = await bridge.bootstrap();

    // Mock deep links for design/e2e screenshots.
    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    const screen = params.get('screen');
    let tab: Tab = 'home';
    let pushed: Pushed = null;
    let addOpen = false;
    let addTab: UiState['addTab'] = 'sub';
    let statsTab: UiState['statsTab'] = 'overview';
    if (screen === 'servers') pushed = 'servers';
    else if (screen === 'add') {
      pushed = 'servers';
      addOpen = true;
      const at = params.get('addTab');
      if (at === 'links' || at === 'file' || at === 'manual' || at === 'sub') addTab = at;
    } else if (screen === 'stats') tab = 'stats';
    else if (screen === 'settings') tab = 'settings';
    else if (screen === 'rules') {
      tab = 'settings';
      pushed = 'rules';
    } else if (screen === 'logs') {
      tab = 'settings';
      pushed = 'logs';
    }
    if (params.get('statsTab') === 'connections') {
      tab = 'stats';
      statsTab = 'connections';
    }

    this.set({
      ready: true,
      isMock,
      settings: b.settings,
      servers: b.servers,
      subscriptions: b.subscriptions,
      tunnel: b.tunnel,
      ping: b.ping,
      traffic: b.traffic,
      appInfo: b.appInfo,
      rules: b.rules,
      tab,
      pushed,
      addOpen,
      addTab,
      statsTab,
    });

    bridge.onSnapshot((s) => this.set({ tunnel: s }));
    bridge.onPing((p) => this.set({ ping: p }));
    bridge.onTraffic((t) => this.set({ traffic: t }));
    bridge.onData((d) => this.set({ servers: d.servers, subscriptions: d.subscriptions, settings: d.settings, rules: d.rules }));
    bridge.onConnections((c) => this.set({ connections: c }));
    bridge.onPingProgress((p) => this.set({ pingProgress: p }));
    bridge.onLogs((l) => this.set({ logs: l }));

    // Silent update check on desktop a few seconds after startup (never blocks the UI).
    if (!isMock && b.appInfo.platform === 'win32') {
      window.setTimeout(() => void this.autoCheckUpdate(), 4000);
    }
  }

  /** Background update check: only records the result for the Settings row badge. */
  async autoCheckUpdate(): Promise<void> {
    try {
      const res = await this.command({ type: 'checkUpdate' });
      if (!res.ok || !res.data) return;
      const info = res.data as UpdateInfo;
      if (!info.error && info.available) this.set({ updateInfo: info });
    } catch {
      /* offline or rate-limited: ignore silently */
    }
  }

  async command(cmd: RendererCommand): Promise<{ ok: boolean; error?: string; data?: unknown }> {
    const res = await this.bridge.command(cmd);
    return res;
  }

  toast(text: string, kind: 'info' | 'error' = 'info') {
    const id = toastSeq++;
    this.set({ toasts: [...this.state.toasts.slice(-2), { id, text, kind }] });
    window.setTimeout(() => {
      this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
    }, kind === 'error' ? 4200 : 2200);
  }

  dismissToast(id: number) {
    this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }

  askConfirm(req: ConfirmRequest) {
    this.set({ confirm: req });
  }

  closeConfirm() {
    this.set({ confirm: null });
  }

  setTab(tab: Tab) {
    if (tab === this.state.tab && this.state.pushed == null) return;
    if (this.state.pushed != null) {
      // Keyboard shortcuts can change tabs while a pushed screen is open: treat it as a pop.
      withNavTransition('pop', () => this.set({ tab, pushed: null }));
    } else {
      this.set({ tab, pushed: null });
    }
  }

  push(pushed: Pushed) {
    if (pushed === this.state.pushed) return;
    const kind = navKind(this.state.pushed, pushed);
    withNavTransition(kind, () => this.set({ pushed }));
  }

  openAdd(tab: UiState['addTab'] = 'sub') {
    const patch = { pushed: 'servers' as Pushed, addOpen: true, addTab: tab };
    if (this.state.pushed === 'servers') this.set(patch);
    else withNavTransition('push', () => this.set(patch));
  }

  closeAdd() {
    this.set({ addOpen: false });
  }

  setAddTab(addTab: UiState['addTab']) {
    this.set({ addTab });
  }

  setStatsTab(statsTab: UiState['statsTab']) {
    this.set({ statsTab });
  }

  setUpdatingSub(id: string, v: boolean) {
    this.set({ updatingSubs: { ...this.state.updatingSubs, [id]: v } });
  }

  setUpdatingAll(v: boolean) {
    this.set({ updatingAll: v });
  }

  setConnections(c: ConnectionsState) {
    this.set({ connections: c });
  }

  setLogs(l: LogLine[]) {
    this.set({ logs: l });
  }
}

export const store = new Store();

export function useStore<T>(selector: (s: UiState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()), () => selector(store.getState()));
}
