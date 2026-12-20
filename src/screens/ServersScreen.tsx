import { useEffect, useMemo, useRef, useState } from 'react';
import type { ServerProfile, Subscription } from '@shared/types';
import { Icon } from '../components/Icon';
import { MenuHost, type MenuItem } from '../components/overlays';
import { Chip, FlagTile, IconButton, Spinner } from '../components/ui';
import { useI18n } from '../i18n';
import { store, useStore } from '../state/store';
import { errorText } from '../lib/errors';
import { isAndroid } from '../lib/platform';
import {
  classNames,
  countryFromName,
  formatBytes,
  formatDate,
  formatRelative,
  pingTone,
  protocolLabel,
  splitServerTitle,
} from '../lib/format';

export type SortMode = 'default' | 'name' | 'ping' | 'last';

const SORT_KEY = 'detent.serversSort';

function loadSort(): SortMode {
  try {
    const v = localStorage.getItem(SORT_KEY);
    if (v === 'default' || v === 'name' || v === 'ping' || v === 'last') return v;
  } catch {
    /* ignore */
  }
  return 'default';
}

function sortServers(list: ServerProfile[], mode: SortMode): ServerProfile[] {
  const arr = [...list];
  switch (mode) {
    case 'name':
      arr.sort((a, b) => splitServerTitle(a.name).title.toLowerCase().localeCompare(splitServerTitle(b.name).title.toLowerCase()) || a.order - b.order);
      break;
    case 'ping':
      arr.sort((a, b) => (a.lastDelayMs ?? Number.MAX_SAFE_INTEGER) - (b.lastDelayMs ?? Number.MAX_SAFE_INTEGER) || a.order - b.order);
      break;
    case 'last':
      arr.sort((a, b) => (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1) || a.order - b.order);
      break;
    default:
      arr.sort((a, b) => a.order - b.order);
  }
  return arr;
}

function codeOf(s: ServerProfile): string | null {
  return splitServerTitle(s.name).flag ?? s.countryCode ?? countryFromName(s.name);
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  align?: 'start' | 'end';
}

export function ServersScreen() {
  const { t, lang } = useI18n();
  const servers = useStore((s) => s.servers);
  const subscriptions = useStore((s) => s.subscriptions);
  const tunnel = useStore((s) => s.tunnel);
  const progress = useStore((s) => s.pingProgress);
  const updatingSubs = useStore((s) => s.updatingSubs);
  const updatingAll = useStore((s) => s.updatingAll);
  const [sort, setSort] = useState<SortMode>(loadSort);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [sweepAt, setSweepAt] = useState<number>(0);
  const autoPinged = useRef(false);
  const now = Date.now();
  // Touch devices have no right-click: keep the ⋮ button visible on the selected row and add one
  // to the subscription header, so every desktop context-menu action stays reachable on Android.
  const android = isAndroid();

  const changeSort = (m: SortMode) => {
    setSort(m);
    try {
      localStorage.setItem(SORT_KEY, m);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (progress.running) setSweepAt(Date.now());
  }, [progress.running]);

  // Chumpy behaviour: measure never-probed servers once when the list opens.
  // The list can be mounted before any server exists (add sheet opened from the empty Home),
  // so also arm the sweep when the first servers arrive.
  useEffect(() => {
    if (autoPinged.current) return;
    if (servers.length === 0) return;
    autoPinged.current = true;
    if (servers.some((s) => !s.hidden && s.lastProbeAt == null)) {
      void store.command({ type: 'pingAll' });
    }
  }, [servers]);

  const visible = useMemo(() => servers.filter((s) => !s.hidden), [servers]);
  const hidden = useMemo(() => servers.filter((s) => s.hidden), [servers]);
  const pinned = useMemo(() => sortServers(visible.filter((s) => s.pinned), sort), [visible, sort]);

  const sections = useMemo(() => {
    const groups: { key: string; sub: Subscription | null; rows: ServerProfile[] }[] = [];
    for (const sub of subscriptions) {
      groups.push({ key: sub.id, sub, rows: sortServers(visible.filter((s) => s.subscriptionId === sub.id && !s.pinned), sort) });
    }
    const manual = visible.filter((s) => s.subscriptionId == null && !s.pinned);
    if (manual.length) groups.push({ key: 'manual', sub: null, rows: sortServers(manual, sort) });
    return groups;
  }, [subscriptions, visible, sort]);

  const selectedId = tunnel?.serverId ?? null;

  const isPingingRow = (s: ServerProfile) => progress.running && (s.lastProbeAt == null || s.lastProbeAt < sweepAt);

  const openServerMenu = (e: React.MouseEvent, s: ServerProfile) => {
    e.preventDefault();
    e.stopPropagation();
    const items: MenuItem[] = [
      {
        label: t('servers.ping'),
        icon: 'refresh',
        disabled: isPingingRow(s) || s.hidden,
        onSelect: () => void store.command({ type: 'pingServer', serverId: s.id }),
      },
      { label: s.pinned ? t('servers.unpin') : t('servers.pin'), icon: 'pin', onSelect: () => void store.command({ type: 'togglePin', serverId: s.id }) },
      { label: t('servers.copyName'), icon: 'copy', onSelect: () => copyText(s.name) },
    ];
    if (s.hidden) {
      items.push({ label: t('servers.show'), icon: 'eye', onSelect: () => void store.command({ type: 'toggleHide', serverId: s.id }) });
    } else {
      items.push({ label: t('servers.hide'), icon: 'eye-off', onSelect: () => void store.command({ type: 'toggleHide', serverId: s.id }) });
    }
    if (s.subscriptionId == null) {
      items.push({
        label: t('servers.delete'),
        icon: 'trash',
        danger: true,
        separatorBefore: true,
        onSelect: () =>
          store.askConfirm({
            message: t('servers.confirmDeleteServer', { name: splitServerTitle(s.name).title }),
            confirmLabel: t('action.delete'),
            cancelLabel: t('action.cancel'),
            danger: true,
            onConfirm: () => void store.command({ type: 'removeServer', serverId: s.id }),
          }),
      });
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: e.clientX || rect.right, y: e.clientY || rect.top, items });
  };

  const openSubMenu = (e: React.MouseEvent, sub: Subscription) => {
    e.preventDefault();
    e.stopPropagation();
    const items: MenuItem[] = [
      { label: t('servers.updateSub'), icon: 'refresh', onSelect: () => void updateSub(sub.id) },
      {
        label: t('servers.deleteSub'),
        icon: 'trash',
        danger: true,
        separatorBefore: true,
        onSelect: () =>
          store.askConfirm({
            message: t('servers.confirmDeleteSub', { name: sub.name }),
            confirmLabel: t('action.delete'),
            cancelLabel: t('action.cancel'),
            danger: true,
            onConfirm: () => void store.command({ type: 'removeSubscription', subscriptionId: sub.id }),
          }),
      },
    ];
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: e.clientX || rect.right, y: e.clientY || rect.bottom + 4, items });
  };

  const openSortMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const opts: { m: SortMode; label: string }[] = [
      { m: 'default', label: t('servers.sortDefault') },
      { m: 'name', label: t('servers.sortName') },
      { m: 'ping', label: t('servers.sortPing') },
      { m: 'last', label: t('servers.sortLast') },
    ];
    setMenu({
      x: r.right,
      y: r.bottom + 6,
      items: opts.map((o) => ({ label: o.label, checked: sort === o.m, onSelect: () => changeSort(o.m) })),
    });
  };

  const updateSub = async (id: string) => {
    store.setUpdatingSub(id, true);
    const res = await store.command({ type: 'updateSubscription', subscriptionId: id });
    store.setUpdatingSub(id, false);
    if (res.ok) store.toast(t('toast.subUpdated'));
    else store.toast(t('toast.subUpdateFailed', { err: errorText(t, res.error) }), 'error');
  };

  const updateAll = async () => {
    store.setUpdatingAll(true);
    await store.command({ type: 'updateAllSubscriptions' });
    store.setUpdatingAll(false);
  };

  const select = (s: ServerProfile) => {
    if (s.hidden) return;
    void store.command({ type: 'selectServer', serverId: s.id });
    store.push(null);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      store.toast(t('toast.copied'));
    } catch {
      store.toast(t('toast.copyFailed'), 'error');
    }
  };

  const onRowKey = (e: React.KeyboardEvent, s: ServerProfile) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      select(s);
    } else if (e.key === 'ContextMenu' || e.key === 'F10') {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      openServerMenu({ preventDefault() {}, stopPropagation() {}, clientX: r.right - 8, clientY: r.top + 8, currentTarget: e.currentTarget } as unknown as React.MouseEvent, s);
    }
  };

  const renderRow = (s: ServerProfile, dimmed = false) => {
    const { title } = splitServerTitle(s.name);
    const sel = s.id === selectedId;
    const pinging = isPingingRow(s);
    const failed = !pinging && s.lastProbeAt != null && s.lastDelayMs == null;
    const tone = pingTone(s.lastDelayMs);
    return (
      <div
        key={s.id}
        className={classNames('srv-row', sel && 'srv-row--sel', dimmed && 'srv-row--dim')}
        role="button"
        tabIndex={0}
        aria-current={sel ? 'true' : undefined}
        aria-label={title}
        onClick={() => (dimmed ? undefined : select(s))}
        onContextMenu={(e) => openServerMenu(e, s)}
        onKeyDown={(e) => onRowKey(e, s)}
      >
        <FlagTile code={codeOf(s)} size={38} radius={11} />
        <div className="srv-row__text">
          <div className="srv-row__name">
            <span className="ellipsis">{title}</span>
            {s.pinned && <Icon name="pin" size={12} stroke={1.9} className="srv-row__pin" />}
          </div>
          <div className="srv-row__sub ellipsis">
            {protocolLabel(s.type)}, {s.server}
            {s.port !== 443 ? `:${s.port}` : ''}
          </div>
        </div>
        <div className="srv-row__right">
          <span
            className="srv-row__ping t-num"
            data-tone={pinging ? undefined : tone ?? undefined}
            data-failed={failed || undefined}
            data-pending={pinging || undefined}
          >
            {pinging ? '…' : failed ? t('servers.pingFailed') : s.lastDelayMs != null ? `${Math.round(s.lastDelayMs)} ${lang === 'ru' ? 'мс' : 'ms'}` : t('servers.noPing')}
          </span>
          {sel && (
            <span className="srv-row__check" aria-hidden="true">
              <Icon name="check" size={13} stroke={2.4} />
            </span>
          )}
          {(!sel || android) && (
            <button
              type="button"
              className="srv-row__more"
              aria-label={t('action.more')}
              onClick={(e) => openServerMenu(e, s)}
            >
              <Icon name="more" size={18} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderSubHeader = (sub: Subscription) => {
    const updating = !!updatingSubs[sub.id];
    const expired = sub.expireAt != null && sub.expireAt * 1000 <= now;
    const daysLeft = sub.expireAt != null ? Math.ceil((sub.expireAt * 1000 - now) / 86400_000) : null;
    const usagePct = sub.totalBytes && sub.totalBytes > 0 && sub.usedBytes != null ? Math.max(0, Math.min(1, sub.usedBytes / sub.totalBytes)) : null;
    return (
      <div className="sub-head" onContextMenu={(e) => openSubMenu(e, sub)}>
        <div className="sub-head__top">
          <div className="sub-head__name ellipsis">{sub.name}</div>
          <div className="sub-head__meta">
            {expired ? (
              <Chip tone="danger">{t('servers.expired')}</Chip>
            ) : daysLeft != null && daysLeft <= 3 ? (
              <Chip tone="warn">{t('servers.expiresSoon', { date: formatDate(sub.expireAt! * 1000, lang) })}</Chip>
            ) : null}
            <span className="sub-head__updated">{sub.lastUpdatedAt ? t('servers.updated', { time: formatRelative(sub.lastUpdatedAt, now, lang) }) : t('servers.neverUpdated')}</span>
            <button
              type="button"
              className={classNames('icon-btn', updating && 'icon-btn--spin')}
              aria-label={t('servers.updateSub')}
              title={t('servers.updateSub')}
              onClick={(e) => {
                e.stopPropagation();
                if (!updating) void updateSub(sub.id);
              }}
            >
              <Icon name="refresh" size={16} stroke={1.8} />
            </button>
            {android && (
              <button
                type="button"
                className="icon-btn"
                aria-label={t('action.more')}
                title={t('action.more')}
                onClick={(e) => {
                  e.stopPropagation();
                  openSubMenu(e, sub);
                }}
              >
                <Icon name="more" size={16} stroke={1.8} />
              </button>
            )}
          </div>
        </div>
        {(usagePct != null || sub.expireAt != null) && (
          <div className="sub-head__usage">
            {usagePct != null && (
              <>
                <div className="usage-bar" aria-hidden="true">
                  <div className="usage-bar__fill" data-high={usagePct >= 0.8 || undefined} style={{ width: `${Math.round(usagePct * 100)}%` }} />
                </div>
                <span className="sub-head__usage-text">
                  {t('servers.usage', { used: formatBytes(sub.usedBytes ?? 0, lang), total: formatBytes(sub.totalBytes ?? 0, lang) })}
                </span>
              </>
            )}
            {usagePct == null && sub.expireAt != null && (
              <span className="sub-head__usage-text">
                {expired ? t('servers.expired') : t('servers.expires', { date: formatDate(sub.expireAt * 1000, lang) })}
              </span>
            )}
          </div>
        )}
        {sub.lastError && <div className="sub-head__error">{t('servers.updateError', { err: errorText(t, sub.lastError) })}</div>}
      </div>
    );
  };

  const empty = servers.length === 0;

  return (
    <div className="push screen-enter">
      <div className="push__bar">
        <button type="button" className="push__back" onClick={() => store.push(null)}>
          <Icon name="chevron-left" size={20} stroke={2} />
          <span>{t('tab.home')}</span>
        </button>
        <div className="push__title">{t('servers.title')}</div>
        <div className="push__actions">
          <IconButton icon="plus" label={t('action.add')} onClick={() => store.openAdd('sub')} className="icon-btn--add" size={24} />
        </div>
      </div>

      {!empty && (
        <div className="srv-toolbar">
          <button type="button" className="chip" onClick={openSortMenu}>
            <Icon name="sort" size={13} stroke={2} />
            {sort === 'default' ? t('servers.sortDefault') : sort === 'name' ? t('servers.sortName') : sort === 'ping' ? t('servers.sortPing') : t('servers.sortLast')}
            <Icon name="chevron-down" size={12} stroke={2} />
          </button>
          <button
            type="button"
            className="chip"
            data-on={progress.running ? 'true' : undefined}
            onClick={() => {
              if (!progress.running) void store.command({ type: 'pingAll' });
            }}
          >
            {progress.running ? <Spinner small /> : <Icon name="refresh" size={13} stroke={2} />}
            {progress.running ? t('servers.pinging', { done: progress.done, total: progress.total }) : t('servers.pingAll')}
          </button>
          {subscriptions.length > 0 && (
            <button type="button" className="chip" onClick={() => void updateAll()} disabled={updatingAll}>
              {updatingAll ? <Spinner small /> : <Icon name="arrow-down" size={13} stroke={2} />}
              {t('action.refresh')}
            </button>
          )}
        </div>
      )}

      <div className="push__scroll">
        {empty ? (
          <div className="empty" style={{ paddingTop: 64 }}>
            <div className="empty__icon">
              <Icon name="server" size={42} stroke={1.4} />
            </div>
            <div className="empty__title">{t('servers.empty')}</div>
            <div className="empty__hint">{t('servers.emptyHint')}</div>
            <button type="button" className="btn btn--primary" style={{ marginTop: 14 }} onClick={() => store.openAdd('sub')}>
              <Icon name="plus" size={18} stroke={2} />
              {t('home.addServer')}
            </button>
          </div>
        ) : (
          <>
            {pinned.length > 0 && (
              <section className="srv-section">
                <div className="srv-section__title">{t('servers.pinned')}</div>
                <div className="srv-list">{pinned.map((s) => renderRow(s))}</div>
              </section>
            )}
            {sections.map((g) => (
              <section className="srv-section" key={g.key}>
                {g.sub ? renderSubHeader(g.sub) : <div className="srv-section__title">{t('home.manual')}</div>}
                {g.rows.length > 0 && <div className="srv-list">{g.rows.map((s) => renderRow(s))}</div>}
              </section>
            ))}
            {hidden.length > 0 && (
              <section className="srv-section">
                <button type="button" className="srv-hidden-toggle" onClick={() => setHiddenOpen((v) => !v)} aria-expanded={hiddenOpen}>
                  <Icon name="chevron-right" size={15} stroke={2} className={classNames('srv-hidden-toggle__chev', hiddenOpen && 'srv-hidden-toggle__chev--open')} />
                  <span>{t('servers.hidden', { n: hidden.length })}</span>
                </button>
                {hiddenOpen && (
                  <div className="srv-collapse">
                    <div className="srv-collapse__inner">
                      <div className="srv-list">{hidden.map((s) => renderRow(s, true))}</div>
                    </div>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>

      <MenuHost menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}
