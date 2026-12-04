/**
 * Shared pieces of the AWSCraft panels (stream UI): the stylesheet, the support label, small formatters and two hooks.
 * Colours are theme variables only (`--dc-*`).
 * shortcut: one <style> element injected by the first mounted panel, like panels.tsx does, because domain packages ship as TS sources with no CSS pipeline.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { StateView } from '@directorcraft/core';
import type { SurfaceApi } from '@directorcraft/surface';
import { flyToEntity } from '../filter/cameraBridge';
import { liveStatus, subscribeLiveStatus, type LiveStatus } from '../live';
import type { Support } from '../world/contract';

export const UI_CSS = `
.awsui { font-size: 12px; }
.awsui h3, .awsui h4 { margin: 0 0 4px; }
.awsui button { font: inherit; }
.awsui .dim { color: var(--dc-text-dim); }
.awsui .row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.awsui ul, .awsui ol { margin: 2px 0; padding-left: 16px; }
.awsui .tag { display: inline-block; border: 1px solid var(--dc-panel-edge); border-radius: 99px; padding: 0 7px; font-size: 11px; line-height: 16px; color: var(--dc-text); background: var(--dc-world-bg); white-space: nowrap; }
.awsui .tag[data-tone='ok'] { border-color: var(--dc-ok); color: var(--dc-ok); }
.awsui .tag[data-tone='warn'] { border-color: var(--dc-warn); color: var(--dc-warn); }
.awsui .tag[data-tone='bad'] { border-color: var(--dc-bad); color: var(--dc-bad); }
.awsui .tag[data-tone='agent'] { border-color: var(--dc-target); color: var(--dc-target); }
.awsui .linkbtn { background: none; border: 0; padding: 0; color: var(--dc-accent); text-decoration: underline; cursor: pointer; text-align: left; }
.awsui .linkbtn:focus-visible, .awsui .tab:focus-visible { outline: 2px solid var(--dc-select); outline-offset: 1px; }
.awsui .bad { color: var(--dc-bad); }
.awsui .warn { color: var(--dc-warn); }
.awsui .ok { color: var(--dc-ok); }
.awsui .field { display: grid; grid-template-columns: minmax(70px, 40%) minmax(0, 1fr); gap: 2px 8px; align-items: center; margin: 2px 0; }
.awsui .field input, .awsui .field select { min-width: 0; font: inherit; background: var(--dc-world-bg); color: var(--dc-text); border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 2px 4px; }
.awsui .field .why { grid-column: 1 / -1; font-size: 11px; color: var(--dc-text-dim); }
.awsui .err { color: var(--dc-bad); font-size: 11px; grid-column: 1 / -1; }
.awsui .box { border: 1px solid var(--dc-panel-edge); border-radius: var(--dc-radius); padding: 4px 6px; margin: 4px 0; background: var(--dc-world-bg); }
.awsui .box[data-tone='warn'] { border-color: var(--dc-warn); }
.awsui .box[data-tone='bad'] { border-color: var(--dc-bad); }
.awsui .box[data-tone='agent'] { border-color: var(--dc-target); }
.awsui .progress { height: 5px; border: 1px solid var(--dc-panel-edge); background: var(--dc-world-bg); margin: 2px 0; }
.awsui .progress > i { display: block; height: 100%; background: var(--dc-warn); }
.awsui .progress[data-state='done'] > i { background: var(--dc-ok); }
.awsui .progress[data-state='failed'] > i { background: var(--dc-bad); }
.awsui .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.awsui table { border-collapse: collapse; width: 100%; font-size: 11px; }
.awsui th, .awsui td { text-align: left; padding: 1px 4px 1px 0; vertical-align: top; }
.awsui th { color: var(--dc-text-dim); font-weight: 600; }
`;
export const UiStyle = () => <style data-testid="aws-ui-style">{UI_CSS}</style>;

/** Support label shown next to a command. `read-only` / `unsupported` / `simulated` / `implemented`, exactly as the ontology says. */
export const SUPPORT_TEXT: Readonly<Record<Support, string>> = {
  implemented: 'implemented',
  simulated: 'simulated',
  'read-only': 'read-only',
  unsupported: 'unsupported',
};
export const SUPPORT_MEANING: Readonly<Record<Support, string>> = {
  implemented: 'Runs against the real thing in this build.',
  simulated: 'Runs only against the Local simulator in this build.',
  'read-only': 'Can be observed, not changed.',
  unsupported: 'Not offered.',
};
export function SupportTag({ support }: { support: Support }): ReactNode {
  return (
    <span className="tag" data-testid={`support-${support}`} data-tone={support === 'unsupported' ? 'bad' : support === 'read-only' ? 'warn' : undefined} title={SUPPORT_MEANING[support]}>
      {SUPPORT_TEXT[support]}
    </span>
  );
}

/** "$12.50", "+$3.00/month", "-$1.20/month". Whole dollars when the cents are zero. */
export const usd = (n: number): string => `$${Math.abs(n).toFixed(n % 1 === 0 ? 0 : 2)}`;
export const signedMonthly = (n: number): string => (n === 0 ? 'no change in monthly cost' : `${n > 0 ? '+' : '-'}${usd(n)} per month`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The type name a person reads: "EC2 Instance". */
export const spacedType = (cfnType: string): string => cfnType.split('::').slice(1).join(' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');

/** Fly the camera to a resource and select it. Falls back to selecting only when no map is showing. */
export function goTo(api: Pick<SurfaceApi, 'view' | 'select'>, id: string): void {
  flyToEntity(api.view, id);
  api.select([id]);
}

/** The live status, re-read when the session changes. */
export function useLiveStatus(): LiveStatus {
  const [s, setS] = useState<LiveStatus>(() => liveStatus());
  useEffect(() => {
    setS(liveStatus());
    return subscribeLiveStatus(() => setS(liveStatus()));
  }, []);
  return s;
}

/** Name of an entity for text. */
export const nameOf = (view: Pick<StateView, 'entity'>, id: string | undefined): string => (id ? (view.entity(id)?.label ?? id) : '');

/** One polite live region per panel: say something and screen readers announce it. */
export function useAnnouncer(): [string, (text: string) => void] {
  const [text, setText] = useState('');
  return [text, setText];
}
