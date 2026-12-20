import type { TFunc } from '../i18n';

/**
 * The main process reports errors as stable Russian strings (and keeps logs in that form).
 * Map them to the active UI language here; anything unknown passes through unchanged.
 */
export function errorText(t: TFunc, raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return t('err.other');
  if (s === 'Пустая ссылка') return t('err.e.emptyUrl');
  if (s === 'Некорректная ссылка') return t('err.e.badUrl');
  if (s === 'Ссылка не должна содержать логин и пароль') return t('err.e.creds');
  if (s === 'Поддерживаются только http(s)-ссылки') return t('err.e.onlyHttp');
  if (s.startsWith('Ссылка без TLS запрещена')) return t('err.e.httpsRequired');
  if (s === 'Таймаут соединения') return t('err.e.timeout');
  let m = s.match(/^Сеть недоступна:\s*([\s\S]+)$/);
  if (m) return t('err.e.network', { err: m[1].replace(/\s+/g, ' ').trim() });
  m = s.match(/^HTTP (\d+)$/);
  if (m) return t('err.e.http', { code: m[1] });
  if (s === 'Ответ слишком большой') return t('err.e.tooBig');
  if (s === 'Пустой ответ') return t('err.e.emptyResp');
  if (s === 'Слишком много перенаправлений') return t('err.e.tooManyRedirects');
  if (s === 'Некорректное перенаправление') return t('err.e.badRedirect');
  if (s === 'Подписка не найдена') return t('err.e.subNotFound');
  m = s.match(/^Серверы не найдены в ответе подписки(?: \((.*)\))?$/);
  if (m) return t('err.e.subNoServers') + (m[1] ? ` (${m[1]})` : '');
  if (s === 'Серверы не найдены в ответе') return t('err.e.noServersInResp');
  m = s.match(/^Серверы не найдены(?:: (.*))?$/);
  if (m) return t('err.e.noServersFound') + (m[1] ? `: ${m[1]}` : '');
  m = s.match(/^Серверы не найдены \((.*)\)$/);
  if (m) return t('err.e.noServersFound') + ` (${m[1]})`;
  if (s === 'Файл слишком большой') return t('err.e.fileTooBig');
  if (s === 'Файл не является корректным JSON') return t('err.e.badJson');
  if (s === 'Не похоже на резервную копию Dizo') return t('err.e.badBackup');
  return s;
}
