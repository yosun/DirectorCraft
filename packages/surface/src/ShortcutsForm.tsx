import { memo, useState } from 'react';

/**
 * The typed command shortcuts box. It owns the text being typed, so a keystroke re-renders this form and nothing else on the surface
 * (G-RTS-67). `onSubmit` gets the trimmed text; the box clears when it was non-empty.
 */
export const ShortcutsForm = memo(function ShortcutsForm({ placeholder, onSubmit }: { readonly placeholder: string; readonly onSubmit: (text: string) => void }) {
  const [typed, setTyped] = useState('');
  return (
    <form
      className="dc-shortcuts"
      onSubmit={(e) => {
        e.preventDefault();
        const text = typed.trim();
        if (!text) return;
        onSubmit(text);
        setTyped('');
      }}
    >
      <label htmlFor="dc-shortcuts-input" data-testid="shortcuts-label"><strong>Command shortcuts</strong></label>
      <input id="dc-shortcuts-input" data-testid="shortcuts-input" value={typed} placeholder={placeholder} onChange={(e) => setTyped(e.target.value)} />
      <button className="dc-btn" type="submit" data-testid="shortcuts-run">Run</button>
    </form>
  );
});
