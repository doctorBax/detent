import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';
import { store, useStore } from '../state/store';
import { useI18n } from '../i18n';
import { classNames } from '../lib/format';

/* ---------- Sheet ---------- */

export function Sheet({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} style={wide ? { width: 'min(100%, 540px)' } : undefined}>
        <div className="sheet__grab" />
        <div className="sheet__head">
          <div className="sheet__title">{title}</div>
          <button type="button" className="icon-btn" aria-label={t('action.close')} onClick={onClose}>
            <Icon name="close" size={19} />
          </button>
        </div>
        <div className="sheet__body">{children}</div>
      </div>
    </>,
    document.body,
  );
}

/* ---------- Menu (context / popover) ---------- */

export interface MenuItem {
  label: string;
  icon?: IconName;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export function Menu({
  x,
  y,
  items,
  onClose,
  align = 'start',
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
  align?: 'start' | 'end';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, visibility: 'hidden' as 'hidden' | 'visible' });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    let left = align === 'end' ? x - r.width : x;
    let top = y;
    if (left + r.width > window.innerWidth - pad) left = window.innerWidth - r.width - pad;
    if (left < pad) left = pad;
    if (top + r.height > window.innerHeight - pad) top = y - r.height; // flip above anchor
    if (top < pad) top = pad;
    setPos({ left, top, visibility: 'visible' });
  }, [x, y, align]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [onClose]);

  return createPortal(
    <div ref={ref} className="menu" role="menu" style={{ left: pos.left, top: pos.top, visibility: pos.visibility }}>
      {items.map((it, i) => (
        <div key={i}>
          {it.separatorBefore && <div className="menu__sep" />}
          <button
            type="button"
            role="menuitem"
            className="menu__item"
            data-danger={it.danger || undefined}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onSelect();
            }}
          >
            {it.icon && <Icon name={it.icon} size={17} stroke={1.7} />}
            <span>{it.label}</span>
            {it.checked && <Icon name="check" size={16} className="menu__check" stroke={2} />}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/* ---------- Confirm dialog ---------- */

export function ConfirmHost() {
  const confirm = useStore((s) => s.confirm);
  const { t } = useI18n();
  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') store.closeConfirm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirm]);
  if (!confirm) return null;
  return createPortal(
    <div className="dialog-wrap">
      <div className="scrim" onClick={() => store.closeConfirm()} />
      <div className="dialog" role="alertdialog" aria-modal="true">
        <div className="dialog__msg">{confirm.message}</div>
        <div className="dialog__actions">
          <button type="button" className="btn btn--tonal btn--sm" style={{ height: 42 }} onClick={() => store.closeConfirm()}>
            {confirm.cancelLabel || t('confirm.no')}
          </button>
          <button
            type="button"
            className={classNames('btn btn--sm', confirm.danger ? 'btn--danger' : 'btn--primary')}
            style={{ height: 42 }}
            autoFocus
            onClick={() => {
              const fn = confirm.onConfirm;
              store.closeConfirm();
              fn();
            }}
          >
            {confirm.confirmLabel || t('confirm.yes')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------- Toasts ---------- */

export function ToastHost() {
  const toasts = useStore((s) => s.toasts);
  if (!toasts.length) return null;
  return createPortal(
    <div className="toasts" aria-live="polite">
      {toasts.map((tt) => (
        <div key={tt.id} className="toast" data-kind={tt.kind} onClick={() => store.dismissToast(tt.id)}>
          {tt.text}
        </div>
      ))}
    </div>,
    document.body,
  );
}
