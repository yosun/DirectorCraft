import type { Ruleset } from '../ruleset';
import { orderPoint } from './overlays3d-orders';
import { projectileClass } from './overlays3d-geom';
import type { EngineState, Entity } from '../sim/state';

/**
 * The sim emits no event for "a hit landed" or "a spell was cast", only the cooldowns it starts. This reads them: a cooldown that
 * was just set (it is `cooldownTicks` ahead of the tick) and is newer than the one seen last time is an attack or a cast happening
 * now. Instant attacks (no projectile: melee, rifles) become hit sparks at the target; spells become a bolt and a pulse.
 * Shots with a projectile are not handled here: `ProjectileTracker` shows their impact. Runs once per tick, no allocation per call.
 */

interface AttackInfo {
  readonly instant: boolean;
  readonly cooldown: number;
  readonly cls: number;
}

/** Where a cast landed: the caster, the target point (tiles), and what spell. */
export interface CastHit {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  spellIndex: number;
}

const SLACK = 3;

export class CombatWatcher {
  private rules: Ruleset | null = null;
  private readonly attacks = new Map<string, AttackInfo>();
  private readonly spellIdx = new Map<string, number>();
  private readonly lastAttack = new Map<number, number>();
  private readonly lastCast = new Map<number, number>();
  private readonly castAim = new Map<number, { x: number; y: number }>();
  private readonly aim = { x: 0, y: 0 };
  private lastTick = -1;
  private scans = 0;
  readonly cast: CastHit = { fromX: 0, fromY: 0, toX: 0, toY: 0, spellIndex: 0 };

  private index(rs: Ruleset): void {
    this.rules = rs;
    this.attacks.clear();
    this.spellIdx.clear();
    for (const d of [...rs.units, ...rs.buildings]) {
      const a = (d as { attack?: { projectileSpeed: number; cooldownTicks: number; damageType: string } | null }).attack;
      if (a) this.attacks.set(d.id, { instant: a.projectileSpeed === 0, cooldown: a.cooldownTicks, cls: projectileClass(a.damageType) });
    }
    rs.spells.forEach((s, i) => this.spellIdx.set(s.id, i));
  }

  /**
   * Looks at the state once per tick. `onHit(x, y, cls)` for an instant attack landing, `onCast(hit)` for a spell resolving
   * (the `hit` object is reused: read it inside the callback).
   */
  scan(state: EngineState, rs: Ruleset, onHit: (x: number, y: number, cls: number) => void, onCast: (hit: CastHit) => void): void {
    if (state.tick === this.lastTick) return;
    if (state.tick < this.lastTick) this.reset();
    this.lastTick = state.tick;
    if (this.rules !== rs) this.index(rs);
    const tick = state.tick;
    const spells = rs.spells;
    for (const k in state.entities) {
      const e = state.entities[k] as Entity;
      if (e.kind !== 'unit' && e.kind !== 'building') continue;
      const cd = e.cooldowns;
      const atk = cd.attack;
      if (atk !== undefined) {
        const info = this.attacks.get(e.defId);
        if (info && info.instant && atk > (this.lastAttack.get(e.id) ?? -1) && atk - tick >= info.cooldown - SLACK) {
          const o = e.orders[0];
          if (o && o.type === 'attack' && orderPoint(o, state, this.aim)) onHit(this.aim.x, this.aim.y, info.cls);
        }
        this.lastAttack.set(e.id, atk);
      }
      if (e.kind !== 'unit') continue;
      const o0 = e.orders[0];
      if (o0 && o0.type === 'cast' && orderPoint(o0, state, this.aim)) {
        let a = this.castAim.get(e.id);
        if (!a) this.castAim.set(e.id, (a = { x: 0, y: 0 }));
        a.x = this.aim.x;
        a.y = this.aim.y;
      }
      for (let i = 0; i < spells.length; i++) {
        const s = spells[i] as Ruleset['spells'][number];
        const c = cd[s.id];
        if (c === undefined) continue;
        const key = e.id * 32 + i;
        if (c > (this.lastCast.get(key) ?? -1) && c - tick >= s.cooldownTicks - SLACK) {
          const a = this.castAim.get(e.id);
          this.cast.fromX = e.x / 1000;
          this.cast.fromY = e.y / 1000;
          this.cast.toX = s.target === 'self' || !a ? e.x / 1000 : a.x;
          this.cast.toY = s.target === 'self' || !a ? e.y / 1000 : a.y;
          this.cast.spellIndex = i;
          onCast(this.cast);
        }
        this.lastCast.set(key, c);
      }
    }
    if (++this.scans % 64 === 0) this.sweep(state);
  }

  private sweep(state: EngineState): void {
    for (const id of this.lastAttack.keys()) if (!state.entities[id]) this.lastAttack.delete(id);
    for (const id of this.castAim.keys()) if (!state.entities[id]) this.castAim.delete(id);
    for (const key of this.lastCast.keys()) if (!state.entities[Math.floor(key / 32)]) this.lastCast.delete(key);
  }

  reset(): void {
    this.lastAttack.clear();
    this.lastCast.clear();
    this.castAim.clear();
    this.lastTick = -1;
  }
}
