import { useEffect, useId, useRef } from 'react';
import type { AccentColor } from '@shared/types';

type Stop1 = [offset: string, color: string];
type Stop2 = [offset: string, color: string, opacity: number];

interface OrbPalette {
  body: Stop1[];
  sheen: Stop2[];
  glint: Stop2[];
  bounce: Stop2[];
  vignette: Stop2[];
  seam: string;
  rim: string;
}

// Glossy orb palettes. The active orb takes the selected accent; the idle orb is neutral
// dark grey with the same highlights (the app icon's glass body without the green tint).
const ACTIVE: Record<AccentColor, OrbPalette> = {
  green: {
    body: [
      ['0%', '#1fb24c'],
      ['32%', '#149c40'],
      ['64%', '#0e8836'],
      ['86%', '#0a6d2c'],
      ['100%', '#043f18'],
    ],
    sheen: [
      ['0%', '#f5fdf6', 1],
      ['10%', '#e8f8eb', 1],
      ['20%', '#d4f0d9', 1],
      ['32%', '#b3e2bd', 1],
      ['45%', '#88cc98', 1],
      ['58%', '#5ab073', 1],
      ['72%', '#318d4e', 1],
      ['86%', '#126f36', 1],
      ['100%', '#0a5a2a', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', '#f1fcf3', 1],
      ['45%', '#dbf3e0', 1],
      ['70%', '#bfe7c8', 0.8],
      ['100%', '#a2d9b0', 0],
    ],
    bounce: [
      ['0%', '#2f8a50', 0],
      ['30%', '#399760', 0.25],
      ['60%', '#45a56d', 0.6],
      ['85%', '#53b37b', 0.92],
      ['100%', '#42995f', 0.5],
    ],
    vignette: [
      ['0%', '#001a0a', 0],
      ['68%', '#001a0a', 0],
      ['86%', '#00180a', 0.34],
      ['96%', '#00150a', 0.72],
      ['100%', '#001208', 0.9],
    ],
    seam: '#024d1f',
    rim: '#0d5c2b',
  },
  blue: {
    body: [
      ['0%', '#3a95ea'],
      ['32%', '#237bd0'],
      ['64%', '#1965b3'],
      ['86%', '#104d8c'],
      ['100%', '#082b52'],
    ],
    sheen: [
      ['0%', '#f5faff', 1],
      ['10%', '#e8f4ff', 1],
      ['20%', '#d2eaff', 1],
      ['32%', '#b1d9ff', 1],
      ['45%', '#85c0fa', 1],
      ['58%', '#58a3ec', 1],
      ['72%', '#3284d6', 1],
      ['86%', '#1663ad', 1],
      ['100%', '#0e4f8c', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', '#f0f8ff', 1],
      ['45%', '#d5ebff', 1],
      ['70%', '#bbdfff', 0.8],
      ['100%', '#a2d2ff', 0],
    ],
    bounce: [
      ['0%', '#2b6eab', 0],
      ['30%', '#357dbd', 0.25],
      ['60%', '#438fce', 0.6],
      ['85%', '#55a2df', 0.92],
      ['100%', '#448bc6', 0.5],
    ],
    vignette: [
      ['0%', '#000c18', 0],
      ['68%', '#000c18', 0],
      ['86%', '#000b17', 0.34],
      ['96%', '#000915', 0.72],
      ['100%', '#000711', 0.9],
    ],
    seam: '#082f59',
    rim: '#124a80',
  },
  cyan: {
    body: [
      ['0%', '#2bb8c7'],
      ['32%', '#1a9eae'],
      ['64%', '#118493'],
      ['86%', '#0b6673'],
      ['100%', '#053840'],
    ],
    sheen: [
      ['0%', '#f3feff', 1],
      ['10%', '#e4fbfe', 1],
      ['20%', '#cdf6fa', 1],
      ['32%', '#a9ecf3', 1],
      ['45%', '#7cdbe6', 1],
      ['58%', '#4fbccb', 1],
      ['72%', '#2a99a9', 1],
      ['86%', '#0e7584', 1],
      ['100%', '#08616f', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', '#eefdff', 1],
      ['45%', '#d1f8fc', 1],
      ['70%', '#b5eff5', 0.8],
      ['100%', '#9de6ee', 0],
    ],
    bounce: [
      ['0%', '#1e7c88', 0],
      ['30%', '#288d9a', 0.25],
      ['60%', '#35a0ae', 0.6],
      ['85%', '#45b3c1', 0.92],
      ['100%', '#389ba8', 0.5],
    ],
    vignette: [
      ['0%', '#001416', 0],
      ['68%', '#001416', 0],
      ['86%', '#001315', 0.34],
      ['96%', '#001113', 0.72],
      ['100%', '#000d0f', 0.9],
    ],
    seam: '#06424b',
    rim: '#0d5864',
  },
  amber: {
    body: [
      ['0%', '#e0941a'],
      ['32%', '#c97a08'],
      ['64%', '#b06705'],
      ['86%', '#8a4d04'],
      ['100%', '#4f2a01'],
    ],
    sheen: [
      ['0%', '#fffbf2', 1],
      ['10%', '#fff5df', 1],
      ['20%', '#ffebc2', 1],
      ['32%', '#ffdb96', 1],
      ['45%', '#f9c468', 1],
      ['58%', '#e2a23a', 1],
      ['72%', '#bf7c1b', 1],
      ['86%', '#9b5f0d', 1],
      ['100%', '#84500a', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', '#fff9ee', 1],
      ['45%', '#ffeecb', 1],
      ['70%', '#ffe1a9', 0.8],
      ['100%', '#ffd48a', 0],
    ],
    bounce: [
      ['0%', '#8a5410', 0],
      ['30%', '#9c6317', 0.25],
      ['60%', '#b07422', 0.6],
      ['85%', '#c48630', 0.92],
      ['100%', '#a96f20', 0.5],
    ],
    vignette: [
      ['0%', '#1a0e00', 0],
      ['68%', '#1a0e00', 0],
      ['86%', '#180d00', 0.34],
      ['96%', '#150b00', 0.72],
      ['100%', '#100800', 0.9],
    ],
    seam: '#5c3503',
    rim: '#7a4706',
  },
  pink: {
    body: [
      ['0%', '#ee5d96'],
      ['32%', '#d93e7d'],
      ['64%', '#c22d69'],
      ['86%', '#9c2054'],
      ['100%', '#59102e'],
    ],
    sheen: [
      ['0%', '#fff5f9', 1],
      ['10%', '#ffe9f2', 1],
      ['20%', '#ffd2e3', 1],
      ['32%', '#ffafcd', 1],
      ['45%', '#f684b0', 1],
      ['58%', '#dd5d92', 1],
      ['72%', '#b93b72', 1],
      ['86%', '#952457', 1],
      ['100%', '#7f1c49', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', '#fff0f6', 1],
      ['45%', '#ffd9e8', 1],
      ['70%', '#ffc0d9', 0.8],
      ['100%', '#ffa8cb', 0],
    ],
    bounce: [
      ['0%', '#8f204f', 0],
      ['30%', '#a12a5c', 0.25],
      ['60%', '#b6386c', 0.6],
      ['85%', '#c9497d', 0.92],
      ['100%', '#ad3b6c', 0.5],
    ],
    // Softer rose vignette: the near-black default washed the pink into a muddy maroon rim.
    vignette: [
      ['0%', '#3a0a24', 0],
      ['68%', '#3a0a24', 0],
      ['86%', '#34081f', 0.14],
      ['96%', '#2c061a', 0.34],
      ['100%', '#240414', 0.52],
    ],
    seam: '#67163b',
    rim: '#8a204d',
  },
  // Monochrome accent: glossy gunmetal instead of colour.
  mono: {
    body: [
      ['0%', '#4a4c54'],
      ['32%', '#383a41'],
      ['64%', '#2a2c32'],
      ['86%', '#1b1c20'],
      ['100%', '#08090b'],
    ],
    sheen: [
      ['0%', '#fbfbfc', 1],
      ['10%', '#f0f1f4', 1],
      ['20%', '#dde0e5', 1],
      ['32%', '#c0c4cc', 1],
      ['45%', '#9a9ea9', 1],
      ['58%', '#767a85', 1],
      ['72%', '#545862', 1],
      ['86%', '#393c44', 1],
      ['100%', '#26282e', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', '#f7f8fa', 1],
      ['45%', '#e4e6eb', 1],
      ['70%', '#ccd0d7', 0.8],
      ['100%', '#b4b8c1', 0],
    ],
    bounce: [
      ['0%', '#636670', 0],
      ['30%', '#71747e', 0.25],
      ['60%', '#80838d', 0.6],
      ['85%', '#8f929c', 0.9],
      ['100%', '#7c8089', 0.45],
    ],
    vignette: [
      ['0%', '#030304', 0],
      ['68%', '#030304', 0],
      ['86%', '#040405', 0.34],
      ['96%', '#030304', 0.72],
      ['100%', '#010102', 0.9],
    ],
    seam: '#18191d',
    rim: '#4a4d56',
  },
};

// Idle: neutral dark grey glass; the highlights stay visible.
const IDLE: OrbPalette = {
  body: [
    ['0%', '#55565d'],
    ['32%', '#44454c'],
    ['64%', '#35363c'],
    ['86%', '#26272c'],
    ['100%', '#141518'],
  ],
  sheen: [
    ['0%', '#fafbfc', 1],
    ['10%', '#eef0f3', 1],
    ['20%', '#d9dce1', 1],
    ['32%', '#b9bdc5', 1],
    ['45%', '#9296a1', 1],
    ['58%', '#6e727d', 1],
    ['72%', '#4d505a', 1],
    ['86%', '#33363f', 1],
    ['100%', '#22242a', 0],
  ],
  glint: [
    ['0%', '#ffffff', 1],
    ['20%', '#f5f6f8', 1],
    ['45%', '#e0e3e8', 1],
    ['70%', '#c7cbd3', 0.8],
    ['100%', '#aeb3bd', 0],
  ],
  bounce: [
    ['0%', '#6d717c', 0],
    ['30%', '#7e828e', 0.25],
    ['60%', '#8f939e', 0.6],
    ['85%', '#9da1ac', 0.9],
    ['100%', '#8a8e99', 0.45],
  ],
  vignette: [
    ['0%', '#050507', 0],
    ['68%', '#050507', 0],
    ['86%', '#060608', 0.34],
    ['96%', '#050507', 0.72],
    ['100%', '#030304', 0.9],
  ],
  seam: '#17181c',
  rim: '#2b2c33',
};

const stops1 = (list: Stop1[]) => list.map(([o, c]) => <stop key={o} offset={o} stopColor={c} />);
const stops2 = (list: Stop2[]) =>
  list.map(([o, c, a]) => <stop key={o} offset={o} stopColor={c} stopOpacity={a} />);

/** The glass sphere (same construction as the app icon) filling the control. */
export function OrbSphere({ accent, active }: { accent: AccentColor; active: boolean }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const p = active ? ACTIVE[accent] : IDLE;
  const id = (name: string) => `${uid}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  return (
    <svg
      className={`round-ctl__orb round-ctl__orb--${active ? 'active' : 'idle'}`}
      viewBox="164 164 696 696"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={id('body')} cx="50%" cy="58%" r="58%">
          {stops1(p.body)}
        </radialGradient>
        <linearGradient id={id('sheen')} x1="0" y1="0" x2="0" y2="1">
          {stops2(p.sheen)}
        </linearGradient>
        <linearGradient id={id('glint')} x1="0" y1="0" x2="0" y2="1">
          {stops2(p.glint)}
        </linearGradient>
        <linearGradient id={id('bounce')} x1="0" y1="0" x2="0" y2="1">
          {stops2(p.bounce)}
        </linearGradient>
        <radialGradient id={id('vignette')} cx="50%" cy="50%" r="50%">
          {stops2(p.vignette)}
        </radialGradient>
        <clipPath id={id('clip')}>
          <circle cx="512" cy="512" r="348" />
        </clipPath>
        <filter id={id('blurSoft')} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="18" />
        </filter>
        <filter id={id('blurTiny')} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>
      <g clipPath={url('clip')}>
        <circle cx="512" cy="512" r="348" fill={url('body')} />
        <ellipse cx="512" cy="736" rx="214" ry="104" fill={url('bounce')} filter={url('blurSoft')} />
        <ellipse cx="512" cy="366" rx="306" ry="190" fill={url('sheen')} filter={url('blurSoft')} />
        <ellipse cx="512" cy="292" rx="198" ry="66" fill={url('glint')} filter={url('blurTiny')} />
        <ellipse cx="512" cy="566" rx="330" ry="60" fill={p.seam} opacity="0.22" filter={url('blurSoft')} />
        <circle cx="512" cy="512" r="348" fill={url('vignette')} />
      </g>
      <circle cx="512" cy="512" r="346" fill="none" stroke={p.rim} strokeWidth="4" opacity="0.7" />
    </svg>
  );
}

export type OrbLabel =
  | { kind: 'timer'; text: string }
  | { kind: 'text'; text: string; size?: number }
  | { kind: 'power'; opacity?: number }
  | { kind: 'wifiOff'; opacity?: number };

const OUT = 420;
const R = 210;
const TEX = 672;
const TC = TEX / 2;

function bilinear(src: Uint8ClampedArray, x: number, y: number, ch: number): number {
  if (x < 0 || y < 0 || x >= TEX - 1 || y >= TEX - 1) return 0;
  const ix = x | 0;
  const iy = y | 0;
  const fx = x - ix;
  const fy = y - iy;
  const i00 = (iy * TEX + ix) * 4 + ch;
  const i10 = i00 + 4;
  const i01 = i00 + TEX * 4;
  const i11 = i01 + 4;
  return (src[i00] * (1 - fx) + src[i10] * fx) * (1 - fy) + (src[i01] * (1 - fx) + src[i11] * fx) * fy;
}

/**
 * Draw flat white content on a texture, then wrap it over the sphere:
 * the centre stays 1:1, while toward the rim glyphs get smaller and bend with the curvature.
 */
function paintOrbLabel(canvas: HTMLCanvasElement, label: OrbLabel): void {
  const tex = document.createElement('canvas');
  tex.width = tex.height = TEX;
  const tc = tex.getContext('2d');
  const oc = canvas.getContext('2d');
  if (!tc || !oc) return;

  let bulge: number;
  tc.fillStyle = '#ffffff';
  tc.strokeStyle = '#ffffff';
  if (label.kind === 'timer' || label.kind === 'text') {
    bulge = 0.65;
    const explicit = label.kind === 'text' ? label.size : undefined;
    tc.save();
    tc.translate(TC, TC + (label.kind === 'timer' ? 4 : explicit ? 10 : 3));
    tc.scale(1, 1.08);
    tc.textAlign = 'center';
    tc.textBaseline = 'middle';
    if (label.kind === 'timer') {
      tc.font = '680 128px "Golos Text", sans-serif';
      tc.fillText(label.text, 0, 0);
    } else if (explicit) {
      // Large glyphs like the app icon's «:D» / idle «:\» use the icon's own proportion.
      tc.font = `680 ${explicit}px "Golos Text", sans-serif`;
      tc.fillText(label.text, 0, 0);
    } else {
      // Button caption ("Disconnect", "Подключить", phase labels): same flat white wrapped type,
      // auto-fitted so a long word never spills past the sphere's rim.
      const base = 128;
      tc.font = `680 ${base}px "Golos Text", sans-serif`;
      const w = tc.measureText(label.text).width;
      const maxW = 470;
      const size = w > maxW ? (base * maxW) / w : base;
      if (size !== base) tc.font = `680 ${size}px "Golos Text", sans-serif`;
      tc.fillText(label.text, 0, 0);
    }
    tc.restore();
  } else {
    tc.globalAlpha = label.opacity ?? 1;
    tc.lineCap = 'round';
    tc.lineJoin = 'round';
    if (label.kind === 'power') {
      bulge = 1.5;
      const s = 8.2;
      tc.save();
      tc.translate(TC - 12 * s, TC - 12 * s);
      tc.scale(s, s);
      tc.lineWidth = 2.1;
      tc.stroke(new Path2D('M12 3.5v8.2'));
      tc.stroke(new Path2D('M7.05 6.9a7.2 7.2 0 1 0 9.9 0'));
      tc.restore();
    } else {
      bulge = 1.2;
      const s = 7.8;
      tc.save();
      tc.translate(TC - 12 * s, TC - 12 * s);
      tc.scale(s, s);
      tc.lineWidth = 1.75;
      tc.stroke(new Path2D('M3 3l18 18'));
      tc.stroke(new Path2D('M8.6 15.2a4.9 4.9 0 0 1 6.9 0'));
      tc.stroke(new Path2D('M5.2 11.6a9.8 9.8 0 0 1 3.2-2.1M18.8 11.6a9.8 9.8 0 0 0-6.4-2.6'));
      tc.stroke(new Path2D('M2 8.2a14.4 14.4 0 0 1 3.7-2.5M22 8.2a14.4 14.4 0 0 0-9.5-3.1'));
      tc.beginPath();
      tc.arc(12, 19, 0.6, 0, Math.PI * 2);
      tc.fill();
      tc.restore();
    }
  }

  const src = tc.getImageData(0, 0, TEX, TEX).data;
  const img = oc.createImageData(OUT, OUT);
  const dst = img.data;
  const center = OUT / 2;
  for (let y = 0; y < OUT; y++) {
    for (let x = 0; x < OUT; x++) {
      const dx = x + 0.5 - center;
      const dy = y + 0.5 - center;
      const r = Math.hypot(dx, dy) / R;
      if (r >= 0.999) continue;
      const k = 1 + bulge * r * r;
      const sx = TC + dx * k;
      const sy = TC + dy * k;
      const a = bilinear(src, sx, sy, 3);
      if (a <= 0) continue;
      const di = (y * OUT + x) * 4;
      dst[di] = bilinear(src, sx, sy, 0);
      dst[di + 1] = bilinear(src, sx, sy, 1);
      dst[di + 2] = bilinear(src, sx, sy, 2);
      dst[di + 3] = a;
    }
  }
  oc.putImageData(img, 0, 0);
}

/** Flat white label/icon wrapped over the orb surface. */
export function OrbLabelCanvas({ label, layer }: { label: OrbLabel; layer: 'idle' | 'active' }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const opacity = label.kind === 'timer' || label.kind === 'text' ? 1 : label.opacity ?? 1;
  const key =
    label.kind === 'timer'
      ? `timer:${label.text}`
      : label.kind === 'text'
        ? `text:${label.size ?? 0}:${label.text}`
        : `${label.kind}:${opacity}`;

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (label.kind === 'timer' || label.kind === 'text') {
        try {
          const px = label.kind === 'text' ? label.size ?? 128 : 128;
          await document.fonts.load(`680 ${px}px "Golos Text"`);
        } catch {
          /* fall back to the next available sans */
        }
      }
      if (cancelled || !ref.current) return;
      paintOrbLabel(ref.current, label);
    };
    void run();
    return () => {
      cancelled = true;
    };
    // The timer only repaints when the displayed second changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <canvas
      ref={ref}
      className={`round-ctl__overlay round-ctl__overlay--${layer}`}
      width={OUT}
      height={OUT}
      aria-hidden="true"
    />
  );
}
