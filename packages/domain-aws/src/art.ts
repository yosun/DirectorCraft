import type { ArtRef } from '@directorcraft/core';
import { awsArt } from './render/svgArt';
import { assetPack } from './render/pack';
import { spriteUrl } from './render/sprites';
import { assetIdOf, pictureFor, plateFor } from './ui/plate';

/**
 * Archetype art {world, portrait, inspector}.
 * The portrait and inspector picture of a resource are the registry sprite when this build and asset pack carry it, else a neutral
 * labelled plate: never the surface's skull. They are getters, so a sprite that finishes loading after registration is used the next
 * time the surface draws (the load starts here, at registration).
 */
const provided: Readonly<Record<string, ArtRef>> = awsArt;

export const art = (key: string): ArtRef => {
  const base = provided[key];
  const id = assetIdOf(key);
  spriteUrl(id);
  return {
    get world() {
      const pack = assetPack.get();
      const cutout = pack === 'industrial' || pack === 'classic-study' ? spriteUrl(id) : undefined;
      return cutout ?? base?.world ?? plateFor(key);
    },
    get portrait() {
      return pictureFor(key);
    },
    get inspector() {
      const pack = assetPack.get();
      if ((pack === 'industrial' || pack === 'classic-study') && spriteUrl(id)) return pictureFor(key);
      return base?.inspector ?? pictureFor(key);
    },
  };
};
