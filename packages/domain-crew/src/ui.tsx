/// <reference path="./css.d.ts" />
import { useState, type ReactNode } from 'react';
import type { SurfaceApi } from '@directorcraft/surface';
import { reasons } from './reasons';
import type { RowState } from './model';
import './crew.css';

export const LIVE_STATUS = 'Live Kiro: not verified';

type Dispatched = ReturnType<SurfaceApi['dispatch']>;

/** The plain-words text of a rejection: argument problems ("Give the document a title.") when present, else the reason. */
export function explain(r: Dispatched): string {
  if (r.ok) return '';
  const issues = r.rejection.issues?.map((i) => i.replace(/^\w+: /, '')) ?? [];
  return issues.length ? issues.join(' ') : r.rejection.reason;
}

/** Dispatch through the surface and keep the plain-words error next to the panel that issued it (X4). */
export function useRun(api: SurfaceApi) {
  const [error, setError] = useState('');
  const run = (cmd: Parameters<SurfaceApi['dispatch']>[0]): Dispatched => {
    const r = api.dispatch(cmd);
    setError(explain(r));
    return r;
  };
  return { error, run, setError };
}

/** Boxed HUD panel using the surface's panel classes (beveled in Skeleton Crew, flat in Neutral). */
export function Boxed({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id: string }) {
  return (
    <section className="dc-panel crew-box" aria-label={title} data-testid={`crew-panel-${id}`}>
      <h3 className="dc-title crew-box-title">
        <span>{title}</span>
        {aside}
      </h3>
      {children}
    </section>
  );
}

export const ErrorLine = ({ text }: { text: string }) =>
  text ? (
    <span role="alert" className="crew-error" data-testid="crew-error">
      {text}
    </span>
  ) : null;

/** What a row is doing, in the words the spec uses for outcomes. */
export const stateWord = (s: RowState | string): string => (s === 'superseded' ? 'replaced' : s);
export const stateClass = (s: string): string => (s === 'confirmed' ? 'ok' : s === 'failed' ? 'bad' : s === 'queued' || s === 'cancelled' || s === 'superseded' || s === 'withdrawn' ? 'dim' : 'warn');

export const bytesText = (n: number): string => `${n.toLocaleString('en-US')} bytes`;
export { reasons };
