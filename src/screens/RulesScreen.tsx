import { useState } from 'react';
import { Icon } from '../components/Icon';
import { RoutingModeMenu } from '../components/RoutingModeMenu';
import { Segmented, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { applyRoutingMode } from '../lib/tunPrompt';
import { store, useStore } from '../state/store';
import {
  CUSTOM_RULE_KINDS,
  cleanMatcherValue,
  normalizeCustomRules,
  type CustomRouteRule,
  type RouteTarget,
  type RoutingMode,
  type RuleToggleKey,
  type RuleView,
} from '@shared/types';

const RULE_TARGETS: RouteTarget[] = ['proxy', 'direct', 'block'];

export function RulesScreen() {
  const { t } = useI18n();
  const rules = useStore((s) => s.rules);
  const settings = useStore((s) => s.settings);
  const appInfo = useStore((s) => s.appInfo);
  const [modeMenu, setModeMenu] = useState<{ x: number; y: number } | null>(null);
  const [newKind, setNewKind] = useState<CustomRouteRule['kind']>('domain-suffix');
  const [newValue, setNewValue] = useState('');
  const [newTarget, setNewTarget] = useState<RouteTarget>('direct');

  const onPickMode = (mode: RoutingMode) => {
    applyRoutingMode(mode, settings, appInfo, t);
  };
  const toggleRule = (key: RuleToggleKey, value: boolean) => {
    void store.command({
      type: 'updateSettings',
      patch: { rulesConfig: { ...settings.rulesConfig, [key]: value } },
    });
  };
  const saveCustomRules = (list: CustomRouteRule[]) => {
    void store.command({ type: 'updateSettings', patch: { customRules: normalizeCustomRules(list) } });
  };
  const cleanedValue = cleanMatcherValue(newKind, newValue);
  const addCustomRule = () => {
    if (!cleanedValue) return;
    if (settings.customRules.some((r) => r.kind === newKind && r.value.toLowerCase() === cleanedValue.toLowerCase())) {
      store.toast(t('rules.customExists'));
      return;
    }
    const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    saveCustomRules([{ id, kind: newKind, value: cleanedValue, target: newTarget, enabled: true }, ...settings.customRules]);
    setNewValue('');
  };
  const cycleCustomTarget = (rule: CustomRouteRule) => {
    const i = RULE_TARGETS.indexOf(rule.target);
    const target = RULE_TARGETS[(i + 1) % RULE_TARGETS.length];
    saveCustomRules(settings.customRules.map((r) => (r.id === rule.id ? { ...r, target } : r)));
  };
  const updateCustomRule = (id: string, patch: Partial<CustomRouteRule>) => {
    saveCustomRules(settings.customRules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };
  const removeCustomRule = (id: string) => {
    saveCustomRules(settings.customRules.filter((r) => r.id !== id));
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
  const ruleTitle = (r: RuleView) =>
    r.ruleKind ? loc(`rules.kind.${r.ruleKind}`, r.title) : loc(`rules.r.${r.id}.title`, r.title);
  const ruleDetail = (r: RuleView) => {
    if (r.kind === 'app') return t('apps.byProcess');
    if (r.id === 'final') {
      if (r.detail === 'весь трафик через туннель') return t('rules.r.final.detailAll');
      if (r.detail.startsWith('напрямую')) return t('rules.finalDirect');
    }
    if (r.id.startsWith('sub-') || r.id.startsWith('custom-')) return r.detail;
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
          <RoutingModeMenu
            menu={modeMenu}
            align="end"
            value={rules.mode}
            onPick={onPickMode}
            onClose={() => setModeMenu(null)}
          />

          <div className="section-title" style={{ padding: 0, margin: '20px 0 8px' }}>
            {t('rules.custom')}
          </div>
          <div className="rules-hint">{t('rules.customHint')}</div>
          <div className="card rules-list">
            <div className="app-add">
              <div className="field__box field__box--select">
                <select
                  aria-label={t('rules.customKindLabel')}
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as CustomRouteRule['kind'])}
                >
                  {CUSTOM_RULE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {loc(`rules.kind.${k}`, k)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field__box">
                <input
                  value={newValue}
                  placeholder={loc(`rules.ph.${newKind}`, '')}
                  aria-label={t('rules.customAddLabel')}
                  onChange={(e) => setNewValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomRule();
                    }
                  }}
                />
              </div>
              <Segmented<RouteTarget>
                value={newTarget}
                onChange={setNewTarget}
                options={[
                  { value: 'proxy', label: t('apps.t.proxy') },
                  { value: 'direct', label: t('apps.t.direct') },
                  { value: 'block', label: t('apps.t.block') },
                ]}
                ariaLabel={t('rules.customTargetLabel')}
              />
              <button
                type="button"
                className="btn btn--primary btn--sm btn--block"
                disabled={!cleanedValue}
                onClick={addCustomRule}
              >
                {t('action.add')}
              </button>
            </div>
            {settings.customRules.length === 0 ? (
              <div className="stats-empty-line" style={{ padding: '14px 16px' }}>
                {t('rules.customEmpty')}
              </div>
            ) : (
              settings.customRules.map((rule) => (
                <div className={`rule-row rule-row--toggle${rule.enabled ? '' : ' rule-row--off'}`} key={rule.id}>
                  <div className="rule-row__text">
                    <div className="rule-row__title">{loc(`rules.kind.${rule.kind}`, rule.kind)}</div>
                    <div className="rule-row__detail ellipsis t-num">{rule.value}</div>
                  </div>
                  <button
                    type="button"
                    className="rule-target rule-target--btn"
                    data-target={rule.target}
                    title={t('apps.targetHint')}
                    onClick={() => cycleCustomTarget(rule)}
                  >
                    <Icon name={rule.target === 'direct' ? 'arrow-right' : rule.target === 'block' ? 'close' : 'shield'} size={11} stroke={2.2} />
                    {targetLabel(rule.target)}
                  </button>
                  <Switch
                    checked={rule.enabled}
                    onChange={(v) => updateCustomRule(rule.id, { enabled: v })}
                    label={t('rules.customToggleLabel', { value: rule.value })}
                  />
                  <button
                    type="button"
                    className="icon-btn app-del"
                    aria-label={t('rules.customDeleteLabel', { value: rule.value })}
                    onClick={() => removeCustomRule(rule.id)}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              ))
            )}
          </div>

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
                      <div className="rule-row__title">{ruleTitle(r)}</div>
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
                        label={ruleTitle(r)}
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
