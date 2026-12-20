import { useState } from 'react';
import { Icon } from './Icon';
import { classNames } from '../lib/format';

/** Read text from the system clipboard through the bridge (with a browser fallback for dev/mock). */
export async function readClipboardText(): Promise<string> {
  try {
    if (typeof window !== 'undefined' && window.dizo?.readClipboard) return await window.dizo.readClipboard();
  } catch {
    /* fall through */
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) return await navigator.clipboard.readText();
  } catch {
    /* ignore */
  }
  return '';
}

/** Compact "Paste" affordance for form fields (reliable on macOS where Cmd+V can be swallowed). */
export function PasteButton({ onPaste, label, className }: { onPaste: (text: string) => void; label: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={classNames('field__paste', className)}
      aria-label={label}
      title={label}
      disabled={busy}
      onMouseDown={(e) => e.preventDefault()}
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (busy) return;
        setBusy(true);
        try {
          const text = await readClipboardText();
          if (text) onPaste(text);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Icon name="clipboard" size={14} stroke={1.8} />
      <span>{label}</span>
    </button>
  );
}
