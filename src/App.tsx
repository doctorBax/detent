import { useEffect, useState } from 'react';
import { AddServerSheet } from './screens/AddServerSheet';
import { AppsScreen } from './screens/AppsScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LogsScreen } from './screens/LogsScreen';
import { RulesScreen } from './screens/RulesScreen';
import { ServersScreen } from './screens/ServersScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import {
  SettingsAbout,
  SettingsApp,
  SettingsAppearance,
  SettingsConnection,
  SettingsData,
  SettingsRouting,
} from './screens/SettingsSections';
import { StatsScreen } from './screens/StatsScreen';
import { TabBar } from './components/controls';
import { Icon, DizoMark } from './components/Icon';
import { ConfirmHost, ToastHost } from './components/overlays';
import { I18nProvider, resolveLang, useI18n } from './i18n';
import { store, useStore } from './state/store';
import { isAndroid } from './lib/platform';

function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return dark;
}

function TitleBar() {
  const { t } = useI18n();
  const tunnel = useStore((s) => s.tunnel);
  const settings = useStore((s) => s.settings);
  const pushed = useStore((s) => s.pushed);
  if (!tunnel) return <div className="titlebar" />;
  const autoOn = settings.failover;
  return (
    <div className="titlebar">
      {!isAndroid() && (
        <div className="titlebar__brand">
          <span>dizo</span>
        </div>
      )}
      <div className="titlebar__center">
        {!pushed && (
          <button
            type="button"
            className="titlebar__auto"
            data-on={autoOn || undefined}
            data-off={!autoOn || undefined}
            title={autoOn ? t('home.autoTip') : t('home.autoOffTip')}
            onClick={() => void store.command({ type: 'updateSettings', patch: { failover: !autoOn } })}
          >
            <Icon name="bolt" size={12} stroke={1.9} />
            {t('home.auto')}
          </button>
        )}
      </div>
    </div>
  );
}

function Shell() {
  const ready = useStore((s) => s.ready);
  const tab = useStore((s) => s.tab);
  const pushed = useStore((s) => s.pushed);
  const tunnel = useStore((s) => s.tunnel);
  const addOpen = useStore((s) => s.addOpen);
  const confirm = useStore((s) => s.confirm);

  // Keyboard: Space toggles the tunnel, 1/2/3 switch tabs — unless typing or an overlay is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (addOpen || confirm) return;
      if (e.code === 'Space') {
        // A focused button/row/switch/tab handles Space itself (native click or its own handler);
        // toggling the tunnel here as well would fire twice.
        if (el && el.closest('button, [role="button"], [role="switch"], [role="tab"], a')) return;
        e.preventDefault();
        if (!e.repeat) void store.command({ type: 'toggle' });
      } else if (e.key === '1') store.setTab('home');
      else if (e.key === '2') store.setTab('stats');
      else if (e.key === '3') store.setTab('settings');
      else if (e.key === 'Escape' && pushed) {
        // An open popover menu consumes the first Escape.
        if (document.querySelector('.menu')) return;
        store.push(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addOpen, confirm, pushed]);

  if (!ready) {
    return (
      <div className="splash">
        <DizoMark size={40} className="splash__mark" />
        <div className="splash__name">dizo</div>
      </div>
    );
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="layout">
        {!pushed && <TabBar tab={tab} onChange={(next) => store.setTab(next)} />}
        <div className="layout__main">
          {pushed === 'servers' && <ServersScreen />}
          {pushed === 'rules' && <RulesScreen />}
          {pushed === 'apps' && <AppsScreen />}
          {pushed === 'logs' && <LogsScreen />}
          {pushed === 'settings-connection' && <SettingsConnection />}
          {pushed === 'settings-routing' && <SettingsRouting />}
          {pushed === 'settings-appearance' && <SettingsAppearance />}
          {pushed === 'settings-app' && <SettingsApp />}
          {pushed === 'settings-data' && <SettingsData />}
          {pushed === 'settings-about' && <SettingsAbout />}
          {!pushed && tab === 'home' && <HomeScreen />}
          {!pushed && tab === 'stats' && <StatsScreen />}
          {!pushed && tab === 'settings' && <SettingsScreen />}
        </div>
      </div>
      <AddServerSheet />
      <ConfirmHost />
      <ToastHost />
      <span className="sr-only" aria-live="polite">
        {tunnel ? `${tunnel.phase} ${tunnel.serverName ?? ''}` : ''}
      </span>
    </div>
  );
}

export function App() {
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const isMock = useStore((s) => s.isMock);
  const ready = useStore((s) => s.ready);
  const systemDark = useSystemDark();
  const theme = settings.theme === 'auto' ? (systemDark ? 'dark' : 'light') : settings.theme;
  const lang = resolveLang(settings.language, appInfo.systemLocale);

  useEffect(() => {
    void store.init();
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.accent = settings.accentColor;
    // Lets CSS adapt the hidden-titlebar chrome (macOS traffic lights sit left, Windows controls right).
    root.dataset.platform = appInfo.platform;
    // Legacy mirror for old scripts/tests; the UI itself reads data-accent.
    root.dataset.greenAccent = String(settings.accentColor !== 'mono');
    root.lang = lang;
    root.classList.toggle('is-electron', !isMock && ready);
    void store.command({ type: 'windowTheme', theme });
  }, [theme, settings.accentColor, lang, appInfo.platform, isMock, ready]);

  return (
    <I18nProvider lang={lang}>
      <Shell />
    </I18nProvider>
  );
}
