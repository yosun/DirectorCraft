import { useEffect, useState } from 'react';
import { industrialVariantUrl, onSpriteLoaded } from '../render/sprites';
import { pictureFor, spriteSvg } from './plate';

/** The picture of a type: the registry sprite when this build and pack carry it, else a neutral plate. Decorative: the name is next to it. */
export function Picture({ artKey, industrialVariant }: { artKey: string; industrialVariant?: string }) {
  const [, tick] = useState(0);
  useEffect(() => onSpriteLoaded(() => tick((n) => n + 1)), []);
  const variant = industrialVariantUrl(industrialVariant);
  const picture = variant ? spriteSvg(variant, artKey) : pictureFor(artKey);
  return <span className="aws-pic" data-testid="aws-pic" aria-hidden="true" dangerouslySetInnerHTML={{ __html: picture }} />;
}
