import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ImportResult, UaPreset } from '@shared/types';
import { Icon } from '../components/Icon';
import { Sheet, usePresence } from '../components/overlays';
import { PasteButton } from '../components/PasteButton';
import { Segmented, Spinner, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { errorText } from '../lib/errors';
import { isAndroid } from '../lib/platform';
import { store, useStore } from '../state/store';

type Tab = 'sub' | 'links' | 'file' | 'manual';

const TAB_HINTS: Record<Tab, 'add.hintSub' | 'add.hintLinks' | 'add.hintFile' | 'add.hintManual'> = {
  sub: 'add.hintSub',
  links: 'add.hintLinks',
  file: 'add.hintFile',
  manual: 'add.hintManual',
};

export function AddServerSheet() {
  const { t } = useI18n();
  const open = useStore((s) => s.addOpen);
  const rawTab = useStore((s) => s.addTab);
  const { mounted, closing } = usePresence(open, 290);
  const panelRef = useRef<HTMLDivElement>(null);
  const [fromHeight, setFromHeight] = useState<number | null>(null);
  // Android has no native file picker wired: keep the same sheet without the "File" tab.
  const android = isAndroid();
  const tab: Tab = android && rawTab === 'file' ? 'links' : rawTab;

  // Animate the panel height between tabs so the bottom-anchored sheet glides instead of jumping.
  useLayoutEffect(() => {
    if (fromHeight == null) return;
    const el = panelRef.current;
    if (!el) {
      setFromHeight(null);
      return;
    }
    const to = el.offsetHeight;
    if (Math.abs(to - fromHeight) < 2) {
      setFromHeight(null);
      return;
    }
    el.style.transition = 'none';
    el.style.height = `${fromHeight}px`;
    void el.offsetHeight;
    el.style.transition = 'height 300ms var(--ease-ios)';
    el.style.height = `${to}px`;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.style.height = '';
      el.style.transition = '';
      setFromHeight(null);
    };
    const onEnd = (e: TransitionEvent) => {
      if (e.target === el && e.propertyName === 'height') finish();
    };
    el.addEventListener('transitionend', onEnd);
    const timer = window.setTimeout(finish, 360);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener('transitionend', onEnd);
      el.style.height = '';
      el.style.transition = '';
    };
  }, [tab, fromHeight]);

  if (!mounted) return null;
  const tabs: { value: Tab; label: string }[] = [
    { value: 'sub', label: t('add.tabSub') },
    { value: 'links', label: t('add.tabLinks') },
    ...(android ? [] : [{ value: 'file' as const, label: t('add.tabFile') }]),
    { value: 'manual', label: t('add.tabManual') },
  ];
  const pickTab = (v: Tab) => {
    if (v === tab) return;
    const h = panelRef.current?.offsetHeight;
    if (h) setFromHeight(h);
    store.setAddTab(v);
  };
  return (
    <Sheet title={t('add.title')} onClose={() => store.closeAdd()} wide closing={closing}>
      <Segmented<Tab> value={tab} onChange={pickTab} options={tabs} ariaLabel={t('add.title')} />
      <div className="add-panel" ref={panelRef}>
        <div className="add-panel__inner" key={tab}>
          <p className="add-hint">{t(TAB_HINTS[tab])}</p>
          {tab === 'sub' && <SubForm />}
          {tab === 'links' && <LinksForm />}
          {tab === 'file' && <FileForm />}
          {tab === 'manual' && <ManualForm />}
        </div>
      </div>
    </Sheet>
  );
}

function resultToast(res: { ok: boolean; error?: string; data?: unknown }, t: ReturnType<typeof useI18n>['t'], done: () => void) {
  if (!res.ok) {
    if (res.error === 'cancelled') return;
    store.toast(errorText(t, res.error), 'error');
    return;
  }
  const data = (res.data ?? {}) as Partial<ImportResult>;
  const added = data.added ?? 0;
  if (added <= 0) {
    if ((data.skipped ?? 0) > 0) store.toast(t('add.resultAllSkipped'));
    else store.toast(t('add.resultNone'), 'error');
    return;
  }
  let msg = t('add.resultAdded', { n: added });
  if (data.skipped) msg += `, ${t('add.resultSkipped', { n: data.skipped })}`;
  store.toast(msg);
  done();
}

function SubForm() {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [preset, setPreset] = useState<UaPreset>('happ');
  const [customUa, setCustomUa] = useState('');
  const [hwid, setHwid] = useState(true);
  const [allowHttp, setAllowHttp] = useState(false);
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [interval, setIntervalH] = useState('24');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advMounted, setAdvMounted] = useState(false);

  // Keep the advanced block mounted while it collapses so its height animates smoothly.
  useEffect(() => {
    if (advanced) {
      setAdvMounted(true);
      return;
    }
    const id = window.setTimeout(() => setAdvMounted(false), 280);
    return () => window.clearTimeout(id);
  }, [advanced]);

  const submit = async () => {
    if (busy) return; // Enter twice must not add the same subscription twice
    const u = url.trim();
    if (!u) {
      setError(t('add.errorEmpty'));
      return;
    }
    if (!/^https?:\/\//i.test(u) && !/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(u)) {
      setError(t('add.errorUrl'));
      return;
    }
    setError(null);
    setBusy(true);
    const res = await store.command({
      type: 'addSubscription',
      input: {
        url: u,
        name: name.trim() || undefined,
        userAgentPreset: preset,
        customUserAgent: preset === 'custom' ? customUa.trim() || null : null,
        sendHwid: hwid,
        allowInsecureHttp: allowHttp,
        autoUpdate,
        // The field is in hours; the model stores minutes (1 h … 336 h).
        updateIntervalMin: Math.max(1, Math.min(336 * 60, (parseInt(interval, 10) || 24) * 60)),
      },
    });
    setBusy(false);
    if (!res.ok) {
      // Keep the failure visible inside the sheet (the toast disappears after a few seconds and
      // long network diagnostics are easy to miss there).
      if (res.error !== 'cancelled') setError(errorText(t, res.error));
      return;
    }
    resultToast(res, t, () => store.closeAdd());
  };

  return (
    <div className="form">
      <div className="field">
        <label className="field__label" htmlFor="sub-url">
          {t('add.subUrl')}
        </label>
        <div className="field__box">
          <Icon name="link" size={17} className="dim3" />
          <input id="sub-url" type="url" inputMode="url" spellCheck={false} autoComplete="off" placeholder={t('add.subUrlPh')} value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setUrl(v.trim())} />
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="sub-name">
          {t('add.subName')}
        </label>
        <div className="field__box">
          <input id="sub-name" type="text" placeholder={t('add.subNamePh')} value={name} onChange={(e) => setName(e.target.value)} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setName(v.trim())} />
        </div>
      </div>

      <button type="button" className="form__disclosure" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
        <span>{t('add.advanced')}</span>
        <Icon name="chevron-down" size={15} stroke={2} className={advanced ? 'form__disclosure-chev form__disclosure-chev--open' : 'form__disclosure-chev'} />
      </button>

      {advMounted && (
        <div className="form__collapse" data-state={advanced ? 'open' : 'closed'} aria-hidden={!advanced} inert={!advanced}>
          <div className="form__collapse__inner">
            <div className="form__advanced">
              <div className="form__group">
                <div className="form__group-title">{t('add.advRequest')}</div>
                <div className="field">
                  <label className="field__label" htmlFor="sub-ua">
                    {t('add.uaPreset')}
                  </label>
                  <div className="field__box field__box--select">
                    <select id="sub-ua" value={preset} onChange={(e) => setPreset(e.target.value as UaPreset)}>
                      <option value="dizo">{t('add.ua.dizo')}</option>
                      <option value="happ">{t('add.ua.happ')}</option>
                      <option value="incy">{t('add.ua.incy')}</option>
                      <option value="v2rayn">{t('add.ua.v2rayn')}</option>
                      <option value="clash">{t('add.ua.clash')}</option>
                      <option value="custom">{t('add.ua.custom')}</option>
                    </select>
                    <Icon name="chevron-down" size={15} stroke={2} className="dim3" />
                  </div>
                </div>
                {preset === 'custom' && (
                  <div className="field">
                    <label className="field__label" htmlFor="sub-ua-custom">
                      {t('add.uaCustom')}
                    </label>
                    <div className="field__box">
                      <input id="sub-ua-custom" type="text" spellCheck={false} value={customUa} onChange={(e) => setCustomUa(e.target.value)} placeholder="MyClient/1.0" />
                    </div>
                  </div>
                )}
                <div className="row row--between form__switch-row">
                  <div className="grow">
                    <div className="form__switch-title">{t('add.sendHwid')}</div>
                    <div className="field__hint">{t('add.sendHwidHint')}</div>
                  </div>
                  <Switch checked={hwid} onChange={setHwid} label={t('add.sendHwid')} />
                </div>
                <div className="row row--between form__switch-row">
                  <div className="grow">
                    <div className="form__switch-title">{t('add.allowHttp')}</div>
                    <div className="field__hint">{t('add.allowHttpHint')}</div>
                  </div>
                  <Switch checked={allowHttp} onChange={setAllowHttp} label={t('add.allowHttp')} />
                </div>
              </div>
              <div className="form__group">
                <div className="form__group-title">{t('add.advUpdate')}</div>
                <div className="row row--between form__switch-row">
                  <div className="grow">
                    <div className="form__switch-title">{t('add.autoUpdate')}</div>
                  </div>
                  <Switch checked={autoUpdate} onChange={setAutoUpdate} label={t('add.autoUpdate')} />
                </div>
                {autoUpdate && (
                  <div className="field">
                    <label className="field__label" htmlFor="sub-int">
                      {t('add.interval')}
                    </label>
                    <div className="field__box">
                      <input id="sub-int" type="number" min={1} max={336} value={interval} onChange={(e) => setIntervalH(e.target.value)} />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {error && <div className="field__error">{error}</div>}
      <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void submit()}>
        {busy ? (
          <>
            <Spinner small /> {t('add.submitting')}
          </>
        ) : (
          t('add.submitSub')
        )}
      </button>
    </div>
  );
}

function LinksForm() {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (busy) return;
    if (!text.trim()) {
      setError(t('add.errorEmpty'));
      return;
    }
    setError(null);
    setBusy(true);
    const res = await store.command({ type: 'importLinks', text });
    setBusy(false);
    resultToast(res, t, () => store.closeAdd());
  };
  return (
    <div className="form">
      <div className="field">
        <label className="field__label" htmlFor="links-ta">
          {t('add.linksTitle')}
        </label>
        <div className="field__box">
          <textarea id="links-ta" spellCheck={false} placeholder={t('add.linksPh')} value={text} onChange={(e) => setText(e.target.value)} rows={7} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setText(v)} />
        </div>
      </div>
      {error && <div className="field__error">{error}</div>}
      <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void submit()}>
        {busy ? <Spinner small /> : t('add.submitLinks')}
      </button>
    </div>
  );
}

function FileForm() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const choose = async () => {
    if (busy) return;
    setBusy(true);
    const res = await store.command({ type: 'importFromFile' });
    setBusy(false);
    if (!res.ok && res.error === 'cancelled') return; // dialog dismissed: not an error
    resultToast(res, t, () => store.closeAdd());
  };
  return (
    <div className="form">
      <div className="file-drop">
        <Icon name="file" size={34} stroke={1.5} className="dim3" />
        <div className="file-drop__hint">{t('add.fileHint')}</div>
        <button type="button" className="btn btn--tonal" disabled={busy} onClick={() => void choose()}>
          {busy ? <Spinner small /> : <Icon name="file" size={17} />}
          {t('add.chooseFile')}
        </button>
      </div>
    </div>
  );
}

function ManualForm() {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (busy) return;
    if (!text.trim()) {
      setError(t('add.errorEmpty'));
      return;
    }
    setError(null);
    setBusy(true);
    const res = await store.command({ type: 'addManualServer', text, name: name.trim() || undefined });
    setBusy(false);
    resultToast(res, t, () => store.closeAdd());
  };
  return (
    <div className="form">
      <div className="field">
        <label className="field__label" htmlFor="manual-ta">
          {t('add.manualTitle')}
        </label>
        <div className="field__box">
          <textarea id="manual-ta" spellCheck={false} placeholder={t('add.manualHint')} value={text} onChange={(e) => setText(e.target.value)} rows={6} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setText(v)} />
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="manual-name">
          {t('add.manualName')}
        </label>
        <div className="field__box">
          <input id="manual-name" type="text" placeholder={t('add.manualNamePh')} value={name} onChange={(e) => setName(e.target.value)} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setName(v.trim())} />
        </div>
      </div>
      {error && <div className="field__error">{error}</div>}
      <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void submit()}>
        {busy ? <Spinner small /> : t('add.submitManual')}
      </button>
    </div>
  );
}
