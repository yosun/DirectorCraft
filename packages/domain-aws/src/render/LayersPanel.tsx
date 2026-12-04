import { useSyncExternalStore, type CSSProperties } from 'react';
import type { SurfacePanelProps } from '@directorcraft/surface';
import { LAYERS } from '../world/contract';
import { LAYER_STYLE } from './overlays';
import { buildScene } from './scene';
import { layerStore } from './viewStores';

const SHORT: Readonly<Record<(typeof LAYERS)[number], string>> = { containment: 'Cont', network: 'Net', membership: 'Memb', traffic: 'Traf', data: 'Data', invocation: 'Invo', security: 'Sec' };
const chip: CSSProperties = { padding: '0 4px', fontSize: 10, lineHeight: '16px', minWidth: 0, borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--dc-panel-edge)', borderRadius: 3, background: 'transparent', color: 'var(--dc-text)', cursor: 'pointer' };

/**
 * Surface slot `minimap-extra`: one switch per relationship layer, as small toggle chips (the slot is a few lines tall).
 * Switching a layer redraws edges only: no body moves. Arrange layout is a switch in the map controls (and the L key).
 */
export function LayersPanel({ api }: SurfacePanelProps) {
  const layers = useSyncExternalStore(layerStore.subscribe, layerStore.get);
  const scene = buildScene(api.view);
  return (
    <div data-testid="aws-layers" role="group" aria-label="Map layers" style={{ display: 'flex', flexWrap: 'wrap', gap: 2, padding: '3px 0 0' }}>
      {LAYERS.map((l) => {
        const present = scene.layersPresent.has(l);
        const on = layers[l];
        return (
          <button
            key={l}
            type="button"
            data-testid={`aws-layer-${l}`}
            aria-pressed={on}
            aria-label={`${LAYER_STYLE[l].label} layer`}
            title={`${LAYER_STYLE[l].label}: ${on ? 'shown' : 'hidden'}${present ? '' : ' (no relationships of this kind yet)'}`}
            onClick={() => layerStore.toggle(l)}
            style={{ ...chip, fontStyle: present ? 'normal' : 'italic', borderBottom: `3px ${LAYER_STYLE[l].dash.length ? 'dashed' : 'solid'} ${on ? `var(--dc-aws-layer-${l}, var(--dc-accent))` : 'transparent'}`, textDecoration: on ? 'none' : 'line-through' }}
          >
            {/* The DOM text is the full layer name (so the accessible name contains it); the chip shows only its first letters. */}
            <span style={{ display: 'inline-block', maxWidth: `${SHORT[l].length}ch`, overflow: 'hidden', whiteSpace: 'nowrap', verticalAlign: 'top' }}>{LAYER_STYLE[l].label}</span>
          </button>
        );
      })}
    </div>
  );
}
