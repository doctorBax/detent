import { Icon, type IconName } from '../components/Icon';
import { routingModeLabel } from '../components/RoutingModeMenu';
import { useI18n } from '../i18n';
import { isAndroid } from '../lib/platform';
import { store, useStore } from '../state/store';
import type { Pushed } from '../state/store';
import { themeLabel } from './SettingsSections';

interface NavRow {
  push: Pushed;
  icon: IconName;
  label: string;
  value?: string;
  badge?: string;
}

export function SettingsScreen() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const updateInfo = useStore((s) => s.updateInfo);
  // Android has no Electron proxy/tray/autostart: the "Application" section is desktop-only.
  const android = isAndroid();

  const modeLabel = settings.connectionMode === 'tun' ? t('settings.modeTun') : t('settings.modeProxy');
  const lookValue = `${themeLabel(t, settings.theme)}, ${t(`accent.${settings.accentColor}`)}`;
  const appValue = `${t('settings.autostartShort')}: ${settings.autoStart ? t('settings.on') : t('settings.off')}`;

  const groups: NavRow[][] = [
    [
      { push: 'settings-connection', icon: 'power', label: t('settings.sectionConnection'), value: modeLabel },
      { push: 'settings-routing', icon: 'shield', label: t('settings.sectionRouting'), value: routingModeLabel(t, settings.routingMode) },
    ],
    [
      { push: 'settings-appearance', icon: 'eye', label: t('settings.sectionAppearance'), value: lookValue },
      ...(!android ? [{ push: 'settings-app' as Pushed, icon: 'gear' as IconName, label: t('settings.sectionApp'), value: appValue }] : []),
    ],
    [
      { push: 'settings-data', icon: 'list', label: t('settings.sectionData') },
      {
        push: 'settings-about',
        icon: 'info',
        label: t('settings.sectionAbout'),
        value: appInfo.version,
        badge: updateInfo?.available ? updateInfo.latest : undefined,
      },
    ],
  ];

  return (
    <div className="settings tab-enter">
      <div className="settings__scroll">
        <div className="settings__inner">
          <h1 className="t-large settings__title">{t('settings.title')}</h1>
          {groups.map((rows, gi) => (
            <div className="group" key={gi}>
              {rows.map((row) => (
                <button type="button" className="row-tap" key={row.push} onClick={() => store.push(row.push)}>
                  <Icon name={row.icon} size={18} className="dim" />
                  <div className="row-tap__label">{row.label}</div>
                  {row.value && <div className="row-tap__value t-num">{row.value}</div>}
                  {row.badge && <span className="update-badge">{row.badge}</span>}
                  <Icon name="chevron-right" size={17} className="row-tap__chev" />
                </button>
              ))}
            </div>
          ))}
          <div className="settings__footer"><span>Detent</span><span>sing-box</span><span>MIT</span></div>
        </div>
      </div>
    </div>
  );
}
