/** Small constructors that keep the ruleset data files readable. They return plain schema input; validation stays in the schema. */

export const arm = (armourType: string, value: number) => ({ armourType, value });

export type LayerId = 'ground' | 'air' | 'naval';

export const hit = (
  damageType: string,
  damage: number,
  cooldownTicks: number,
  rangeTiles: number,
  targets: LayerId[],
  more: { minRangeTiles?: number; splashRadiusTiles?: number; projectileSpeed?: number } = {},
) => ({ damageType, damage, cooldownTicks, rangeTiles, targets, ...more });
