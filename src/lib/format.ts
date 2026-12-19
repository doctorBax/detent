import type { ProtocolType } from '@shared/types';

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** HH:MM:SS — stable width timer. */
export function formatTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

/** Compact human duration for cards: 42 с · 5 мин · 2 ч 10 мин · 3 д 4 ч */
export function formatDurationShort(ms: number, lang: 'ru' | 'en'): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return lang === 'ru' ? `${sec} с` : `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return lang === 'ru' ? `${min} мин` : `${min}m`;
  const h = Math.floor(min / 60);
  const remM = min % 60;
  if (h < 24) return lang === 'ru' ? (remM ? `${h} ч ${remM} мин` : `${h} ч`) : remM ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return lang === 'ru' ? (remH ? `${d} д ${remH} ч` : `${d} д`) : remH ? `${d}d ${remH}h` : `${d}d`;
}

const RU_UNITS = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
const EN_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(n: number, lang: 'ru' | 'en' = 'ru'): string {
  const units = lang === 'ru' ? RU_UNITS : EN_UNITS;
  if (!Number.isFinite(n) || n <= 0) return `0 ${units[0]}`;
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2;
  const s = v.toFixed(digits).replace('.', lang === 'ru' ? ',' : '.');
  return `${s} ${units[i]}`;
}

export function formatSpeed(bps: number, lang: 'ru' | 'en'): string {
  const base = formatBytes(Math.max(0, bps), lang);
  return lang === 'ru' ? `${base}/с` : `${base}/s`;
}

export function formatPing(ms: number | null): string {
  if (ms == null || ms <= 0) return '—';
  return `${Math.round(ms)} мс`;
}

export type PingTone = 'good' | 'warn' | 'bad';

/** Same thresholds as Chumpy: row accent at 150 ms, red at 200 ms. */
export function pingTone(ms: number | null): PingTone | null {
  if (ms == null) return null;
  if (ms >= 200) return 'bad';
  if (ms >= 150) return 'warn';
  return 'good';
}

const PROTOCOL_LABEL: Record<ProtocolType, string> = {
  vless: 'VLESS',
  vmess: 'VMess',
  trojan: 'Trojan',
  shadowsocks: 'Shadowsocks',
  hysteria2: 'Hysteria2',
  tuic: 'TUIC',
  wireguard: 'WireGuard',
  socks: 'SOCKS',
  http: 'HTTP',
};

export function protocolLabel(type: ProtocolType): string {
  return PROTOCOL_LABEL[type] ?? type;
}

// --- Flags / country codes ------------------------------------------------

const COUNTRY_WORDS: Record<string, string> = {
  'германия': 'DE', 'germany': 'DE', 'deutschland': 'DE', 'de': 'DE', 'франкфурт': 'DE', 'frankfurt': 'DE', 'берлин': 'DE', 'berlin': 'DE',
  'нидерланды': 'NL', 'netherlands': 'NL', 'holland': 'NL', 'nl': 'NL', 'амстердам': 'NL', 'amsterdam': 'NL',
  'сша': 'US', 'usa': 'US', 'united states': 'US', 'america': 'US', 'нью-йорк': 'US', 'new york': 'US', 'лос-анджелес': 'US', 'los angeles': 'US', 'us': 'US',
  'финляндия': 'FI', 'finland': 'FI', 'хельсинки': 'FI', 'helsinki': 'FI', 'fi': 'FI',
  'франция': 'FR', 'france': 'FR', 'париж': 'FR', 'paris': 'FR', 'fr': 'FR',
  'швеция': 'SE', 'sweden': 'SE', 'стокгольм': 'SE', 'stockholm': 'SE', 'se': 'SE',
  'польша': 'PL', 'poland': 'PL', 'варшава': 'PL', 'warsaw': 'PL', 'pl': 'PL',
  'турция': 'TR', 'turkey': 'TR', 'türkiye': 'TR', 'стамбул': 'TR', 'istanbul': 'TR', 'tr': 'TR',
  'великобритания': 'GB', 'англия': 'GB', 'uk': 'GB', 'united kingdom': 'GB', 'london': 'GB', 'лондон': 'GB', 'gb': 'GB',
  'япония': 'JP', 'japan': 'JP', 'токио': 'JP', 'tokyo': 'JP', 'jp': 'JP',
  'сингапур': 'SG', 'singapore': 'SG', 'sg': 'SG',
  'казахстан': 'KZ', 'kazakhstan': 'KZ', 'kz': 'KZ',
  'швейцария': 'CH', 'switzerland': 'CH', 'zurich': 'CH', 'цюрих': 'CH', 'ch': 'CH',
  'австрия': 'AT', 'austria': 'AT', 'vienna': 'AT', 'вена': 'AT', 'at': 'AT',
  'испания': 'ES', 'spain': 'ES', 'es': 'ES',
  'италия': 'IT', 'italy': 'IT', 'it': 'IT',
  'латвия': 'LV', 'latvia': 'LV', 'riga': 'LV', 'рига': 'LV', 'lv': 'LV',
  'литва': 'LT', 'lithuania': 'LT', 'lt': 'LT',
  'эстония': 'EE', 'estonia': 'EE', 'ee': 'EE',
  'норвегия': 'NO', 'norway': 'NO', 'no': 'NO',
  'дания': 'DK', 'denmark': 'DK', 'dk': 'DK',
  'канада': 'CA', 'canada': 'CA', 'ca': 'CA',
  'гонконг': 'HK', 'hong kong': 'HK', 'hongkong': 'HK', 'hk': 'HK',
  'оаэ': 'AE', 'uae': 'AE', 'dubai': 'AE', 'дубай': 'AE', 'ae': 'AE',
  'индия': 'IN', 'india': 'IN', 'in': 'IN',
  'бразилия': 'BR', 'brazil': 'BR', 'br': 'BR',
  'австралия': 'AU', 'australia': 'AU', 'au': 'AU',
  'корея': 'KR', 'korea': 'KR', 'south korea': 'KR', 'kr': 'KR',
  'чехия': 'CZ', 'czechia': 'CZ', 'czech': 'CZ', 'cz': 'CZ',
  'румыния': 'RO', 'romania': 'RO', 'ro': 'RO',
  'молдова': 'MD', 'moldova': 'MD', 'md': 'MD',
  'армения': 'AM', 'armenia': 'AM', 'am': 'AM',
  'грузия': 'GE', 'georgia': 'GE', 'ge': 'GE',
  'азербайджан': 'AZ', 'azerbaijan': 'AZ', 'az': 'AZ',
  'узбекистан': 'UZ', 'uzbekistan': 'UZ', 'uz': 'UZ',
  'киргизия': 'KG', 'kyrgyzstan': 'KG', 'kg': 'KG',
  'украина': 'UA', 'ukraine': 'UA', 'ua': 'UA',
  'беларусь': 'BY', 'belarus': 'BY', 'by': 'BY',
  'ирландия': 'IE', 'ireland': 'IE', 'ie': 'IE',
  'бельгия': 'BE', 'belgium': 'BE', 'be': 'BE',
  'израиль': 'IL', 'israel': 'IL', 'il': 'IL',
  'китай': 'CN', 'china': 'CN', 'cn': 'CN',
  'молдавия': 'MD',
};

const FLAG_RE = /^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u;

function flagEmojiToCode(flag: string): string | null {
  const cp = Array.from(flag).map((c) => c.codePointAt(0)!);
  if (cp.length !== 2) return null;
  if (cp.some((c) => c < 0x1f1e6 || c > 0x1f1ff)) return null;
  return String.fromCharCode(cp[0] - 0x1f1e6 + 65, cp[1] - 0x1f1e6 + 65);
}

/** Returns ISO country code from a leading flag emoji or a leading country/city word. */
export function countryFromName(name: string): string | null {
  const trimmed = name.trim();
  const m = trimmed.match(FLAG_RE);
  if (m) {
    const code = flagEmojiToCode(m[0].trim());
    if (code) return code;
  }
  const words = trimmed.toLowerCase().replace(/[\[\]()«»|·—–\-_/]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < Math.min(words.length, 3); i++) {
    const w = words[i];
    if (COUNTRY_WORDS[w]) return COUNTRY_WORDS[w];
  }
  return null;
}

/** Display title without the leading flag emoji. */
export function stripFlag(name: string): string {
  const s = name.replace(FLAG_RE, '').trim();
  return s || name.trim();
}

export function splitServerTitle(name: string): { flag: string | null; title: string } {
  const m = name.trim().match(FLAG_RE);
  const flag = m ? flagEmojiToCode(m[0].trim()) : null;
  return { flag, title: stripFlag(name) };
}

// --- Dates ----------------------------------------------------------------

export function formatTimeHM(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDate(ts: number, lang: 'ru' | 'en'): string {
  const d = new Date(ts);
  if (lang === 'en') return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDayShort(ts: number, lang: 'ru' | 'en'): string {
  const d = new Date(ts);
  return d.toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short' });
}

export function formatRelative(ts: number, now: number, lang: 'ru' | 'en'): string {
  const diff = Math.max(0, now - ts);
  const min = Math.floor(diff / 60000);
  if (min < 1) return lang === 'ru' ? 'только что' : 'just now';
  if (min < 60) return lang === 'ru' ? `${min} мин назад` : `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return lang === 'ru' ? `${h} ч назад` : `${h}h ago`;
  const d = Math.floor(h / 24);
  return lang === 'ru' ? `${d} дн назад` : `${d}d ago`;
}

export function todayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function classNames(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
