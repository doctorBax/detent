import { useState } from 'react';
import { Icon } from '../components/Icon';
import { RoutingModeMenu } from '../components/RoutingModeMenu';
import { Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { applyRoutingMode } from '../lib/tunPrompt';
import { store, useStore } from '../state/store';
import type { RoutingMode, RuleToggleKey, RuleView } from '@shared/types';

export function RulesScreen() {
  const { t } = useI18n();
  const rules = useStore((s) => s.rules);
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const [modeMenu, setModeMenu] = useState<{ x: number; y: number } | null>(null);

  const onPickMode = (mode: RoutingMode) => {
    applyRoutingMode(mode, settings, appInfo, t);
  };
  const toggleRule = (key: RuleToggleKey, value: boolean) => {
    void store.command({
      type: 'updateSettings',
      patch: { rulesConfig: { ...settings.rulesConfig, [key]: value } },
    });
  };

  const targetLabel = (target: string) => {
    if (target === 'direct') return t('rules.direct');
    if (target === 'block') return t('rules.block');
    if (target === 'proxy') return t('rules.proxy');
    return target;
  };

  // Rules are described by the same builder that feeds the sing-box config; localize by stable id.
  const loc = (key: string, fallback: string): string => {
    const s = t(key as never);
    return s && s !== key ? s : fallback;
  };
  const ruleTitle = (id: string, fallback: string) => loc(`rules.r.${id}.title`, fallback);
  const ruleDetail = (r: RuleView) => {
    if (r.kind === 'app') return t('apps.byProcess');
    if (r.id === 'final') {
      if (r.detail === 'весь трафик через туннель') return t('rules.r.final.detailAll');
      if (r.detail.startsWith('напрямую')) return t('rules.finalDirect');
    }
    if (r.id.startsWith('sub-')) return r.detail;
    return loc(`rules.r.${r.id}.detail`, r.detail);
  };
  const modeLabel = loc(`rules.mode_${rules.mode}`, rules.modeLabel);
  const dnsLine = (d: string, i: number) => (i === 0 ? t('rules.dnsLocal') : i === 1 ? t('rules.dnsRemote') : d);
  const mainRules = rules.rules;

  return (
    <div className="push screen-enter">
      <div className="push__bar">
        <button type="button" className="push__back" onClick={() => store.push('settings-routing')}>
          <Icon name="chevron-left" size={20} stroke={2} />
          <span>{t('settings.sectionRouting')}</span>
        </button>
        <div className="push__title">{t('rules.title')}</div>
        <div className="push__actions" style={{ width: 44 }} />
      </div>
      <div className="push__scroll">
        <div className="rules-wrap">
          <button
            type="button"
            className="card rules-mode rules-mode--tap"
            aria-haspopup="menu"
            aria-expanded={!!modeMenu}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setModeMenu({ x: r.right, y: r.bottom + 6 });
            }}
          >
            <span className="rules-mode__label">{t('rules.mode')}</span>
            <span className="rules-mode__value">
              {modeLabel}
              <Icon name="chevron-down" size={15} className="dim" stroke={2} />
            </span>
          </button>
          {modeMenu && (
            <RoutingModeMenu
              x={modeMenu.x}
              y={modeMenu.y}
              align="end"
              value={rules.mode}
              onPick={onPickMode}
              onClose={() => setModeMenu(null)}
            />
          )}

          <div className="section-title" style={{ padding: 0, margin: '20px 0 8px' }}>
            {t('rules.routing')}
          </div>
          {rules.mode === 'rules' && <div className="rules-hint">{t('rules.toggleHint')}</div>}
          {mainRules.length === 0 ? (
            <div className="stats-empty-line">{t('rules.empty')}</div>
          ) : (
            <div className="card rules-list">
              {mainRules.map((r, i) => {
                const toggleKey = rules.mode === 'rules' ? r.toggleKey : undefined;
                const off = !!toggleKey && r.enabled === false;
                return (
                  <div
                    className={`rule-row${toggleKey ? ' rule-row--toggle' : ''}${off ? ' rule-row--off' : ''}`}
                    key={r.id}
                  >
                    <span className="rule-row__num t-num">{String(i + 1).padStart(2, '0')}</span>
                    <div className="rule-row__text">
                      <div className="rule-row__title">{ruleTitle(r.id, r.title)}</div>
                      <div className="rule-row__detail ellipsis t-num">{ruleDetail(r)}</div>
                    </div>
                    <span className="rule-target" data-target={r.target} data-final={r.kind === 'final' || undefined}>
                      <Icon name={r.target === 'direct' ? 'arrow-right' : r.target === 'block' ? 'close' : 'shield'} size={11} stroke={2.2} />
                      {targetLabel(r.target)}
                    </span>
                    {toggleKey && (
                      <Switch
                        checked={r.enabled !== false}
                        onChange={(v) => toggleRule(toggleKey, v)}
                        label={ruleTitle(r.id, r.title)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="section-title" style={{ padding: 0, margin: '20px 0 8px' }}>
            {t('rules.dns')}
          </div>
          <div className="card rules-list">
            {rules.dns.map((d, i) => (
              <div className="rule-row rule-row--plain" key={i}>
                <span className="rule-row__num t-num">{String(i + 1).padStart(2, '0')}</span>
                <div className="rule-row__text">
                  <div className="rule-row__detail" style={{ marginTop: 0 }}>
                    {dnsLine(d, i)}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {rules.ruleSets.length > 0 && (
            <>
              <div className="section-title" style={{ padding: 0, margin: '20px 0 8px' }}>
                {t('rules.ruleSets')}
              </div>
              <div className="card rules-list">
                {rules.ruleSets.map((rs) => (
                  <div className="rule-row rule-row--plain" key={rs.tag}>
                    <div className="rule-row__text">
                      <div className="rule-row__title">{rs.tag}</div>
                      <div className="rule-row__detail ellipsis t-num" title={rs.url}>
                        {rs.url}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
