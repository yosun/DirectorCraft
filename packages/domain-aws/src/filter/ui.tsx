/** Shared pieces of the filter panels: stylesheet, a resource icon, and small helpers. Colours come from theme tokens only. */
import { useId, useState, type ReactNode } from 'react';
import type { Entity } from '@directorcraft/core';
import { art } from '../art';
import { worldProps } from './facets';

/**
 * Theme-only styling (CSS variables), injected by the panels. Domain-scoped.
 * shortcut: a <style> element instead of a CSS import, because domain packages ship as TS sources with no CSS pipeline (same as panels.tsx).
 */
const FILTER_CSS = `
.awf-search { position: relative; display: inline-flex; flex-direction: column; min-width: 220px; max-width: 340px; flex: 1 1 220px; }
.awf-search input[role='combobox'] { width: 100%; box-sizing: border-box; font: inherit; color: var(--dc-text); background: var(--dc-world-bg); border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 3px 6px; }
.awf-pop { position: absolute; top: 100%; left: 0; z-index: 30; margin-top: 2px; padding: 4px; min-width: 300px; background: var(--dc-panel); border: 1px solid var(--dc-accent); border-radius: var(--dc-radius); display: flex; flex-direction: column; gap: 4px; }
.awf-results { margin: 0; padding: 2px; list-style: none; max-height: 320px; overflow: auto; }
.awf-result { display: grid; grid-template-columns: 22px 1fr; gap: 2px 6px; align-items: center; padding: 3px 4px; cursor: pointer; color: var(--dc-text); border-radius: var(--dc-radius); }
.awf-result[aria-selected='true'] { outline: 2px solid var(--dc-accent); outline-offset: -2px; background: var(--dc-world-bg); }
.awf-result .awf-icon { grid-row: span 2; }
.awf-result b { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.awf-meta { color: var(--dc-text-dim); font-size: 11px; display: flex; flex-wrap: wrap; gap: 2px 8px; }
.awf-icon { width: 20px; height: 20px; object-fit: contain; display: inline-flex; align-items: center; justify-content: center; font-size: 9px; border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); color: var(--dc-text); background: var(--dc-world-bg); overflow: hidden; }
.awf-health { border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 0 4px; color: var(--dc-text); }
.awf-health[data-health='critical'] { border-color: var(--dc-bad); }
.awf-health[data-health='warning'] { border-color: var(--dc-warn); }
.awf-health[data-health='healthy'] { border-color: var(--dc-ok); }
.awf-status { color: var(--dc-text-dim); font-size: 11px; min-height: 14px; }
.awf-bar { padding: 6px 8px; display: flex; flex-direction: column; gap: 6px; flex: none; color: var(--dc-text); }
.awf-bar h4, .awf-bar h5 { margin: 0; font-size: 12px; }
.awf-row { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.awf-bar input[type='text'], .awf-bar input:not([type]), .awf-bar select { font: inherit; color: var(--dc-text); background: var(--dc-world-bg); border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 2px 4px; min-width: 0; box-sizing: border-box; }
.awf-query { width: 100%; font-family: inherit; }
.awf-query[aria-invalid='true'] { border-color: var(--dc-bad); }
.awf-error { color: var(--dc-text); border-left: 3px solid var(--dc-bad); padding-left: 6px; font-size: 12px; }
.awf-chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 1px 2px 1px 6px; background: var(--dc-world-bg); max-width: 100%; }
.awf-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.awf-chip button { all: unset; cursor: pointer; padding: 0 5px; border-radius: var(--dc-radius); }
.awf-chip button:focus-visible { outline: 2px solid var(--dc-accent); }
.awf-join { color: var(--dc-text-dim); font-size: 11px; }
.awf-summary { border: 1px solid var(--dc-panel-edge); border-radius: 99px; padding: 0 8px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dc-text-dim); font-size: 11px; }
.awf-toggle { padding: 1px 8px; }
.awf-ghost { border: 1px solid var(--dc-warn); border-radius: var(--dc-radius); padding: 1px 6px; color: var(--dc-text); }
.awf-empty { border: 1px dashed var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 6px; }
.awf-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.awf-list li { display: flex; gap: 4px; align-items: center; }
.awf-list li > .dc-btn:first-child { flex: 1; text-align: left; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.awf-bar .dc-btn[aria-disabled='true'] { border-style: dashed; opacity: 0.8; cursor: not-allowed; }
.awf-bar .dc-btn[aria-pressed='true'] { outline: 2px solid var(--dc-accent); }
.awf-form { display: grid; grid-template-columns: auto 1fr; gap: 4px 6px; align-items: center; border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 6px; }
.awf-form label { color: var(--dc-text-dim); font-size: 11px; }
.awf-hint { color: var(--dc-text-dim); font-size: 11px; }
.awf-bar details summary { cursor: pointer; }
.awf-bar summary:focus-visible, .awf-bar button:focus-visible, .awf-bar input:focus-visible, .awf-bar select:focus-visible, .awf-search input:focus-visible { outline: 2px solid var(--dc-accent); outline-offset: 1px; }
.awf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (prefers-reduced-motion: no-preference) { .awf-result, .awf-chip { transition: none; } }
`;
export const FilterStyle = () => <style data-testid="aws-filter-style">{FILTER_CSS}</style>;

const initials = (s: string): string => {
  const parts = s.replace(/^AWS::/, '').split(/[:\s_-]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : s.slice(0, 2)).toUpperCase();
};

/** Small decorative icon of a resource's type (art registry); letters when the art is not a picture. */
export function ResourceIcon({ entity }: { entity: Entity }): ReactNode {
  const [broken, setBroken] = useState(false);
  const src = art(entity.archetype).world;
  const kind = String(worldProps(entity)?.['cfnType'] ?? entity.props['resourceType'] ?? entity.archetype);
  if (!broken && /^(data:|https?:|\/|\.\/)/.test(src)) return <img className="awf-icon" src={src} alt="" aria-hidden="true" onError={() => setBroken(true)} />;
  return (
    <span className="awf-icon" aria-hidden="true">
      {initials(kind)}
    </span>
  );
}

/** "AWS::EC2::Instance" -> "EC2 Instance". Seeded entities: their resource type name. */
export function typeLabel(e: Entity): string {
  const t = worldProps(e)?.['cfnType'];
  if (typeof t === 'string') return t.replace(/^AWS::/, '').replace(/::/g, ' ');
  return typeof e.props['resourceType'] === 'string' ? e.props['resourceType'] : e.archetype;
}

/** A button that stays focusable and says why it does nothing (instead of a silent `disabled`): the reason is its tooltip and its accessible description. */
export function ReasonButton(props: { label: string; reason: string | null; onClick: () => void; pressed?: boolean; testId?: string }) {
  const hint = useId();
  const off = props.reason !== null;
  return (
    <>
      <button
        type="button"
        className="dc-btn"
        data-testid={props.testId}
        data-eligible={off ? 'false' : undefined}
        aria-disabled={off || undefined}
        aria-pressed={props.pressed}
        aria-describedby={off ? hint : undefined}
        title={props.reason ?? undefined}
        onClick={() => {
          if (!off) props.onClick();
        }}
      >
        {props.label}
      </button>
      {off && (
        <span id={hint} className="awf-sr">
          {props.reason}
        </span>
      )}
    </>
  );
}
