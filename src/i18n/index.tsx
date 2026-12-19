import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { ru, type DictKey } from './ru';
import { en } from './en';
import type { LanguageSetting } from '@shared/types';

export type Lang = 'ru' | 'en';

const DICTS: Record<Lang, Record<DictKey, string>> = { ru, en };

export function resolveLang(setting: LanguageSetting, systemLocale: string): Lang {
  if (setting === 'ru' || setting === 'en') return setting;
  return systemLocale.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

export type TFunc = (key: DictKey, params?: Record<string, string | number>) => string;

const I18nCtx = createContext<{ lang: Lang; t: TFunc }>({ lang: 'ru', t: (k) => ru[k] });

export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  const value = useMemo(() => {
    const dict = DICTS[lang];
    const t: TFunc = (key, params) => {
      let s = dict[key] ?? ru[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
      }
      return s;
    };
    return { lang, t };
  }, [lang]);
  return <I18nCtx.Provider value={value}>{children}</I18nCtx.Provider>;
}

export function useI18n() {
  return useContext(I18nCtx);
}
