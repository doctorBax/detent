import { flushSync } from 'react-dom';

export type NavTransitionKind = 'push' | 'pop';

type ViewTransitionLike = { finished: Promise<void>; skipTransition?: () => void };
type DocumentWithVT = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

let seq = 0;
let active: ViewTransitionLike | null = null;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Runs a navigation state update inside a same-document View Transition so the browser itself
 * snapshots the outgoing screen and animates push/pop like a native stack (old screen layers back
 * with parallax, new screen slides in from the edge) without keeping a second copy in the DOM.
 * Falls back to a plain synchronous update where View Transitions are unavailable.
 */
export function withNavTransition(kind: NavTransitionKind, update: () => void): void {
  if (typeof document === 'undefined') {
    update();
    return;
  }
  const doc = document as DocumentWithVT;
  if (typeof doc.startViewTransition !== 'function') {
    update();
    return;
  }
  // A tap during an in-flight transition interrupts it: jump the running animation to its end and
  // commit the next screen synchronously so rapid navigation never waits on the old animation.
  if (active) {
    const prev = active;
    active = null;
    try {
      prev.skipTransition?.();
    } catch {
      /* already finished */
    }
    flushSync(update);
    return;
  }
  const root = document.documentElement;
  const id = ++seq;
  // With Reduce Motion the transition still runs, but only as a 150 ms cross-fade.
  root.dataset.vt = prefersReducedMotion() ? 'fade' : kind;
  const clear = () => {
    if (seq === id) delete root.dataset.vt;
  };
  try {
    const tr = doc.startViewTransition(() => {
      flushSync(update);
    });
    active = tr;
    const done = () => {
      if (active === tr) active = null;
      clear();
    };
    tr.finished.then(done, done);
  } catch {
    clear();
    update();
  }
}
