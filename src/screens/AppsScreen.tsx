import { useState } from 'react';
import { Icon } from '../components/Icon';
import { Segmented, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { store, useStore } from '../state/store';
import {
  cleanProcessName,
  normalizeAppRules,
  type AppRule,
  type AppRuleTarget,
} from '@shared/types';

const APP_TARGETS: AppRuleTarget[] = ['proxy', 'direct', 'block'];

export function AppsScreen() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const [newProcess, setNewProcess] = useState('');
  const [newTarget, setNewTarget] = useState<AppRuleTarget>('proxy');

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

  return (
    <div className="push screen-enter settings-push">
      <div className="push__bar">
        <button type="button" className="push__back" onClick={() => store.push('settings-routing')}>
          <Icon name="chevron-left" size={20} stroke={2} />
          <span>{t('settings.sectionRouting')}</span>
        </button>
        <div className="push__title">{t('apps.title')}</div>
        <div className="push__actions" style={{ width: 44 }} />
      </div>
      <div className="push__scroll">
        <div className="settings__inner">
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
              <div className={`rule-row rule-row--toggle${rule.enabled ? '' : ' rule-row--off'}`} key={rule.id}>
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
        </div>
      </div>
    </div>
  );
}
