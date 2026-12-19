import { Menu } from './overlays';
import { useI18n } from '../i18n';
import type { RoutingMode } from '@shared/types';

export const ROUTING_MODES: RoutingMode[] = ['smart', 'all', 'rules', 'subscription'];

export function routingModeLabel(t: ReturnType<typeof useI18n>['t'], mode: RoutingMode): string {
  const key = `rules.mode_${mode}`;
  const s = t(key as never);
  return s && s !== key ? s : mode;
}

/** Popover with the four routing modes; the active one gets a check mark. */
export function RoutingModeMenu({
  x,
  y,
  align,
  value,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  align?: 'start' | 'end';
  value: RoutingMode;
  onPick: (mode: RoutingMode) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Menu
      x={x}
      y={y}
      align={align}
      onClose={onClose}
      items={ROUTING_MODES.map((m) => ({
        label: routingModeLabel(t, m),
        checked: value === m,
        onSelect: () => onPick(m),
      }))}
    />
  );
}
