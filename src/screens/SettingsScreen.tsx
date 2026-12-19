import { useState } from 'react';
import type { AppSettings, ConnectionMode, LanguageSetting, RoutingMode, ThemeSetting, UpdateInfo } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/types';
import { Icon } from '../components/Icon';
import { RoutingModeMenu, routingModeLabel } from '../components/RoutingModeMenu';
import { Segmented, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { errorText } from '../lib/errors';
import { isAndroid } from '../lib/platform';
import { applyConnectionMode, applyRoutingMode } from '../lib/tunPrompt';
import { store, useStore } from '../state/store';

export function SettingsScreen() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const tunnel = useStore((s) => s.tunnel);
  const updateInfo = useStore((s) => s.updateInfo);
  // Android has no Electron proxy/tray/autostart: hide the desktop-only rows (everything else is
  // the same screen as on Windows).
  const android = isAndroid();
  const [routingMenu, setRoutingMenu] = useState<{ x: number; y: number } | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const patch = (p: Partial<AppSettings>) => {
    void store.command({ type: 'updateSettings', patch: p });
  };
  const onRouting = (mode: RoutingMode) => {
    applyRoutingMode(mode, settings, appInfo, t);
  };

  const onMode = (mode: ConnectionMode) => {
    applyConnectionMode(mode, settings, appInfo, t);
  };

  const installUpdate = async (info: UpdateInfo) => {
    if (!info.assetUrl) {
      if (info.url) void store.command({ type: 'openExternal', url: info.url });
      return;
    }
    store.toast(t('update.downloading'));
    const res = await store.command({ type: 'installUpdate', url: info.assetUrl });
    if (!res.ok) store.toast(t('update.downloadFailed', { err: res.error ?? 'error' }), 'error');
  };

  const onCheckUpdate = async () => {
    setCheckingUpdate(true);
    const res = await store.command({ type: 'checkUpdate' });
    setCheckingUpdate(false);
    if (!res.ok) {
      store.toast(errorText(t, res.error ?? 'other'), 'error');
      return;
    }
    const info = res.data as UpdateInfo;
    if (info.error) {
      store.toast(t('update.error', { err: info.error }), 'error');
      return;
    }
    if (!info.available) {
      store.toast(t('update.latest', { version: info.current }));
      return;
    }
    store.askConfirm({
      message: t('update.available', { version: info.latest }),
      confirmLabel: t('update.install'),
      cancelLabel: t('action.cancel'),
      onConfirm: () => void installUpdate(info),
    });
  };

  const onExport = async () => {
    const res = await store.command({ type: 'exportData' });
    if (res.ok) store.toast(t('settings.exported'));
    else if (res.error && res.error !== 'cancelled') store.toast(errorText(t, res.error), 'error');
  };

  const onImport = async () => {
    const res = await store.command({ type: 'importData' });
    if (res.ok) store.toast(t('settings.imported'));
    else if (res.error && res.error !== 'cancelled') store.toast(t('settings.importFailed', { err: errorText(t, res.error) }), 'error');
  };

  const onReset = () => {
    store.askConfirm({
      message: t('settings.confirmReset'),
      confirmLabel: t('action.reset'),
      cancelLabel: t('action.cancel'),
      danger: true,
      onConfirm: () => {
        void store.command({ type: 'updateSettings', patch: { ...DEFAULT_SETTINGS, lastServerId: settings.lastServerId } });
        store.toast(t('settings.resetDone'));
      },
    });
  };

  return (
    <div className="settings screen-enter">
      <div className="settings__scroll">
        <div className="settings__inner">
          <h1 className="t-large settings__title">{t('settings.title')}</h1>

          {/* Connection */}
          <div className="section-title">{t('settings.sectionConnection')}</div>
          <div className="group">
            {!android && (
              <div className="setting-block">
                <div className="setting-block__title">{t('settings.mode')}</div>
                <Segmented<ConnectionMode>
                  value={settings.connectionMode}
                  onChange={(v) => void onMode(v)}
                  options={[
                    { value: 'system-proxy', label: t('settings.modeProxy') },
                    { value: 'tun', label: t('settings.modeTun') },
                  ]}
                  ariaLabel={t('settings.mode')}
                />
                {settings.connectionMode === 'tun' && <div className="setting-block__hint">{t('settings.modeTunHint')}</div>}
              </div>
            )}
            <div className="row-tap">
              <div className="row-tap__label">
                {t('settings.killSwitch')}
                <div className="row-tap__hint">{t('settings.killSwitchHint')}</div>
              </div>
              <Switch checked={settings.killSwitch} onChange={(v) => patch({ killSwitch: v })} label={t('settings.killSwitch')} />
            </div>
            <button
              type="button"
              className="row-tap"
              aria-haspopup="menu"
              aria-expanded={!!routingMenu}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setRoutingMenu({ x: r.right, y: r.bottom + 4 });
              }}
            >
              <Icon name="shield" size={18} className="dim" />
              <div className="row-tap__label">
                {t('settings.routingMode')}
                <div className="row-tap__hint">{t('settings.routingModeHint')}</div>
              </div>
              <div className="row-tap__value">{routingModeLabel(t, settings.routingMode)}</div>
              <Icon name="chevron-down" size={16} className="row-tap__chev" />
            </button>
            {routingMenu && (
              <RoutingModeMenu
                x={routingMenu.x}
                y={routingMenu.y}
                align="end"
                value={settings.routingMode}
                onPick={onRouting}
                onClose={() => setRoutingMenu(null)}
              />
            )}
            <div className="row-tap">
              <div className="row-tap__label">
                {t('settings.failover')}
                <div className="row-tap__hint">{t('settings.failoverHint')}</div>
              </div>
              <Switch checked={settings.failover} onChange={(v) => patch({ failover: v })} label={t('settings.failover')} />
            </div>
            <div className="row-tap">
              <div className="row-tap__label">
                {t('settings.autoReconnect')}
                <div className="row-tap__hint">{t('settings.autoReconnectHint')}</div>
              </div>
              <Switch checked={settings.autoReconnect} onChange={(v) => patch({ autoReconnect: v })} label={t('settings.autoReconnect')} />
            </div>
            <div className="row-tap">
              <div className="row-tap__label">
                {t('settings.showInspector')}
                <div className="row-tap__hint">{t('settings.showInspectorHint')}</div>
              </div>
              <Switch checked={settings.showInspector} onChange={(v) => patch({ showInspector: v })} label={t('settings.showInspector')} />
            </div>
          </div>

          {/* Home & theme */}
          <div className="section-title">{t('settings.sectionLook')}</div>
          <div className="group">
            <div className="setting-block">
              <div className="setting-block__title">{t('settings.buttonPlacement')}</div>
              <Segmented
                value={settings.buttonPlacement}
                onChange={(v) => patch({ buttonPlacement: v })}
                options={[
                  { value: 'top', label: t('settings.placementTop') },
                  { value: 'thumb', label: t('settings.placementThumb') },
                ]}
                ariaLabel={t('settings.buttonPlacement')}
              />
            </div>
            <div className="setting-block">
              <div className="setting-block__title">{t('settings.theme')}</div>
              <Segmented<ThemeSetting>
                value={settings.theme}
                onChange={(v) => patch({ theme: v })}
                options={[
                  { value: 'auto', label: t('settings.themeAuto') },
                  { value: 'dark', label: t('settings.themeDark') },
                  { value: 'light', label: t('settings.themeLight') },
                ]}
                ariaLabel={t('settings.theme')}
              />
            </div>
            <div className="row-tap">
              <div className="row-tap__label">
                {t('settings.greenAccent')}
                <div className="row-tap__hint">{t('settings.greenAccentHint')}</div>
              </div>
              <Switch checked={settings.greenAccent} onChange={(v) => patch({ greenAccent: v })} label={t('settings.greenAccent')} />
            </div>
            <div className="setting-block">
              <div className="setting-block__title">{t('settings.language')}</div>
              <Segmented<LanguageSetting>
                value={settings.language}
                onChange={(v) => patch({ language: v })}
                options={[
                  { value: 'system', label: t('settings.langSystem') },
                  { value: 'ru', label: 'RU' },
                  { value: 'en', label: 'EN' },
                ]}
                ariaLabel={t('settings.language')}
              />
            </div>
          </div>

          {/* App (desktop only) */}
          {!android && (
            <>
              <div className="section-title">{t('settings.sectionApp')}</div>
              <div className="group">
                <div className="row-tap">
                  <div className="row-tap__label">
                    {t('settings.autoStart')}
                    <div className="row-tap__hint">{t('settings.autoStartHint')}</div>
                  </div>
                  <Switch checked={settings.autoStart} onChange={(v) => patch({ autoStart: v })} label={t('settings.autoStart')} />
                </div>
                <div className="row-tap">
                  <div className="row-tap__label">
                    {t('settings.closeToTray')}
                    <div className="row-tap__hint">{t('settings.closeToTrayHint')}</div>
                  </div>
                  <Switch checked={settings.closeToTray} onChange={(v) => patch({ closeToTray: v })} label={t('settings.closeToTray')} />
                </div>
              </div>
            </>
          )}

          {/* Data */}
          <div className="section-title">{t('settings.sectionData')}</div>
          <div className="group">
            <button type="button" className="row-tap" onClick={() => void onExport()}>
              <Icon name="arrow-down" size={18} className="dim" />
              <div className="row-tap__label">
                {t('settings.exportData')}
                <div className="row-tap__hint">{t('settings.exportDataHint')}</div>
              </div>
              <Icon name="chevron-right" size={17} className="row-tap__chev" />
            </button>
            <button type="button" className="row-tap" onClick={() => void onImport()}>
              <Icon name="arrow-up" size={18} className="dim" />
              <div className="row-tap__label">
                {t('settings.importData')}
                <div className="row-tap__hint">{t('settings.importDataHint')}</div>
              </div>
              <Icon name="chevron-right" size={17} className="row-tap__chev" />
            </button>
            <button type="button" className="row-tap" onClick={onReset}>
              <Icon name="refresh" size={18} className="dim" />
              <div className="row-tap__label" style={{ color: 'var(--danger)' }}>
                {t('settings.resetSettings')}
              </div>
            </button>
          </div>

          {/* About */}
          <div className="section-title">{t('settings.sectionAbout')}</div>
          <div className="group">
            <div className="row-tap">
              <div className="row-tap__label">{t('settings.version')}</div>
              <div className="row-tap__value t-num">{appInfo.version}</div>
            </div>
            <div className="row-tap">
              <div className="row-tap__label">{t('settings.core')}</div>
              <div className="row-tap__value t-num">
                {tunnel?.coreVersion ?? appInfo.coreVersion ?? '—'}
              </div>
            </div>
            <button type="button" className="row-tap" disabled={checkingUpdate} onClick={() => void onCheckUpdate()}>
              <Icon name="refresh" size={18} className="dim" />
              <div className="row-tap__label">
                {t('settings.checkUpdate')}
                <div className="row-tap__hint">
                  {updateInfo?.available
                    ? t('settings.updateAvailable', { version: updateInfo.latest })
                    : checkingUpdate
                      ? t('settings.checkingUpdate')
                      : t('settings.checkUpdateHint')}
                </div>
              </div>
              {updateInfo?.available ? (
                <span className="update-badge">{updateInfo.latest}</span>
              ) : (
                <Icon name="chevron-right" size={17} className="row-tap__chev" />
              )}
            </button>
            <button type="button" className="row-tap" onClick={() => store.push('rules')}>
              <Icon name="shield" size={18} className="dim" />
              <div className="row-tap__label">
                {t('settings.rules')}
                <div className="row-tap__hint">{t('settings.rulesHint')}</div>
              </div>
              <Icon name="chevron-right" size={17} className="row-tap__chev" />
            </button>
            <button type="button" className="row-tap" onClick={() => store.push('logs')}>
              <Icon name="list" size={18} className="dim" />
              <div className="row-tap__label">
                {t('settings.logs')}
                <div className="row-tap__hint">{t('settings.logsHint')}</div>
              </div>
              <Icon name="chevron-right" size={17} className="row-tap__chev" />
            </button>
            <div className="row-tap">
              <div className="row-tap__label" style={{ minWidth: 0 }}>
                {t('settings.dataDir')}
                <div className="row-tap__hint ellipsis t-num" title={appInfo.dataDir}>
                  {appInfo.dataDir}
                </div>
              </div>
            </div>
          </div>

          <div className="settings__footer">Detent · sing-box · MIT</div>
        </div>
      </div>
    </div>
  );
}
