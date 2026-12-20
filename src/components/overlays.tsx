import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';
import { store, useStore, type ConfirmRequest, type ToastItem } from '../state/store';
import { useI18n } from '../i18n';
import { classNames } from '../lib/format';

/* ---------- Presence + focus helpers ---------- */

/** Keeps a component mounted while its exit animation runs. */
export function usePresence(open: boolean, exitMs: number): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const t = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, exitMs);
    return () => window.clearTimeout(t);
  }, [open, mounted, exitMs]);
  return { mounted, closing };
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Traps Tab inside a dialog/sheet and restores focus to the trigger on close. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active = true): void {
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const nodes = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (n) => n.getClientRects().length > 0 || n === document.activeElement,
      );
      if (!nodes.length) {
        e.preventDefault();
        el.focus({ preventScroll: true });
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const cur = document.activeElement;
      if (e.shiftKey) {
        if (cur === first || cur === el || !el.contains(cur)) {
          e.preventDefault();
          last.focus();
        }
      } else if (cur === last || !el.contains(cur)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, [ref, active]);
}

/* ---------- Sheet ---------- */

export function Sheet({
  title,
  onClose,
  children,
  wide,
  closing,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  closing?: boolean;
}) {
  const { t } = useI18n();
  const sheetRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; startY: number; lastY: number; lastT: number; v: number; cur: number } | null>(null);
  const [dy, setDy] = useState(0);
  const [dragging, setDragging] = useState(false);

  useFocusTrap(sheetRef, !closing);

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

  const onDown = (e: React.PointerEvent<HTMLElement>) => {
    if (closing) return;
    if ((e.target as HTMLElement).closest('button')) return;
    dragRef.current = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, lastT: performance.now(), v: 0, cur: 0 };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };
  const onMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const raw = e.clientY - d.startY;
    const now = performance.now();
    const dt = Math.max(1, now - d.lastT);
    if (raw > 0) {
      const inst = Math.max(-3, Math.min(3, (e.clientY - d.lastY) / dt));
      d.v = d.v * 0.65 + inst * 0.35;
    }
    d.lastY = e.clientY;
    d.lastT = now;
    const offset = raw >= 0 ? raw : -Math.min(26, Math.sqrt(-raw) * 2.2);
    d.cur = offset;
    setDy(offset);
  };
  const onUp = (e: React.PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const h = sheetRef.current?.offsetHeight ?? 420;
    if (d.cur > Math.min(120, h * 0.28) || (d.v > 0.8 && d.cur > 90)) {
      onClose();
    } else {
      setDy(0);
    }
  };

  const style = {
    ...(wide ? { width: 'min(100%, 540px)' } : null),
    '--sheet-y': `${Math.max(0, dy)}px`,
  } as CSSProperties;

  return createPortal(
    <>
      <button
        type="button"
        className={classNames('scrim', closing && 'scrim--out')}
        aria-hidden="true"
        tabIndex={-1}
        onClick={onClose}
        style={!closing && dy > 0 ? { opacity: Math.max(0.25, 1 - Math.max(0, dy) / 420) } : undefined}
      />
      <div
        ref={sheetRef}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-dragging={dragging || undefined}
        data-closing={closing || undefined}
        style={style}
      >
        <div className="sheet__grab" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
        <div className="sheet__head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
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
  closing,
  width,
  placement = 'below',
  triggerRef,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
  align?: 'start' | 'end';
  closing?: boolean;
  width?: number;
  placement?: 'below' | 'above';
  triggerRef?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, visibility: 'hidden' as 'hidden' | 'visible', origin: '0 0' });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rw = el.offsetWidth;
    const rh = el.offsetHeight;
    const pad = 8;
    let left = align === 'end' ? x - rw : x;
    let top = y;
    let flipped = placement === 'above';
    if (placement === 'above') {
      top = y - rh;
    } else if (top + rh > window.innerHeight - pad) {
      top = y - rh; // flip above anchor
      flipped = true;
    }
    if (left + rw > window.innerWidth - pad) left = window.innerWidth - rw - pad;
    if (left < pad) left = pad;
    if (top < pad) top = pad;
    const origin = `${align === 'end' ? '100%' : '0%'} ${flipped ? '100%' : '0%'}`;
    setPos({ left, top, visibility: 'visible', origin });
  }, [x, y, align, width, placement]);

  useEffect(() => {
    if (closing) return;
    const onDown = (e: PointerEvent) => {
      // Let the trigger's own click toggle the menu instead of closing it on pointerdown and reopening.
      if (triggerRef?.current && triggerRef.current.contains(e.target as Node)) return;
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
  }, [onClose, closing, triggerRef]);

  return createPortal(
    <div
      ref={ref}
      className={classNames('menu', closing && 'menu--closing')}
      role="menu"
      style={{
        left: pos.left,
        top: pos.top,
        visibility: pos.visibility,
        transformOrigin: pos.origin,
        ...(width ? { width, minWidth: width, maxWidth: width } : {}),
      }}
    >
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

export interface MenuSpec {
  x: number;
  y: number;
  items: MenuItem[];
  align?: 'start' | 'end';
  width?: number;
  placement?: 'below' | 'above';
  triggerRef?: RefObject<HTMLElement | null>;
}

/** Keeps the menu mounted for its 130 ms exit animation. */
export function MenuHost({ menu, onClose }: { menu: MenuSpec | null; onClose: () => void }) {
  const [shown, setShown] = useState<MenuSpec | null>(menu);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (menu) {
      setShown(menu);
      setClosing(false);
      return;
    }
    if (!shown) return;
    setClosing(true);
    const t = window.setTimeout(() => {
      setShown(null);
      setClosing(false);
    }, 130);
    return () => window.clearTimeout(t);
  }, [menu, shown]);
  if (!shown) return null;
  return (
    <Menu
      x={shown.x}
      y={shown.y}
      items={shown.items}
      align={shown.align}
      onClose={onClose}
      closing={closing}
      width={shown.width}
      placement={shown.placement}
      triggerRef={shown.triggerRef}
    />
  );
}

/* ---------- Confirm dialog ---------- */

export function ConfirmHost() {
  const confirm = useStore((s) => s.confirm);
  const { t } = useI18n();
  const [shown, setShown] = useState<ConfirmRequest | null>(confirm);
  const [closing, setClosing] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (confirm) {
      setShown(confirm);
      setClosing(false);
      return;
    }
    if (!shown) return;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setShown(null);
      setClosing(false);
    }, 190);
    return () => window.clearTimeout(timer);
  }, [confirm, shown]);

  useEffect(() => {
    if (!shown || closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') store.closeConfirm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown, closing]);

  useFocusTrap(dialogRef, !!shown && !closing);

  if (!shown) return null;
  return createPortal(
    <div className="dialog-wrap" data-closing={closing || undefined}>
      <button
        type="button"
        className={classNames('scrim', closing && 'scrim--out')}
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => store.closeConfirm()}
      />
      <div ref={dialogRef} className="dialog" role="alertdialog" aria-modal="true" tabIndex={-1}>
        <div className="dialog__msg">{shown.message}</div>
        <div className="dialog__actions">
          <button type="button" className="btn btn--tonal btn--sm" style={{ height: 42 }} onClick={() => store.closeConfirm()}>
            {shown.cancelLabel || t('confirm.no')}
          </button>
          <button
            type="button"
            className={classNames('btn btn--sm', shown.danger ? 'btn--danger' : 'btn--primary')}
            style={{ height: 42 }}
            autoFocus
            onClick={() => {
              const fn = shown.onConfirm;
              store.closeConfirm();
              fn();
            }}
          >
            {shown.confirmLabel || t('confirm.yes')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------- Toasts ---------- */

type ShownToast = ToastItem & { leaving?: boolean };

export function ToastHost() {
  const toasts = useStore((s) => s.toasts);
  const [shown, setShown] = useState<ShownToast[]>([]);
  const shownRef = useRef<ShownToast[]>([]);
  const timers = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const curIds = new Set(toasts.map((t) => t.id));
    const next: ShownToast[] = toasts.map((t) => ({ ...t }));
    for (const old of shownRef.current) {
      if (curIds.has(old.id)) continue;
      next.push({ ...old, leaving: true });
      if (!timers.current.has(old.id)) {
        const timer = window.setTimeout(() => {
          timers.current.delete(old.id);
          shownRef.current = shownRef.current.filter((x) => x.id !== old.id);
          setShown(shownRef.current);
        }, 200);
        timers.current.set(old.id, timer);
      }
    }
    for (const id of Array.from(timers.current.keys())) {
      if (curIds.has(id)) {
        window.clearTimeout(timers.current.get(id)!);
        timers.current.delete(id);
      }
    }
    shownRef.current = next;
    setShown(next);
  }, [toasts]);

  useEffect(
    () => () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      timers.current.clear();
    },
    [],
  );

  if (!shown.length) return null;
  return createPortal(
    <div className="toasts" aria-live="polite">
      {shown.map((tt) => (
        <button
          key={tt.id}
          type="button"
          className="toast"
          data-kind={tt.kind}
          data-leaving={tt.leaving || undefined}
          onClick={() => store.dismissToast(tt.id)}
        >
          {tt.text}
        </button>
      ))}
    </div>,
    document.body,
  );
}
