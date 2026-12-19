import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DailyTraffic, TrafficPoint } from '@shared/types';
import { useI18n } from '../i18n';
import { formatBytes, formatSpeed, formatTimeHM } from '../lib/format';

function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setW(Math.round(el.getBoundingClientRect().width));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** 1 / 2 / 5 × 10^n ceiling. */
function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  const f = v / base;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nf * base;
}

/** Smooth monotone-ish cubic path through points (Catmull-Rom → Bézier, tension 0.5, clamped ≥ 0). */
function smoothPath(pts: { x: number; y: number }[], yBottom: number): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  const clampY = (v: number) => Math.max(0, Math.min(yBottom, v));
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

/** Rect with only its top corners rounded — bars sit flush on the baseline. */
function topRound(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M ${x} ${y + h} V ${y + rr} Q ${x} ${y} ${x + rr} ${y} H ${x + w - rr} Q ${x + w} ${y} ${x + w} ${y + rr} V ${y + h} Z`;
}

function LegendSwatch({ variant }: { variant: 'down' | 'up' }) {
  return (
    <span className="chart-legend__swatch" data-variant={variant} aria-hidden="true">
      <svg width="16" height="8" viewBox="0 0 16 8">
        {variant === 'down' ? (
          <>
            <rect x="0" y="2" width="16" height="5" rx="1.5" fill="var(--chart-line)" fillOpacity="0.16" />
            <path d="M1 5h14" stroke="var(--chart-line)" strokeWidth="2" strokeLinecap="round" />
          </>
        ) : (
          <path d="M1 5h14" stroke="var(--chart-line-2)" strokeWidth="2" strokeLinecap="round" strokeDasharray="3 3.2" />
        )}
      </svg>
    </span>
  );
}

/* ---------------------------------------------------------------------------
   TrafficChart — download + upload rate over the last 5 minutes.
   One y-axis (bytes/s). Download = primary ink solid line + soft area;
   upload = secondary ink dashed line. Hover = crosshair + tooltip.
   --------------------------------------------------------------------------- */
export function TrafficChart({ history, live }: { history: TrafficPoint[]; live: boolean }) {
  const { t, lang } = useI18n();
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 156;
  const pad = { l: 46, r: 8, t: 10, b: 20 };
  const plotW = Math.max(10, width - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;

  const data = history.length > 0 ? history : [];
  const maxVal = Math.max(1, ...data.map((p) => Math.max(p.down, p.up)));
  const yMax = niceCeil(maxVal * 1.15);
  const n = data.length;

  const xOf = (i: number) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * plotW);
  const yOf = (v: number) => pad.t + plotH - Math.max(0, Math.min(1, v / yMax)) * plotH;

  const downPts = data.map((p, i) => ({ x: xOf(i), y: yOf(p.down) }));
  const upPts = data.map((p, i) => ({ x: xOf(i), y: yOf(p.up) }));
  const downLine = smoothPath(downPts, pad.t + plotH);
  const upLine = smoothPath(upPts, pad.t + plotH);
  const area = downPts.length > 0 ? `${downLine} L ${downPts[downPts.length - 1].x.toFixed(2)} ${pad.t + plotH} L ${downPts[0].x.toFixed(2)} ${pad.t + plotH} Z` : '';

  const hasData = data.length >= 2 && data.some((p) => p.down > 0 || p.up > 0);
  const ticks = [0, yMax / 2, yMax];

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!hasData) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, (x - pad.l) / plotW));
    setHover(Math.round(ratio * (n - 1)));
  };

  const hoverPoint = hover != null && data[hover] ? data[hover] : null;
  const tooltipLeft = hover != null ? Math.min(Math.max(xOf(hover), 70), width - 70) : 0;

  return (
    <div className="chart-wrap" ref={wrapRef}>
      <div className="chart-legend">
        <span className="chart-legend__item">
          <LegendSwatch variant="down" />
          {t('stats.download')}
        </span>
        <span className="chart-legend__item">
          <LegendSwatch variant="up" />
          {t('stats.upload')}
        </span>
      </div>
      {!hasData ? (
        <div className="chart-empty" style={{ height: H }}>
          <span>{live ? t('stats.noData') : t('stats.noDataHint')}</span>
        </div>
      ) : (
        <svg
          className="chart-svg"
          width={width}
          height={H}
          role="img"
          aria-label={`${t('stats.last5min')}: ${t('stats.download')} ${formatSpeed(data[n - 1].down, lang)}, ${t('stats.upload')} ${formatSpeed(data[n - 1].up, lang)}`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {/* horizontal grid + y labels */}
          {ticks.map((tv, i) => {
            const y = yOf(tv);
            return (
              <g key={i}>
                <line x1={pad.l} x2={width - pad.r} y1={y} y2={y} stroke="var(--chart-grid)" strokeWidth="1" />
                <text x={pad.l - 8} y={y + 3.5} textAnchor="end" className="chart-tick">
                  {formatBytes(tv, lang)}
                </text>
              </g>
            );
          })}
          {/* bottom axis time hints */}
          <text x={pad.l} y={H - 5} className="chart-tick" textAnchor="start">
            {lang === 'ru' ? '−5 мин' : '−5 min'}
          </text>
          <text x={width - pad.r} y={H - 5} className="chart-tick" textAnchor="end">
            {t('stats.now')}
          </text>

          <path d={area} fill="var(--chart-fill)" />
          <path d={upLine} fill="none" stroke="var(--chart-line-2)" strokeWidth="1.8" strokeDasharray="4 4" strokeLinecap="round" strokeLinejoin="round" />
          <path d={downLine} fill="none" stroke="var(--chart-line)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

          {hoverPoint && hover != null && (
            <g pointerEvents="none">
              <line x1={xOf(hover)} x2={xOf(hover)} y1={pad.t} y2={pad.t + plotH} stroke="var(--hairline-strong)" strokeWidth="1" />
              <circle cx={xOf(hover)} cy={yOf(hoverPoint.down)} r="4.5" fill="var(--chart-line)" stroke="var(--bg)" strokeWidth="2" />
              <circle cx={xOf(hover)} cy={yOf(hoverPoint.up)} r="4.5" fill="var(--chart-line-2)" stroke="var(--bg)" strokeWidth="2" />
            </g>
          )}
        </svg>
      )}
      {hoverPoint && hover != null && (
        <div className="chart-tip" style={{ left: tooltipLeft }} role="status">
          <div className="chart-tip__time t-num">{formatTimeHM(hoverPoint.t)}</div>
          <div className="chart-tip__row">
            <LegendSwatch variant="down" />
            <span className="chart-tip__label">{t('stats.download')}</span>
            <span className="chart-tip__val t-num">{formatSpeed(hoverPoint.down, lang)}</span>
          </div>
          <div className="chart-tip__row">
            <LegendSwatch variant="up" />
            <span className="chart-tip__label">{t('stats.upload')}</span>
            <span className="chart-tip__val t-num">{formatSpeed(hoverPoint.up, lang)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   DailyBars — 14 days of traffic, stacked download (base) + upload (top).
   --------------------------------------------------------------------------- */
export function DailyBars({ daily }: { daily: DailyTraffic[] }) {
  const { t, lang } = useI18n();
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 140;
  const pad = { l: 4, r: 4, t: 16, b: 20 };
  const plotW = Math.max(10, width - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;

  const days = useMemo(() => daily.slice(-14), [daily]);
  const maxVal = Math.max(1, ...days.map((d) => d.down + d.up));
  const yMax = niceCeil(maxVal * 1.1);
  const slot = plotW / Math.max(1, days.length);
  const barW = Math.max(6, Math.min(18, slot * 0.5));

  const hasData = days.some((d) => d.down > 0 || d.up > 0);
  const hOf = (v: number) => (v / yMax) * plotH;
  const hoverDay = hover != null ? days[hover] : null;

  const dayLabel = (date: string) => {
    const d = new Date(`${date}T00:00:00`);
    return String(d.getDate());
  };
  const fullDate = (date: string) => {
    const d = new Date(`${date}T00:00:00`);
    return d.toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short' });
  };

  return (
    <div className="chart-wrap" ref={wrapRef}>
      <div className="chart-legend">
        <span className="chart-legend__item">
          <span className="chart-legend__sq" data-variant="down" />
          {t('stats.download')}
        </span>
        <span className="chart-legend__item">
          <span className="chart-legend__sq" data-variant="up" />
          {t('stats.upload')}
        </span>
        <span className="chart-legend__max t-num" style={{ marginLeft: 'auto' }}>
          {formatBytes(yMax, lang)}
        </span>
      </div>
      {!hasData ? (
        <div className="chart-empty" style={{ height: H }}>
          <span>{t('stats.noData')}</span>
        </div>
      ) : (
        <svg
          className="chart-svg"
          width={width}
          height={H}
          role="img"
          aria-label={`${t('stats.twoWeeks')}: ${formatBytes(days.reduce((a, d) => a + d.down, 0), lang)} ${t('stats.download')}, ${formatBytes(days.reduce((a, d) => a + d.up, 0), lang)} ${t('stats.upload')}`}
          onPointerLeave={() => setHover(null)}
        >
          <line x1={pad.l} x2={width - pad.r} y1={pad.t} y2={pad.t} stroke="var(--chart-grid)" strokeWidth="1" />
          <line x1={pad.l} x2={width - pad.r} y1={pad.t + plotH} y2={pad.t + plotH} stroke="var(--chart-grid)" strokeWidth="1" />
          {days.map((d, i) => {
            const cx = pad.l + slot * i + slot / 2;
            const x = cx - barW / 2;
            const baseY = pad.t + plotH;
            const hDown = Math.max(d.down > 0 ? 1.5 : 0, hOf(d.down));
            const hUp = Math.max(d.up > 0 ? 1.5 : 0, hOf(d.up));
            const gap = d.down > 0 && d.up > 0 ? 2 : 0;
            const downY = baseY - hDown;
            const upY = downY - gap - hUp;
            const upH = Math.max(0, downY - gap - upY);
            const active = hover === i;
            const showLabel = i === 0 || i === days.length - 1 || i === Math.floor((days.length - 1) / 2) || i % 4 === 3;
            return (
              <g key={d.date}>
                {active && (
                  <rect x={cx - slot / 2 + 1} y={pad.t - 6} width={slot - 2} height={plotH + 6} rx="8" fill="var(--surface-1)" />
                )}
                {hDown > 0 &&
                  (hUp > 0 ? (
                    <rect x={x} y={downY} width={barW} height={baseY - downY} fill="var(--chart-line)" fillOpacity={active ? 1 : 0.88} />
                  ) : (
                    <path d={topRound(x, downY, barW, baseY - downY, 4)} fill="var(--chart-line)" fillOpacity={active ? 1 : 0.88} />
                  ))}
                {hUp > 0 && <path d={topRound(x, upY, barW, upH, 4)} fill="var(--chart-line-2)" />}
                {showLabel && (
                  <text x={cx} y={H - 5} textAnchor="middle" className="chart-tick">
                    {dayLabel(d.date)}
                  </text>
                )}
                <rect
                  x={cx - slot / 2}
                  y={pad.t - 8}
                  width={slot}
                  height={plotH + 10}
                  fill="transparent"
                  onPointerEnter={() => setHover(i)}
                />
              </g>
            );
          })}
        </svg>
      )}
      {hoverDay && hover != null && (
        <div className="chart-tip" style={{ left: Math.min(Math.max(pad.l + slot * hover + slot / 2, 76), width - 76) }} role="status">
          <div className="chart-tip__time">{fullDate(hoverDay.date)}</div>
          <div className="chart-tip__row">
            <span className="chart-legend__sq" data-variant="down" />
            <span className="chart-tip__label">{t('stats.download')}</span>
            <span className="chart-tip__val t-num">{formatBytes(hoverDay.down, lang)}</span>
          </div>
          <div className="chart-tip__row">
            <span className="chart-legend__sq" data-variant="up" />
            <span className="chart-tip__label">{t('stats.upload')}</span>
            <span className="chart-tip__val t-num">{formatBytes(hoverDay.up, lang)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
