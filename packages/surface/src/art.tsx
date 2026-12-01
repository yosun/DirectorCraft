import { useState } from 'react';
import type { ThemeId } from './contract';

/** Original skeletal crew portraits drawn for this project (INV-015). Colours come from CSS variables only. */
const bone = 'var(--dc-bone, currentColor)';
const ink = 'var(--dc-ink, #000)';
const cloth = 'var(--dc-accent, currentColor)';

function Skull({ children }: { children?: React.ReactNode }) {
  return (
    <>
      <path d="M32 8c-12 0-20 8-20 20 0 7 3 11 7 14v8h26v-8c4-3 7-7 7-14C52 16 44 8 32 8z" fill={bone} stroke={ink} strokeWidth="2" />
      <ellipse cx="23" cy="29" rx="6" ry="7" fill={ink} />
      <ellipse cx="41" cy="29" rx="6" ry="7" fill={ink} />
      <path d="M32 36l-3 6h6z" fill={ink} />
      <path d="M22 50v6M27 50v6M32 50v6M37 50v6M42 50v6" stroke={ink} strokeWidth="2" />
      {children}
    </>
  );
}

const PORTRAITS: readonly (() => React.JSX.Element)[] = [
  // bandana
  () => (
    <Skull>
      <path d="M12 20c8-8 32-8 40 0l-2 7c-10-5-26-5-36 0z" fill={cloth} stroke={ink} strokeWidth="2" />
    </Skull>
  ),
  // captain hat
  () => (
    <Skull>
      <path d="M10 18c4-10 40-10 44 0l-4 3H14z" fill={cloth} stroke={ink} strokeWidth="2" />
      <circle cx="32" cy="14" r="3" fill={bone} stroke={ink} strokeWidth="1.5" />
    </Skull>
  ),
  // headset
  () => (
    <Skull>
      <path d="M11 30c0-14 8-20 21-20s21 6 21 20" fill="none" stroke={cloth} strokeWidth="4" />
      <rect x="7" y="27" width="7" height="12" rx="3" fill={cloth} stroke={ink} strokeWidth="1.5" />
      <rect x="50" y="27" width="7" height="12" rx="3" fill={cloth} stroke={ink} strokeWidth="1.5" />
    </Skull>
  ),
  // helmet
  () => (
    <Skull>
      <path d="M13 26c0-12 8-18 19-18s19 6 19 18z" fill={cloth} stroke={ink} strokeWidth="2" />
      <path d="M32 8v12" stroke={ink} strokeWidth="2" />
    </Skull>
  ),
];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export function SkeletalPortrait({ seed }: { seed: string }) {
  const P = PORTRAITS[hash(seed) % PORTRAITS.length]!;
  return (
    <svg viewBox="0 0 64 64" role="img" aria-label="skeletal crew portrait" data-testid="skeleton-portrait" className="dc-art-svg">
      <P />
    </svg>
  );
}

function initials(label: string): string {
  const parts = label.trim().split(/[\s_-]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : label.slice(0, 2)).toUpperCase();
}

export const isInlineSvg = (s: string) => s.trimStart().startsWith('<svg');
export const isUrl = (s: string) => /^(data:|https?:|\/|\.\/|\.\.\/)/.test(s) || /\.(svg|png|jpe?g|webp|gif)$/i.test(s);

/**
 * Entity art. Inline <svg> markup, data: URI or an image URL; anything unresolved falls back to a themed glyph.
 * shortcut: inline SVG is injected as markup, so domains must only register art they author or bundle (trusted code).
 */
export function Art({ src, label, seed, themeId, kind }: { src?: string; label: string; seed: string; themeId: ThemeId; kind: 'world' | 'portrait' | 'inspector' }) {
  const [broken, setBroken] = useState(false);
  if (src && isInlineSvg(src)) return <span className="dc-art" data-art={kind} dangerouslySetInnerHTML={{ __html: src }} />;
  if (src && !broken && isUrl(src)) return <img className="dc-art" data-art={kind} src={src} alt={label} onError={() => setBroken(true)} />;
  if (themeId === 'skeleton-crew') return <span className="dc-art" data-art={kind}><SkeletalPortrait seed={seed} /></span>;
  return (
    <span className="dc-art dc-art-initials" data-art={kind} aria-label={label}>
      {initials(label)}
    </span>
  );
}

/** Small decorative icon for a command-card button: the picture when the reference resolves, else the first letters. The button's own text names it. */
export function Icon({ src, label }: { src?: string | undefined; label: string }) {
  const [broken, setBroken] = useState(false);
  if (src && isInlineSvg(src)) return <span className="dc-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: src }} />;
  if (src && !broken && isUrl(src)) return <img className="dc-icon" src={src} alt="" aria-hidden="true" onError={() => setBroken(true)} />;
  return (
    <span className="dc-icon dc-icon-text" aria-hidden="true">
      {initials(label)}
    </span>
  );
}

/** A decorative picture only: nothing when the reference is not a picture (a slot id is not) or does not load. It never draws letters, so it cannot differ from the words beside it. */
export function Picture({ src }: { src?: string | undefined }) {
  const [broken, setBroken] = useState(false);
  if (src && isInlineSvg(src)) return <span className="dc-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: src }} />;
  if (src && !broken && isUrl(src)) return <img className="dc-icon" src={src} alt="" aria-hidden="true" onError={() => setBroken(true)} />;
  return null;
}
