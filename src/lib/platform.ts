// Runtime platform marker. The Android WebView entry sets `window.__dizoPlatform = 'android'`
// before the UI renders; the Electron renderer leaves it unset. Keep this a function (not a
// module-level boolean) so import order can never freeze the wrong value.
declare global {
  interface Window {
    __dizoPlatform?: string;
  }
}

export function isAndroid(): boolean {
  return typeof window !== 'undefined' && window.__dizoPlatform === 'android';
}
