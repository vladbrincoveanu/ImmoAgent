'use client';

import { useState } from 'react';

export function CopyButton({ text }: { text: string }) {
  const [state, set] = useState<'ready'|'copied'|'manual'>('ready');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      set('copied');
    } catch { set('manual'); }
  }
  return <div>
    <button className="sl-button" type="button" onClick={copy} aria-live="polite">
      {state === 'copied' ? 'Copied · Paste into your chat' : 'Copy for my AI'}
    </button>
    {state === 'manual' && <textarea aria-label="Select and copy for your chat" readOnly rows={5}
      autoFocus onFocus={e => e.currentTarget.select()} value={text} />}
  </div>;
}
