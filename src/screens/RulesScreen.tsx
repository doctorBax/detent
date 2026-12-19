import { useState } from 'react';
import { Icon } from '../components/Icon';
import { RoutingModeMenu } from '../components/RoutingModeMenu';
import { Segmented, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { isAndroid } from '../lib/platform';
import { applyRoutingMode } from '../lib/tunPrompt';
import { store, useStore } from '../state/store';
import {
  cleanProcessName,
  normalizeAppRules,
  type AppRule,
  type AppRuleTarget,
  type RoutingMode,
  type RuleToggleKey,
  type RuleView,
} from '@shared/types';

const APP_TARGETS: AppRuleTarget[] = ['proxy', 'direct', 'block'];

export function RulesScreen() {
  const { t } = useI18n();
  const rules = useStore((s) => s.rules);
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const android = isAndroid();
  const [modeMenu, setModeMenu] = useState<{ x: number; y: number } | null>(null);
  const [newProcess, setNewProcess] = useState('');
  const [newTarget, setNewTarget] = useState<AppRuleTarget>('proxy');

  const onPickMode = (mode: RoutingMode) => {
    applyRoutingMode(mode, settings, appInfo, t);
  };
  const toggleRule = (key: RuleToggleKey, value: boolean) => {
    void store.command({
      type: 'updateSettings',
      patch: { rulesConfig: { ...settings.rulesConfig, [key]: value } },
    });
  };

  const saveAppRules = (list: AppRule[]) => {
    void store.command({ type: 'updateSettings', patch: { appRules: normalizeAppRules(list) } });
  };
  const addAppRule = () => {
    const process = cleanProcessName(newProcess);
    if (!process) return;
    if (settings.appRules.some((r) => r.process.toLowerCase() === process.toLowerCase())) {
      store.toast(t('apps.exists'));
      return;
    }
    const id = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    saveAppRules([{ id, process, target: newTarget, enabled: true }, ...settings.appRules]);
    setNewProcess('');
  };
  const cycleTarget = (rule: AppRule) => {
    const i = APP_TARGETS.indexOf(rule.target);
    const target = APP_TARGETS[(i + 1) % APP_TARGETS.length];
    saveAppRules(settings.appRules.map((r) => (r.id === rule.id ? { ...r, target } : r)));
  };
  const updateRule = (id: string, patch: Partial<AppRule>) => {
    saveAppRules(settings.appRules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };
  const removeRule = (id: string) => {
    saveAppRules(settings.appRules.filter((r) => r.id !== id));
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
  const mainRules = rules.rules.filter((r) => r.kind !== 'app');

  return (
    <div className="push screen-enter">
      <div className="push__bar">
        <button type="button" className="push__back" onClick={() => store.push(null)}>
          <Icon name="chevron-left" size={20} stroke={2} />
          <span>{t('tab.settings')}</span>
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

          {!android && (
            <>
              <div className="section-title" style={{ padding: 0, margin: '20px 0 8px' }}>
                {t('apps.title')}
              </div>
              <div className="rules-hint">{t('apps.hint')}</div>
              <div className="card rules-list">
                <div className="app-add">
                  <div className="field__box">
                    <input
                      value={newProcess}
                      placeholder={t('apps.placeholder')}
                      aria-label={t('apps.placeholder')}
                      onChange={(e) => setNewProcess(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addAppRule();
                        }
                      }}
                    />
                  </div>
                  <Segmented<AppRuleTarget>
                    value={newTarget}
                    onChange={setNewTarget}
                    options={[
                      { value: 'proxy', label: t('apps.t.proxy') },
                      { value: 'direct', label: t('apps.t.direct') },
                      { value: 'block', label: t('apps.t.block') },
                    ]}
                    ariaLabel={t('apps.title')}
                  />
                  <button
                    type="button"
                    className="btn btn--primary btn--sm btn--block"
                    disabled={!newProcess.trim()}
                    onClick={addAppRule}
                  >
                    {t('action.add')}
                  </button>
                </div>
                {settings.appRules.map((rule) => (
                  <div
                    className={`rule-row rule-row--toggle${rule.enabled ? '' : ' rule-row--off'}`}
                    key={rule.id}
                  >
                    <div className="rule-row__text">
                      <div className="rule-row__title">{rule.process}</div>
                      <div className="rule-row__detail">{t('apps.byProcess')}</div>
                    </div>
                    <button
                      type="button"
                      className="rule-target rule-target--btn"
                      data-target={rule.target}
                      title={t('apps.targetHint')}
                      onClick={() => cycleTarget(rule)}
                    >
                      <Icon name={rule.target === 'direct' ? 'arrow-right' : rule.target === 'block' ? 'close' : 'shield'} size={11} stroke={2.2} />
                      {targetLabel(rule.target)}
                    </button>
                    <Switch
                      checked={rule.enabled}
                      onChange={(v) => updateRule(rule.id, { enabled: v })}
                      label={t('apps.toggleLabel', { name: rule.process })}
                    />
                    <button
                      type="button"
                      className="icon-btn app-del"
                      aria-label={t('apps.deleteLabel', { name: rule.process })}
                      onClick={() => removeRule(rule.id)}
                    >
                      <Icon name="trash" size={16} />
                    </button>
                  </div>
                ))}
              </div>
            </>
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
