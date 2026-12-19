import { useState, type CSSProperties, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { classNames } from '../lib/format';

export function Spinner({ small, className }: { small?: boolean; className?: string }) {
  return <span className={classNames('spinner', small && 'spinner--sm', className)} aria-hidden="true" />;
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="switch"
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    />
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
  ariaLabel,
}: {
  value: T;
  options: SegOption<T>[];
  onChange: (v: T) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div className={classNames('segmented', className)} role="tablist" aria-label={ariaLabel}>
      <div
        className="segmented__thumb"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          transform: `translateX(${idx * 100}%)`,
        }}
      />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          className="segmented__item"
          onClick={() => onChange(o.value)}
        >
          {o.icon && <Icon name={o.icon} size={15} stroke={1.8} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function FlagImg({ code, size = 20 }: { code: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Icon name="globe" size={Math.round(size * 1.05)} />;
  return (
    <img
      className="flag-img"
      style={{ width: size }}
      src={`flags/${code.toLowerCase()}.svg`}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

export function FlagTile({
  code,
  size = 42,
  radius = 13,
  className,
  style,
}: {
  code: string | null;
  size?: number;
  radius?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={classNames('flag-tile', className)}
      style={{ width: size, height: size, borderRadius: radius, ...style }}
      aria-hidden="true"
    >
      {code ? <FlagImg code={code} size={Math.round(size * 0.6)} /> : <Icon name="globe" size={Math.round(size * 0.5)} stroke={1.6} />}
    </div>
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  spin,
  solid,
  disabled,
  size = 19,
  className,
}: {
  icon: IconName;
  label: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  spin?: boolean;
  solid?: boolean;
  disabled?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={classNames('icon-btn', spin && 'icon-btn--spin', solid && 'icon-btn--solid', className)}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={size} stroke={1.8} />
    </button>
  );
}

export function Chip({
  children,
  onClick,
  tone,
  on,
  title,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: 'warn' | 'danger' | 'live';
  on?: boolean;
  title?: string;
  className?: string;
}) {
  const cls = classNames('chip', tone && `chip--${tone}`, className);
  if (onClick) {
    return (
      <button type="button" className={cls} data-on={on} onClick={onClick} title={title}>
        {children}
      </button>
    );
  }
  return (
    <span className={cls} data-on={on} title={title}>
      {children}
    </span>
  );
}
