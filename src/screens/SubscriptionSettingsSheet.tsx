import { useEffect, useState } from 'react';
import type { Subscription, UaPreset } from '@shared/types';
import { Icon } from '../components/Icon';
import { Sheet, usePresence } from '../components/overlays';
import { PasteButton } from '../components/PasteButton';
import { Spinner, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { errorText } from '../lib/errors';
import { store } from '../state/store';

/** Edit an existing subscription (name, link, request headers, auto-update). */
export function SubscriptionSettingsSheet({ sub, onClose }: { sub: Subscription | null; onClose: () => void }) {
  const { t } = useI18n();
  const open = !!sub;
  const { mounted, closing } = usePresence(open, 290);
  const [shown, setShown] = useState<Subscription | null>(sub);
  useEffect(() => {
    if (sub) setShown(sub);
  }, [sub]);
  if (!mounted || !shown) return null;
  return (
    <Sheet title={t('servers.subSettings')} onClose={onClose} wide closing={closing}>
      <SubSettingsForm key={shown.id} sub={shown} onClose={onClose} />
    </Sheet>
  );
}

function SubSettingsForm({ sub, onClose }: { sub: Subscription; onClose: () => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState(sub.url);
  const [name, setName] = useState(sub.name);
  const [preset, setPreset] = useState<UaPreset>(sub.userAgentPreset);
  const [customUa, setCustomUa] = useState(sub.customUserAgent ?? '');
  const [hwid, setHwid] = useState(sub.sendHwid);
  const [allowHttp, setAllowHttp] = useState(sub.allowInsecureHttp);
  const [autoUpdate, setAutoUpdate] = useState(sub.autoUpdate);
  const [intervalH, setIntervalH] = useState(String(Math.max(1, Math.round(sub.updateIntervalMin / 60))));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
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
      type: 'editSubscription',
      subscriptionId: sub.id,
      patch: {
        url: u,
        name: name.trim() || sub.name,
        userAgentPreset: preset,
        customUserAgent: preset === 'custom' ? customUa.trim() || null : null,
        sendHwid: hwid,
        allowInsecureHttp: allowHttp,
        autoUpdate,
        updateIntervalMin: Math.max(1, Math.min(336, parseInt(intervalH, 10) || 24)) * 60,
      },
    });
    setBusy(false);
    if (!res.ok) {
      setError(errorText(t, res.error ?? ''));
      return;
    }
    store.toast(t('toast.subSaved'));
    onClose();
  };

  return (
    <div className="form">
      <div className="field">
        <label className="field__label" htmlFor="sub-edit-url">
          {t('add.subUrl')}
        </label>
        <div className="field__box">
          <Icon name="link" size={17} className="dim3" />
          <input id="sub-edit-url" type="url" inputMode="url" spellCheck={false} autoComplete="off" placeholder={t('add.subUrlPh')} value={url} onChange={(e) => setUrl(e.target.value)} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setUrl(v.trim())} />
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="sub-edit-name">
          {t('add.subName')}
        </label>
        <div className="field__box">
          <input id="sub-edit-name" type="text" placeholder={t('add.subNamePh')} value={name} onChange={(e) => setName(e.target.value)} />
          <PasteButton label={t('action.paste')} onPaste={(v) => setName(v.trim())} />
        </div>
      </div>

      <div className="form__advanced">
        <div className="form__group">
          <div className="form__group-title">{t('add.advRequest')}</div>
          <div className="field">
            <label className="field__label" htmlFor="sub-edit-ua">
              {t('add.uaPreset')}
            </label>
            <div className="field__box field__box--select">
              <select id="sub-edit-ua" value={preset} onChange={(e) => setPreset(e.target.value as UaPreset)}>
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
              <label className="field__label" htmlFor="sub-edit-ua-custom">
                {t('add.uaCustom')}
              </label>
              <div className="field__box">
                <input id="sub-edit-ua-custom" type="text" spellCheck={false} value={customUa} onChange={(e) => setCustomUa(e.target.value)} placeholder="MyClient/1.0" />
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
              <label className="field__label" htmlFor="sub-edit-int">
                {t('add.interval')}
              </label>
              <div className="field__box">
                <input id="sub-edit-int" type="number" min={1} max={336} value={intervalH} onChange={(e) => setIntervalH(e.target.value)} />
              </div>
            </div>
          )}
        </div>
      </div>

      {error && <div className="field__error">{error}</div>}
      <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void submit()}>
        {busy ? (
          <>
            <Spinner small /> {t('servers.saving')}
          </>
        ) : (
          t('action.save')
        )}
      </button>
    </div>
  );
}
