/** Map overlays, layer switches and arrange mode panels (stream RENDER). Registered by src/index.ts through `renderResources`. */
import type { DomainRegistration } from '@directorcraft/core';
import { surfacePanel } from '@directorcraft/surface/registrations';
import { LayersPanel } from './LayersPanel';

type Resources = NonNullable<DomainRegistration['resources']>;
export const renderResources: Resources = [surfacePanel({ id: 'aws-layers', title: 'Map layers', slot: 'minimap-extra', component: LayersPanel })];
