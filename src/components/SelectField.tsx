import { useRef, useState } from 'react';
import { Icon } from './Icon';
import { MenuHost, type MenuSpec } from './overlays';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

/**
 * App-styled dropdown that replaces the native <select> in sheets and pushed screens.
 * The OS/webview spinner popup ignores the app's visual language; this uses the shared Menu.
 */
export function SelectField<T extends string>({
  id,
  value,
  options,
  onChange,
  ariaLabel,
}: {
  id?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<MenuSpec | null>(null);
  const current = options.find((o) => o.value === value)?.label ?? value;

  const openMenu = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.max(210, Math.min(Math.round(r.width), window.innerWidth - 16));
    const left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - width - 8));
    const estHeight = options.length * 38 + 12;
    const below = r.bottom + 6 + estHeight <= window.innerHeight - 8;
    setMenu({
      x: left,
      y: below ? Math.round(r.bottom + 6) : Math.round(r.top - 6),
      width,
      placement: below ? 'below' : 'above',
      triggerRef: btnRef,
      items: options.map((o) => ({
        label: o.label,
        checked: o.value === value,
        onSelect: () => onChange(o.value),
      })),
    });
  };

  return (
    <>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className="field__select-btn"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-label={ariaLabel}
        onClick={() => {
          if (menu) setMenu(null);
          else openMenu();
        }}
      >
        <span className="field__select-value ellipsis">{current}</span>
        <Icon name="chevron-down" size={15} stroke={2} className="dim3" />
      </button>
      <MenuHost menu={menu} onClose={() => setMenu(null)} />
    </>
  );
}
