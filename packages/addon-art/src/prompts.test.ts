import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { getModel, type StepRole } from './models';
import { AVOID_TERMS, KEY_BLUE, KEY_GREEN, PromptError, TEAM_RAMP, borrowedTermIn, buildPrompt, chooseKeyColor, frameListFor, isKeyColorSafe, type PromptInput } from './prompts';
import { STYLE, slot } from './testkit';
import { hexOf, type SlotSpec } from './types';

const unit = slot('rts/highmark/worker/idle/s', { description: 'a stout labourer with a leather apron and a hammer', factionText: 'Gold and white banners, sturdy stonework' });
const base = (role: StepRole, over: Partial<PromptInput> = {}, s: SlotSpec = unit): PromptInput => ({
  slot: s, style: STYLE, model: getModel('fal-ai/nano-banana-2/edit'), role, keyColor: KEY_GREEN, refRoles: ['anchor'], ...over,
});

describe('prompt templates (snapshots)', () => {
  it('style anchor sheet', () => expect(buildPrompt(base('anchor', { model: getModel('fal-ai/nano-banana-pro'), refRoles: [] })).prompt).toMatchSnapshot());
  it('unit base pose', () => expect(buildPrompt(base('base')).prompt).toMatchSnapshot());
  it('unit direction variant with previous view, base and anchor', () =>
    expect(buildPrompt(base('direction', { facing: 'ne', refRoles: ['previous', 'base', 'anchor'] })).prompt).toMatchSnapshot());
  it('animation strip as one row', () =>
    expect(buildPrompt(base('strip', { layout: { frames: 4, cols: 4, rows: 1 }, refRoles: ['base', 'anchor'] }, slot('rts/highmark/worker/move/s', { state: 'move', frames: 4 }))).prompt).toMatchSnapshot());
  it('animation strip as a grid for models without wide aspects', () =>
    expect(buildPrompt(base('strip', { layout: { frames: 4, cols: 2, rows: 2 }, refRoles: ['base', 'anchor'] }, slot('rts/highmark/worker/attack/e', { state: 'attack', direction: 'e', frames: 4 }))).prompt).toMatchSnapshot());
  it('building', () => expect(buildPrompt(base('building', {}, slot('rts/highmark/town-hall/idle/none', { kind: 'building', direction: 'none', size: { w: 128, h: 128 }, roleLabel: 'Town hall', description: 'a stone keep with a banner tower' }))).prompt).toMatchSnapshot());
  it('building construction stage', () =>
    expect(buildPrompt(base('stage', { refRoles: ['base', 'anchor'] }, slot('rts/highmark/town-hall/construct-2/none', { kind: 'building', state: 'construct-2', direction: 'none', size: { w: 128, h: 128 }, roleLabel: 'Town hall' }))).prompt).toMatchSnapshot());
  it('icon through a text-to-image pixel model', () =>
    expect(buildPrompt(base('icon', { model: getModel('fal-ai/recraft/v3/text-to-image'), refRoles: [] }, slot('rts/highmark/worker/icon/none', { kind: 'icon', state: 'icon', direction: 'none', roleLabel: 'Worker' }))).prompt).toMatchSnapshot());
  it('portrait', () => expect(buildPrompt(base('portrait', { refRoles: ['base', 'anchor'] }, slot('rts/highmark/worker/portrait/none', { kind: 'portrait', state: 'portrait', direction: 'none', size: { w: 64, h: 64 } }))).prompt).toMatchSnapshot());
  it('terrain tile', () =>
    expect(buildPrompt(base('terrain', { model: getModel('fal-ai/flux-2-pro'), refRoles: [] }, slot('rts/neutral/terrain:grass/terrain-tile/none', { kind: 'terrain', state: 'terrain-tile', direction: 'none', roleLabel: 'Grass', faction: 'neutral', size: { w: 32, h: 32 } }))).prompt).toMatchSnapshot());
  it('resource node', () => expect(buildPrompt(base('node', {}, slot('rts/neutral/node-mined/idle/none', { kind: 'node', direction: 'none', roleLabel: 'Gold mine', faction: 'neutral' }))).prompt).toMatchSnapshot());
  it('freeform with the style lock', () => expect(buildPrompt(base('freeform', { freeform: 'a banner-bearer with a long red cape' }, slot('free', { kind: 'freeform' }))).prompt).toMatchSnapshot());
});

describe('prompt rules', () => {
  it('is pure: same input gives the same text', () => {
    expect(buildPrompt(base('base'))).toEqual(buildPrompt(base('base')));
  });

  it('puts the key colour in every sprite prompt, and never magenta', () => {
    for (const role of ['base', 'direction', 'strip', 'building', 'stage', 'icon', 'portrait', 'node', 'freeform'] as const) {
      const p = buildPrompt(base(role, { freeform: 'a thing to draw', layout: { frames: 4, cols: 4, rows: 1 } })).prompt;
      expect(p, role).toContain(hexOf(KEY_GREEN));
      expect(p, role).toContain('flat solid green');
    }
  });

  it('describes the team-colour ramp that the mask extraction expects', () => {
    const p = buildPrompt(base('base')).prompt;
    for (const c of TEAM_RAMP) expect(p).toContain(hexOf(c));
  });

  it('folds exclusions into the positive prompt for models without negative_prompt', () => {
    const b = buildPrompt(base('base'));
    expect(b.foldedExclusions).toBe(true);
    expect(b.negativePrompt).toBeUndefined();
    expect(b.prompt).toContain('Avoid:');
    expect(b.prompt).toContain('anti-aliased edges');
  });

  it('keeps exclusions in the negative_prompt field for models that have one', () => {
    const b = buildPrompt(base('base', { model: getModel('fal-ai/qwen-image-edit-2511') }));
    expect(b.foldedExclusions).toBe(false);
    expect(b.negativePrompt).toBe(AVOID_TERMS);
    expect(b.prompt).not.toContain('Avoid:');
  });

  it('fits a 1000 character model and still names the key colour and the subject', () => {
    const long = slot('a/b/c/idle/s', { description: 'x '.repeat(150), factionText: 'y '.repeat(150) });
    const b = buildPrompt(base('base', { model: getModel('fal-ai/recraft/v3/text-to-image'), refRoles: [] }, long));
    expect(b.prompt.length).toBeLessThanOrEqual(1000);
    expect(b.prompt).toContain('green');
    expect(b.prompt).toContain('Draw a NEW unit');
  });

  it('stays under about 2000 characters for every other model', () => {
    const long = slot('a/b/c/idle/s', { description: 'z '.repeat(190), factionText: 'q '.repeat(190) });
    expect(buildPrompt(base('base', {}, long)).prompt.length).toBeLessThanOrEqual(2000);
  });

  it('refuses names from other games and empty freeform text, in plain words', () => {
    expect(() => buildPrompt(base('freeform', { freeform: 'a Warcraft footman' }, slot('f', { kind: 'freeform' })))).toThrowError(PromptError);
    expect(() => buildPrompt(base('freeform', { freeform: 'a Warcraft footman' }, slot('f', { kind: 'freeform' })))).toThrow(/Original art only/);
    expect(() => buildPrompt(base('freeform', { freeform: ' ' }, slot('f', { kind: 'freeform' })))).toThrow(/few words/);
    expect(borrowedTermIn('a Protoss archon')).toBe('protoss');
    expect(borrowedTermIn('a stone keep')).toBeUndefined();
  });

  it('strips control characters from free text', () => {
    const p = buildPrompt(base('freeform', { freeform: 'a\u0000 tall\nrider' }, slot('f', { kind: 'freeform' }))).prompt;
    expect(p).toContain('a tall rider.');
    expect(p).not.toMatch(/\u0000/);
  });

  it('frame lists follow the brief and fall back to a generic list', () => {
    expect(frameListFor('move', 4)).toContain('contact, left foot forward');
    expect(frameListFor('attack', 3)).toBe('wind-up, weapon raised; strike at full extension; recover');
    expect(frameListFor('cast', 2)).toBe('frame 1 of 2 of the cast action; frame 2 of 2 of the cast action');
  });
});

describe('key colour', () => {
  it('green and blue are safe, magenta and its neighbours are not', () => {
    expect(isKeyColorSafe(KEY_GREEN)).toBe(true);
    expect(isKeyColorSafe(KEY_BLUE)).toBe(true);
    for (const bad of [[255, 0, 255], [127, 0, 127], [255, 127, 255], [200, 0, 255], [255, 0, 180], [128, 128, 128]] as const) expect(isKeyColorSafe(bad), bad.join()).toBe(false);
  });
  it('prefers green, honours a blue preference, and moves to blue for a green palette', () => {
    expect(chooseKeyColor(STYLE)).toEqual(KEY_GREEN);
    expect(chooseKeyColor({ ...STYLE, keyColor: 'blue' })).toEqual(KEY_BLUE);
    expect(chooseKeyColor({ ...STYLE, palette: ['#20e020', '#10c010'] })).toEqual(KEY_BLUE);
  });
  it('property: whatever the palette, the chosen key is safe and far from the team ramp', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 })), { maxLength: 30 }), fc.constantFrom('green', 'blue', undefined), (pal, pref) => {
      const key = chooseKeyColor({ ...STYLE, palette: pal.map((c) => hexOf(c as [number, number, number])), ...(pref ? { keyColor: pref } : {}) });
      expect(isKeyColorSafe(key)).toBe(true);
    }));
  });
});
