import { describe, expect, it } from 'vitest';
import { createCore, createCounterIds, createManualClock, createMemoryStore, type CommandInput, type Core, type EventStore } from '@directorcraft/core';
import { memoryImageStore } from '@directorcraft/shared';
import { buildFilmRegistration } from '../register';
import { objectsOf } from './model';
import { configureObjects, objectLibrary, sha256Id } from './library';

const mk = (store: EventStore = createMemoryStore()) => createCore({ registrations: [buildFilmRegistration()], clock: createManualClock(0), ids: createCounterIds(), store });
const box = { kind: 'primitive', shape: 'box', color: '#c9b79c' } as const;
const place = (id: string, args: Record<string, unknown>): CommandInput => ({ commandId: id, domain: 'film', capability: 'place-object', entityIds: [], args });
const reason = (r: ReturnType<Core['dispatch']>) => (r.ok ? null : [r.rejection.reason, ...(r.rejection.issues ?? [])].join(' '));

describe('3D objects: place, move, reshape, remove (authored, undoable, replayable)', () => {
  it('places a shape at a quantised floor point with defaults captured in the payload', () => {
    const core = mk();
    const h0 = core.probe.hash();
    expect(core.dispatch(place('p1', { x: 2.03, y: -1.97, name: '  Crate ', asset: box })).ok).toBe(true);
    const [o] = objectsOf(core.view());
    expect(o).toMatchObject({ id: 'p1:object', name: 'Crate', x: 2.05, y: -1.95, size: 1, rotation: 0, lift: 0, flip: false, editedBy: 'p1' });
    expect(core.undo('u1', 'p1').ok).toBe(true);
    expect(objectsOf(core.view())).toEqual([]);
    expect(core.probe.hash()).toBe(h0); // undo gives back the authored state from before
  });

  it('refuses off-stage points, empty names, out-of-range sizes, with plain words and no state change', () => {
    const core = mk();
    const h = core.probe.hash();
    expect(reason(core.dispatch(place('a', { x: 500, y: 0, name: 'Box', asset: box })))).toMatch(/off the stage/);
    expect(reason(core.dispatch(place('b', { x: 0, y: 0, name: ' ', asset: box })))).toMatch(/Give the object a name/);
    expect(reason(core.dispatch(place('c', { x: 0, y: 0, name: 'Box', asset: box, size: 99 })))).toMatch(/between 0.1 and 20/);
    expect(core.probe.hash()).toBe(h);
  });

  it('places a library file by hash: the journal carries the reference, never the bytes', () => {
    const core = mk();
    const ref = { kind: 'splat', id: 'sha256:0123456789abcdef0123', format: 'ply-splat', bytes: 1234, source: 'image', bounds: { min: [0, 0, 0], max: [1, 2, 1] } };
    expect(core.dispatch(place('f1', { x: 0, y: 0, name: 'Chair', asset: ref })).ok).toBe(true);
    expect(objectsOf(core.view())[0]).toMatchObject({ asset: ref, size: 1.5 });
    expect(JSON.stringify(core.getState()).length).toBeLessThan(20_000);
  });

  it('moves a group keeping its layout; right-click on a mark works; undo puts them back', () => {
    const core = mk();
    core.dispatch(place('p1', { x: 0, y: 0, name: 'A', asset: box }));
    core.dispatch(place('p2', { x: 2, y: 0, name: 'B', asset: box }));
    const ids = ['p1:object', 'p2:object'];
    expect(core.dispatch({ commandId: 'm1', domain: 'film', capability: 'move-object', entityIds: ids, target: { type: 'stage-point', x: 5, y: 3 }, args: {} }).ok).toBe(true);
    expect(objectsOf(core.view()).map((o) => [o.x, o.y])).toEqual([[4, 3], [6, 3]]);
    expect(core.dispatch({ commandId: 'm2', domain: 'film', capability: 'move-object', entityIds: ['p1:object'], target: { type: 'stage-point', mark: 'B' }, args: {} }).ok).toBe(true);
    expect(core.undo('um1', 'm1').ok).toBe(false); // p1 moved again since
    expect(core.undo('um2', 'm2').ok).toBe(true);
    expect(core.undo('um1b', 'm1').ok).toBe(true);
    expect(objectsOf(core.view()).map((o) => [o.x, o.y])).toEqual([[0, 0], [2, 0]]);
  });

  it('Move (performers) refuses a 3D object, and Move object refuses a performer', () => {
    const core = mk();
    core.dispatch(place('p1', { x: 0, y: 0, name: 'Crate', asset: box }));
    expect(core.dispatch({ commandId: 'x', domain: 'film', capability: 'move', entityIds: ['p1:object'], target: { type: 'stage-point', x: 1, y: 1 }, args: {}, shotTime: 0 }).ok).toBe(false);
    expect(core.dispatch({ commandId: 'y', domain: 'film', capability: 'move-object', entityIds: ['perf-1'], target: { type: 'stage-point', x: 1, y: 1 }, args: {} }).ok).toBe(false);
  });

  it('size and turn: changes only what is given, refuses a no-change request, undo restores', () => {
    const core = mk();
    core.dispatch(place('p1', { x: 0, y: 0, name: 'Crate', asset: box }));
    const id = ['p1:object'];
    expect(reason(core.dispatch({ commandId: 't0', domain: 'film', capability: 'transform-object', entityIds: id, args: {} }))).toMatch(/Nothing to change/);
    expect(reason(core.dispatch({ commandId: 't1', domain: 'film', capability: 'transform-object', entityIds: id, args: { size: 1 } }))).toMatch(/Nothing to change/);
    expect(core.dispatch({ commandId: 't2', domain: 'film', capability: 'transform-object', entityIds: id, args: { size: 2.5, rotation: 45, flip: true } }).ok).toBe(true);
    expect(objectsOf(core.view())[0]).toMatchObject({ size: 2.5, rotation: 45, flip: true, lift: 0, editedBy: 't2' });
    expect(core.undo('ut2', 't2').ok).toBe(true);
    expect(objectsOf(core.view())[0]).toMatchObject({ size: 1, rotation: 0, flip: false, editedBy: 'p1' });
  });

  it('remove then undo restores the object exactly; replay of the journal rebuilds the same state', () => {
    const store = createMemoryStore();
    const core = mk(store);
    core.dispatch(place('p1', { x: 1, y: 1, name: 'Crate', asset: box, rotation: 30 }));
    const before = JSON.stringify(objectsOf(core.view()));
    expect(core.dispatch({ commandId: 'r1', domain: 'film', capability: 'remove-object', entityIds: ['p1:object'], args: {} }).ok).toBe(true);
    expect(objectsOf(core.view())).toEqual([]);
    expect(core.undo('ur1', 'r1').ok).toBe(true);
    expect(JSON.stringify(objectsOf(core.view()))).toBe(before);
    const hash = core.probe.fullHash();
    const again = mk(store);
    expect(again.replay()).toBe(hash);
    expect(again.dispatch(place('p1', { x: 1, y: 1, name: 'Crate', asset: box, rotation: 30 })).replayed).toBe(true); // same id, same payload: no second object
    expect(objectsOf(again.view())).toHaveLength(1);
  });
});

describe('object library', () => {
  it('imports a file once by content hash, refuses what it cannot open, and keeps the index in its store', async () => {
    const store = memoryImageStore();
    configureObjects({ store });
    const obj = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    const a = await objectLibrary.importBytes(obj, 'tri.obj', 'import');
    expect(a).toMatchObject({ ok: true, known: false, asset: { name: 'tri', kind: 'mesh', format: 'obj', bytes: obj.length } });
    const b = await objectLibrary.importBytes(obj, 'copy.obj', 'import');
    expect(b).toMatchObject({ ok: true, known: true });
    expect(await objectLibrary.importBytes(new TextEncoder().encode('hello'), 'a.txt', 'import')).toMatchObject({ ok: false });
    expect(objectLibrary.state().assets).toHaveLength(1);
    expect((await store.keys()).sort()).toEqual(['__index__', await sha256Id(obj)].sort());
    // A fresh library over the same store finds the file again.
    configureObjects({ store: memoryImageStore() });
    configureObjects({ store });
    await objectLibrary.load();
    expect(objectLibrary.state().assets.map((x) => x.name)).toEqual(['tri']);
    expect(await objectLibrary.bytes(await sha256Id(obj))).toEqual(obj);
  });
});
