import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import { Sheet, usePresence } from '../components/overlays';
import { Segmented, Spinner, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { isAndroid } from '../lib/platform';
import { store, useStore } from '../state/store';
import { normalizeAppRules, type AppChoice, type AppRule, type AppRuleTarget } from '@shared/types';

function AppIcon({ icon }: { icon?: string | null }) {
  return icon ? (
    <img className="app-icon" src={icon} alt="" width={32} height={32} draggable={false} />
  ) : (
    <span className="app-icon app-icon--fallback" aria-hidden="true">
      <Icon name="list" size={16} />
    </span>
  );
}

export function AppsScreen() {
  const { t } = useI18n();
  const settings = useStore((s) => s.settings);
  const android = isAndroid();
  const targets: AppRuleTarget[] = android ? ['direct', 'block'] : ['proxy', 'direct', 'block'];
  const [newTarget, setNewTarget] = useState<AppRuleTarget>(android ? 'direct' : 'proxy');
  const [pickerOpen, setPickerOpen] = useState(false);
  const { mounted: pickerMounted, closing: pickerClosing } = usePresence(pickerOpen, 290);
  const [choices, setChoices] = useState<AppChoice[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');

  const loadChoices = async () => {
    setLoading(true);
    const res = await store.command({ type: 'listAppChoices' });
    setLoading(false);
    if (res.ok) setChoices(Array.isArray(res.data) ? (res.data as AppChoice[]) : []);
  };

  // Preload choices quietly so existing rules get their app/process icons and Android labels.
  useEffect(() => {
    let alive = true;
    void store.command({ type: 'listAppChoices' }).then((res) => {
      if (alive && res.ok && Array.isArray(res.data)) setChoices(res.data as AppChoice[]);
    });
    return () => {
      alive = false;
    };
  }, []);

  const choiceMap = useMemo(() => {
    const map = new Map<string, AppChoice>();
    for (const c of choices ?? []) map.set(c.name.toLowerCase(), c);
    return map;
  }, [choices]);

  const filtered = useMemo(() => {
    const list = choices ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => c.name.toLowerCase().includes(q) || (c.label ?? '').toLowerCase().includes(q));
  }, [choices, query]);

  const saveAppRules = (list: AppRule[]) => {
    void store.command({ type: 'updateSettings', patch: { appRules: normalizeAppRules(list) } });
  };
  const openPicker = () => {
    setQuery('');
    setPickerOpen(true);
    void loadChoices();
  };
  const addChoice = (choice: AppChoice) => {
    const process = android ? choice.name.trim() : choice.name.trim();
    if (!process) return;
    setPickerOpen(false);
    if (settings.appRules.some((r) => r.process.toLowerCase() === process.toLowerCase())) {
      store.toast(t('apps.exists'));
      return;
    }
    const id = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const label = android ? choice.label || process : choice.label || null;
    saveAppRules([
      { id, process, target: newTarget, enabled: true, ...(label ? { label } : {}), ...(choice.icon ? { icon: choice.icon } : {}) },
      ...settings.appRules,
    ]);
  };
  const pickFile = async () => {
    const res = await store.command({ type: 'pickExecutable' });
    if (res.ok && res.data) addChoice(res.data as AppChoice);
  };
  const cycleTarget = (rule: AppRule) => {
    const i = targets.indexOf(rule.target);
    const target = targets[(i + 1) % targets.length];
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
  const ruleLabel = (rule: AppRule) => {
    if (android) return rule.label || choiceMap.get(rule.process.toLowerCase())?.label || rule.process;
    return rule.process;
  };
  const ruleIcon = (rule: AppRule) => rule.icon || choiceMap.get(rule.process.toLowerCase())?.icon || null;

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
          <div className="rules-hint">{android ? t('apps.hintAndroid') : t('apps.hint')}</div>
          <div className="card rules-list">
            <div className="app-add">
              <Segmented<AppRuleTarget>
                value={newTarget}
                onChange={setNewTarget}
                options={targets.map((value) => ({
                  value,
                  label: value === 'proxy' ? t('apps.t.proxy') : value === 'direct' ? t('apps.t.direct') : t('apps.t.block'),
                }))}
                ariaLabel={t('apps.title')}
              />
              {android ? (
                <button type="button" className="btn btn--primary btn--sm btn--block" onClick={openPicker}>
                  <Icon name="list" size={16} />
                  {t('apps.pickApp')}
                </button>
              ) : (
                <div className="app-add__row">
                  <button type="button" className="btn btn--primary btn--sm" onClick={openPicker}>
                    <Icon name="list" size={16} />
                    {t('apps.pickProcess')}
                  </button>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => void pickFile()}>
                    <Icon name="file" size={16} />
                    {t('apps.pickFile')}
                  </button>
                </div>
              )}
            </div>
            {settings.appRules.map((rule) => (
              <div className={`rule-row rule-row--toggle${rule.enabled ? '' : ' rule-row--off'}`} key={rule.id}>
                <AppIcon icon={ruleIcon(rule)} />
                <div className="rule-row__text">
                  <div className="rule-row__title ellipsis">{ruleLabel(rule)}</div>
                  <div className="rule-row__detail">{android ? t('apps.byApp') : t('apps.byProcess')}</div>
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
                  label={t('apps.toggleLabel', { name: ruleLabel(rule) })}
                />
                <button
                  type="button"
                  className="icon-btn app-del"
                  aria-label={t('apps.deleteLabel', { name: ruleLabel(rule) })}
                  onClick={() => removeRule(rule.id)}
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {pickerMounted && (
        <Sheet
          title={android ? t('apps.pickerAppTitle') : t('apps.pickerProcessTitle')}
          onClose={() => setPickerOpen(false)}
          closing={pickerClosing}
        >
          <div className="field">
            <div className="field__box">
              <input
                type="search"
                value={query}
                placeholder={android ? t('apps.searchApp') : t('apps.searchProcess')}
                aria-label={android ? t('apps.searchApp') : t('apps.searchProcess')}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          {loading && !choices ? (
            <div className="stats-empty-line app-picker-empty">
              <Spinner small /> {t('apps.loadingChoices')}
            </div>
          ) : filtered.length === 0 ? (
            <div className="stats-empty-line app-picker-empty">{choices && choices.length ? t('apps.pickEmpty') : t('apps.noChoices')}</div>
          ) : (
            <div className="app-choice-list">
              {filtered.map((c) => (
                <button type="button" className="app-choice" key={c.id} onClick={() => addChoice(c)}>
                  <AppIcon icon={c.icon} />
                  <span className="app-choice__label">{android ? c.label || c.name : c.name}</span>
                </button>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
