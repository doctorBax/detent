import { useState, type ReactNode } from 'react';
import {
  ACCENT_COLORS,
  DEFAULT_SETTINGS,
  type AppSettings,
  type ConnectionMode,
  type LanguageSetting,
  type RoutingMode,
  type ThemeSetting,
  type UpdateInfo,
} from '@shared/types';
import { Icon } from '../components/Icon';
import { OrbLabelCanvas, OrbSphere, type OrbLabel } from '../components/Orb';
import { routingModeLabel } from '../components/RoutingModeMenu';
import { Segmented, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { errorText } from '../lib/errors';
import { isAndroid } from '../lib/platform';
import { applyConnectionMode, applyRoutingMode } from '../lib/tunPrompt';
import { store, useStore } from '../state/store';
import type { Pushed } from '../state/store';

const GITHUB_URL = 'https://github.com/doctorBax/dizo';

export function themeLabel(t: ReturnType<typeof useI18n>['t'], theme: ThemeSetting): string {
  if (theme === 'dark') return t('settings.themeDark');
  if (theme === 'light') return t('settings.themeLight');
  return t('settings.themeAuto');
}

function SectionPush({
  title,
  back,
  onBack,
  actions,
  children,
}: {
  title: string;
  back: string;
  onBack: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="push screen-enter settings-push">
      <div className="push__bar">
        <button type="button" className="push__back" onClick={onBack}>
          <Icon name="chevron-left" size={20} stroke={2} />
          <span>{back}</span>
        </button>
        <div className="push__title">{title}</div>
        <div className="push__actions">{actions ?? <span style={{ width: 44 }} />}</div>
      </div>
      <div className="push__scroll">
        <div className="settings__inner">{children}</div>
      </div>
    </div>
  );
}

function usePatch() {
  return (p: Partial<AppSettings>) => {
    void store.command({ type: 'updateSettings', patch: p });
  };
}

/* ---------- Подключение ---------- */

export function SettingsConnection() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const android = isAndroid();
  // macOS port runs system-proxy mode only (no TUN/root helper yet) and has no kill switch.
  const mac = appInfo.platform === 'darwin';
  const patch = usePatch();

  return (
    <SectionPush title={t('settings.sectionConnection')} back={t('action.back')} onBack={() => store.push(null)}>
      <div className="group">
        {!android && !mac && (
          <div className="setting-block">
            <div className="setting-block__title">{t('settings.mode')}</div>
            <Segmented<ConnectionMode>
              value={settings.connectionMode}
              onChange={(v) => applyConnectionMode(v, settings, appInfo, t)}
              options={[
                { value: 'system-proxy', label: t('settings.modeProxy') },
                { value: 'tun', label: t('settings.modeTun') },
              ]}
              ariaLabel={t('settings.mode')}
            />
            {settings.connectionMode === 'tun' && <div className="setting-block__hint">{t('settings.modeTunHint')}</div>}
          </div>
        )}
        {!mac && (
          <div className="row-tap">
            <div className="row-tap__label">
              {t('settings.killSwitch')}
              <div className="row-tap__hint">{t('settings.killSwitchHint')}</div>
            </div>
            <Switch checked={settings.killSwitch} onChange={(v) => patch({ killSwitch: v })} label={t('settings.killSwitch')} />
          </div>
        )}
        <div className="row-tap">
          <div className="row-tap__label">
            {t('settings.autoReconnect')}
            <div className="row-tap__hint">{t('settings.autoReconnectHint')}</div>
          </div>
          <Switch checked={settings.autoReconnect} onChange={(v) => patch({ autoReconnect: v })} label={t('settings.autoReconnect')} />
        </div>
      </div>

      <div className="section-title">{t('settings.sectionServers')}</div>
      <div className="group">
        <div className="row-tap">
          <div className="row-tap__label">
            {t('settings.failover')}
            <div className="row-tap__hint">{t('settings.failoverHint')}</div>
          </div>
          <Switch checked={settings.failover} onChange={(v) => patch({ failover: v })} label={t('settings.failover')} />
        </div>
        <div className="row-tap">
          <div className="row-tap__label">
            {t('settings.showInspector')}
            <div className="row-tap__hint">{t('settings.showInspectorHint')}</div>
          </div>
          <Switch checked={settings.showInspector} onChange={(v) => patch({ showInspector: v })} label={t('settings.showInspector')} />
        </div>
      </div>
    </SectionPush>
  );
}

/* ---------- Маршрутизация ---------- */

const ROUTING_MODES: RoutingMode[] = ['smart', 'all', 'rules', 'subscription'];

export function SettingsRouting() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);

  const open = (p: Pushed) => store.push(p);

  return (
    <SectionPush title={t('settings.sectionRouting')} back={t('action.back')} onBack={() => store.push(null)}>
      <div className="group" role="radiogroup" aria-label={t('settings.routingMode')}>
        {ROUTING_MODES.map((m) => {
          const active = settings.routingMode === m;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={active}
              className="row-tap"
              onClick={() => applyRoutingMode(m, settings, appInfo, t)}
            >
              <div className="row-tap__label">
                {routingModeLabel(t, m)}
                <div className="row-tap__hint">{t(`settings.routingHint.${m}` as never)}</div>
              </div>
              {active && <Icon name="check" size={19} stroke={2.2} className="row-tap__check" />}
            </button>
          );
        })}
      </div>

      <div className="section-title">{t('settings.rulesSection')}</div>
      <div className="group">
        <button type="button" className="row-tap" onClick={() => open('rules')}>
          <Icon name="shield" size={18} className="dim" />
          <div className="row-tap__label">
            {t('settings.rules')}
            <div className="row-tap__hint">{t('settings.rulesHint')}</div>
          </div>
          <Icon name="chevron-right" size={17} className="row-tap__chev" />
        </button>
        <button type="button" className="row-tap" onClick={() => open('apps')}>
          <Icon name="list" size={18} className="dim" />
          <div className="row-tap__label">
            {t('apps.title')}
            <div className="row-tap__hint">{t('apps.hintShort')}</div>
          </div>
          <Icon name="chevron-right" size={17} className="row-tap__chev" />
        </button>
      </div>

      <div className="settings__footer"><span>Dizo</span><span>sing-box</span><span>MIT</span></div>
    </SectionPush>
  );
}

/* ---------- Внешний вид ---------- */

export function SettingsAppearance() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const patch = usePatch();

  return (
    <SectionPush title={t('settings.sectionAppearance')} back={t('action.back')} onBack={() => store.push(null)}>
      <div className="group">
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
        <div className="setting-block">
          <div className="setting-block__title">{t('settings.accent')}</div>
          <div className="accent-row" role="radiogroup" aria-label={t('settings.accent')}>
            {ACCENT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={settings.accentColor === c}
                aria-label={t(`accent.${c}`)}
                title={t(`accent.${c}`)}
                className="accent-swatch"
                data-swatch={c}
                onClick={() => patch({ accentColor: c })}
              >
                <span className="accent-swatch__dot" />
              </button>
            ))}
          </div>
          <div className="accent-name">{t(`accent.${settings.accentColor}`)}</div>
          <div className="setting-block__hint">{t('settings.accentHint')}</div>
        </div>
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
    </SectionPush>
  );
}

/* ---------- Приложение (desktop only) ---------- */

export function SettingsApp() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const patch = usePatch();

  return (
    <SectionPush title={t('settings.sectionApp')} back={t('action.back')} onBack={() => store.push(null)}>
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
    </SectionPush>
  );
}

/* ---------- Данные и диагностика ---------- */

export function SettingsData() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const patch = usePatch();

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
    <SectionPush title={t('settings.sectionData')} back={t('action.back')} onBack={() => store.push(null)}>
      <div className="group">
        <div className="row-tap">
          <div className="row-tap__label">
            {t('settings.sendErrorReports')}
            <div className="row-tap__hint">{t('settings.sendErrorReportsHint')}</div>
          </div>
          <Switch
            checked={settings.sendErrorReports}
            onChange={(v) => patch({ sendErrorReports: v })}
            label={t('settings.sendErrorReports')}
          />
        </div>
      </div>

      <div className="group" style={{ marginTop: 12 }}>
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
      </div>

      <div className="group" style={{ marginTop: 12 }}>
        <button type="button" className="row-tap" onClick={() => store.push('logs')}>
          <Icon name="list" size={18} className="dim" />
          <div className="row-tap__label">
            {t('settings.logs')}
            <div className="row-tap__hint">{t('settings.logsHint')}</div>
          </div>
          <Icon name="chevron-right" size={17} className="row-tap__chev" />
        </button>
        {appInfo.dataDir && (
          <div className="row-tap">
            <div className="row-tap__label" style={{ minWidth: 0 }}>
              {t('settings.dataDir')}
              <div className="row-tap__hint ellipsis t-num" title={appInfo.dataDir}>
                {appInfo.dataDir}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="group" style={{ marginTop: 12 }}>
        <button type="button" className="row-tap" onClick={onReset}>
          <Icon name="refresh" size={18} className="dim" />
          <div className="row-tap__label" style={{ color: 'var(--danger)' }}>
            {t('settings.resetSettings')}
          </div>
        </button>
      </div>
    </SectionPush>
  );
}

/* ---------- О программе ---------- */

export function SettingsAbout() {
  const { t } = useI18n();
  const appInfo = useStore((s) => s.appInfo);
  const tunnel = useStore((s) => s.tunnel);
  const updateInfo = useStore((s) => s.updateInfo);
  const settings = useStore((s) => s.settings);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  // Purely decorative demo of the connect orb: starts on, toggles locally, affects nothing else.
  const [orbOn, setOrbOn] = useState(true);
  const idleFace: OrbLabel = { kind: 'text', text: ':\\', size: 380 };
  const activeFace: OrbLabel = { kind: 'text', text: ':D', size: 380 };

  const installUpdate = async (info: UpdateInfo) => {
    if (!info.assetUrl) {
      if (info.url) void store.command({ type: 'openExternal', url: info.url });
      return;
    }
    store.toast(t('update.downloading'));
    const res = await store.command({ type: 'installUpdate', url: info.assetUrl });
    if (!res.ok) store.toast(t('update.downloadFailed', { err: res.error ?? 'error' }), 'error');
    else if ((res.data as { manualInstall?: boolean } | undefined)?.manualInstall) store.toast(t('update.dmgOpened'));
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
    // Android: one tap downloads the APK, asks for install permission if needed and opens the system installer.
    if (isAndroid()) {
      void installUpdate(info);
      return;
    }
    store.askConfirm({
      message: t('update.available', { version: info.latest }),
      confirmLabel: t('update.install'),
      cancelLabel: t('action.cancel'),
      onConfirm: () => void installUpdate(info),
    });
  };

  return (
    <SectionPush title={t('settings.sectionAbout')} back={t('action.back')} onBack={() => store.push(null)}>
      <div className="about-orb-wrap">
        <button
          type="button"
          className="about-orb"
          data-orb={orbOn ? 'active' : 'idle'}
          data-accent={settings.accentColor}
          aria-pressed={orbOn}
          aria-label={orbOn ? 'Dizo :D' : 'Dizo :\\'}
          onClick={() => setOrbOn((v) => !v)}
        >
          <OrbSphere accent={settings.accentColor} active={false} />
          <OrbSphere accent={settings.accentColor} active />
          <OrbLabelCanvas label={idleFace} layer="idle" />
          <OrbLabelCanvas label={activeFace} layer="active" />
        </button>
      </div>
      <div className="group">
        <div className="row-tap">
          <div className="row-tap__label">{t('settings.version')}</div>
          <div className="row-tap__value t-num">{appInfo.version}</div>
        </div>
        <div className="row-tap">
          <div className="row-tap__label">{t('settings.core')}</div>
          <div className="row-tap__value t-num">{tunnel?.coreVersion ?? appInfo.coreVersion ?? '—'}</div>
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
      </div>

      <div className="group" style={{ marginTop: 12 }}>
        <button
          type="button"
          className="row-tap"
          onClick={() => void store.command({ type: 'openExternal', url: GITHUB_URL })}
        >
          <Icon name="link" size={18} className="dim" />
          <div className="row-tap__label">
            {t('settings.github')}
            <div className="row-tap__hint">{t('settings.githubHint')}</div>
          </div>
          <Icon name="chevron-right" size={17} className="row-tap__chev" />
        </button>
        <div className="row-tap">
          <div className="row-tap__label">{t('settings.license')}</div>
          <div className="row-tap__value">MIT</div>
        </div>
      </div>

      <div className="settings__footer"><span>Dizo</span><span>sing-box</span><span>MIT</span></div>
    </SectionPush>
  );
}
