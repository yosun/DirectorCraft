import { describe, expect, it } from 'vitest';
import { IRREVERSIBLE_NOTE, registerAws } from './index';

const reg = registerAws();
const cap = (id: string) => reg.capabilities!.find((c) => c.id === id)!;

describe('surface hooks (describe, irreversible, inspector)', () => {
  it('every capability with a note is registered irreversible with that sentence; the others are not', () => {
    for (const c of reg.capabilities!) expect(c.irreversible).toBe(IRREVERSIBLE_NOTE[c.id]);
    expect(cap('advance-simulator').irreversible).toBeUndefined();
    expect(cap('reinforce').irreversible).toMatch(/^Cannot be undone/);
  });
  it('capacity commands describe themselves with the real size, the others keep their label', () => {
    expect(cap('reinforce').describe?.({ size: 4 } as never)).toBe('Reinforce to 4');
    expect(cap('reinforce').describe?.({} as never)).toBe('Reinforce to 3');
    expect(cap('scale-in').describe?.({ size: 1 } as never)).toBe('Scale in to 1');
    expect(cap('terminate').describe?.({} as never)).toBe('Terminate unit');
    expect(cap('create-bucket').describe).toBeUndefined();
  });
  it('asks the surface to hide the generic inspector grid', () => {
    const r = reg.resources!.find((x) => x.kind === 'surface-inspector');
    expect(r?.data).toEqual({ hideGrid: true });
  });
});
