import type { ResourceRegistration } from '@directorcraft/core';
import type { CommandShortcut, DomainHelp, RESOURCE_KIND, SurfaceInspectorSpec, SurfacePanelSpec, SurfaceProbeSpec } from '@directorcraft/surface';

/**
 * Surface resource builders, inlined so registering this domain imports nothing at runtime from the surface package:
 * the minimal-host test and any headless core test stay free of the React shell. Shapes mirror the builders in
 * `@directorcraft/surface` (panel/shortcut/probe); the `satisfies` clauses fail typecheck if the kinds drift.
 */
const KIND_PANEL = 'surface-panel' satisfies typeof RESOURCE_KIND.panel;
const KIND_SHORTCUT = 'surface-shortcut' satisfies typeof RESOURCE_KIND.shortcut;
const KIND_PROBE = 'surface-probe' satisfies typeof RESOURCE_KIND.probe;
const KIND_HELP = 'surface-help' satisfies typeof RESOURCE_KIND.help;
const KIND_INSPECTOR = 'surface-inspector' satisfies typeof RESOURCE_KIND.inspector;

export const panel = (spec: SurfacePanelSpec): ResourceRegistration => ({ id: `panel:${spec.id}`, kind: KIND_PANEL, label: spec.title, data: spec });
export const shortcut = (spec: CommandShortcut): ResourceRegistration => ({ id: `shortcut:${spec.id}`, kind: KIND_SHORTCUT, data: spec });
export const probe = (spec: SurfaceProbeSpec): ResourceRegistration => ({ id: `probe:${spec.name}`, kind: KIND_PROBE, data: spec });
export const help = (spec: DomainHelp): ResourceRegistration => ({ id: 'help:main', kind: KIND_HELP, data: spec });
export const inspector = (spec: SurfaceInspectorSpec): ResourceRegistration => ({ id: 'inspector:main', kind: KIND_INSPECTOR, data: spec });
