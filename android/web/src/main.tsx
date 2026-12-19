// Android WebView entry: mounts the exact desktop React UI (src/App.tsx) and feeds it through
// the Android DetentBridge implementation (bridge.ts). Everything looks and behaves 1:1 with the
// Windows app; only the Electron IPC layer is replaced.
import './buffer-shim';
import { createRoot } from 'react-dom/client';
import { App } from '../../../src/App';
import { store } from '../../../src/state/store';
import { createAndroidBridge } from './bridge';
import '../../../src/styles/tokens.css';
import '../../../src/styles/base.css';
import '../../../src/styles/components.css';
import '../../../src/styles/screens.css';
import './android.css';

window.__detentPlatform = 'android';

// Same-document View Transitions drive push/pop; opt out of DOM entrance keyframes when available.
if (typeof document !== 'undefined' && typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function') {
  document.documentElement.classList.add('vt-supported');
}

// navigator.clipboard is unavailable on file:// in WebView: route clipboard calls to the native bridge.
try {
  const native = window.DetentNative;
  if (native && typeof native.copyToClipboard === 'function') {
    const clip = {
      writeText: async (text: string) => {
        native.copyToClipboard!(String(text));
      },
      readText: async () => (typeof native.readClipboard === 'function' ? String(native.readClipboard()) : ''),
    };
    try {
      Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true });
    } catch {
      /* ignore */
    }
  }
} catch {
  /* ignore */
}

window.detent = createAndroidBridge();

// Hardware Back: close sheet/dialog/menu → pop pushed screen → Home tab → leave the app.
window.__detentBack = () => {
  try {
    const st = store.getState();
    if (st.addOpen) {
      store.closeAdd();
      return;
    }
    if (st.confirm) {
      store.closeConfirm();
      return;
    }
    if (document.querySelector('.menu')) {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      return;
    }
    if (st.pushed) {
      store.push(null);
      return;
    }
    if (st.tab !== 'home') {
      store.setTab('home');
      return;
    }
    window.DetentNative?.exitApp();
  } catch {
    /* ignore */
  }
};

createRoot(document.getElementById('root')!).render(<App />);
