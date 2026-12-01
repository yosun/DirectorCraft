// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRuleset } from '../ruleset';
import { contrast } from '../render/color';
import { createTestWorld } from '../render/testWorld';
import { themeTokens } from '../render/themeFixture';
import { emit } from '../sim/entities';
import { entityKey } from '../sim/state';
import { ConnectedAlertFeed, ConnectedGameControls, ConnectedGameOver, ConnectedResourceBar, ConnectedSelectionPanel } from './connected';
import { AlertFeed, GameControls, GameOverOverlay, ProductionPanel, ResearchPanel, ResourceBar, SelectionPanel } from './panels';
import { gameOverModel, queueModel, researchModel, resourceBarModel, selectionModel, type AlertItem } from './selectors';

const rs = getRuleset('rts-fantasy');
afterEach(cleanup);

function world() {
  const w = createTestWorld();
  return { w, state: w.view.state() };
}

describe('ResourceBar', () => {
  it('shows each stockpile and the supply, and explains a full supply in words as well as colour', () => {
    const { state } = world();
    state.players[0]!.resources = { gold: 500, lumber: 250, oil: 0 };
    state.players[0]!.supply = { used: 12, cap: 12 };
    render(<ResourceBar model={resourceBarModel(state, rs, 0)} />);
    const bar = screen.getByRole('region', { name: 'Resources and supply' });
    expect(within(bar).getByText('500')).toBeTruthy();
    expect(bar.getAttribute('data-supply-blocked')).toBe('true');
    const supply = screen.getByRole('status');
    expect(supply.textContent).toContain('12 / 12');
    expect(supply.textContent).toContain('(full)');
    // The one-row top bar shows the short advice whole; the full sentence is the tooltip (G-RTS-160).
    expect(supply.textContent).toContain('Build a Granary.');
    expect(supply.textContent).not.toContain('to train more units');
    expect(within(supply).getByTitle('Food is full. Build a Granary to train more units.')).toBeTruthy();
    expect(supply.getAttribute('data-blocked')).toBe('true');
  });
});

describe('ResourceBar reserved supply (F-05)', () => {
  it('says how many food points queued units already hold', () => {
    const model = resourceBarModel(world().state, rs, 0);
    render(<ResourceBar model={{ ...model, supply: { ...model.supply, used: 6, cap: 8, reserved: 2, blocked: true } }} />);
    expect(screen.getByRole('status').textContent).toContain('6 / 8 (2 reserved)');
  });
});

describe('GameControls speed radios use roving focus', () => {
  const radiosOf = () => within(screen.getByRole('radiogroup', { name: 'Game speed' })).getAllByRole('radio');
  it('only the checked radio is a tab stop; arrows move focus and choose the speed, and wrap', () => {
    const onSpeed = vi.fn();
    render(<GameControls paused={false} speedPermille={1000} clock="0:00" onPause={() => {}} onSpeed={onSpeed} />);
    expect(radiosOf().map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
    radiosOf()[1]!.focus();
    fireEvent.keyDown(radiosOf()[1]!, { key: 'ArrowRight' });
    expect(onSpeed).toHaveBeenLastCalledWith(2000);
    expect(document.activeElement).toBe(radiosOf()[2]);
    fireEvent.keyDown(radiosOf()[1]!, { key: 'ArrowLeft' });
    expect(onSpeed).toHaveBeenLastCalledWith(500);
    fireEvent.keyDown(radiosOf()[0]!, { key: 'ArrowUp' });
    expect(onSpeed).toHaveBeenLastCalledWith(4000);
    fireEvent.keyDown(radiosOf()[4]!, { key: 'ArrowDown' });
    expect(onSpeed).toHaveBeenLastCalledWith(500);
    fireEvent.keyDown(radiosOf()[0]!, { key: 'End' });
    expect(onSpeed).toHaveBeenLastCalledWith(4000);
    fireEvent.keyDown(radiosOf()[0]!, { key: 'Home' });
    expect(onSpeed).toHaveBeenLastCalledWith(500);
  });
  it('with no speed checked the first radio is the tab stop', () => {
    render(<GameControls paused={false} speedPermille={1500} clock="0:00" onPause={() => {}} onSpeed={() => {}} />);
    expect(radiosOf().map((r) => r.tabIndex)).toEqual([0, -1, -1, -1, -1]);
  });
});

describe('SelectionPanel', () => {
  it('has an empty state that says what to do', () => {
    const { state } = world();
    render(<SelectionPanel model={selectionModel(state, rs, [], 0)} />);
    expect(screen.getByText(/Nothing is selected\. Click a unit or building/)).toBeTruthy();
    expect(screen.getByTestId('rts-selection').getAttribute('data-count')).toBe('0');
  });

  it('shows one unit in detail with named, valued progress bars', () => {
    const { w, state } = world();
    const u = w.spawnUnit('lumen-adept', 0, 10, 10);
    u.hp = 30;
    u.orders.push({ type: 'move', x: 5500, y: 6500, speedCap: 0 });
    render(<SelectionPanel model={selectionModel(state, rs, [entityKey(u)], 0)} />);
    expect(screen.getByRole('heading', { name: 'Lumen Adept' })).toBeTruthy();
    const hp = screen.getByRole('progressbar', { name: 'Hit points' });
    expect(hp.getAttribute('aria-valuenow')).toBe('30');
    expect(hp.getAttribute('aria-valuemax')).toBe('40');
    expect(hp.getAttribute('aria-valuetext')).toBe('30 of 40');
    expect(screen.getByRole('progressbar', { name: 'Energy' }).getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByRole('list', { name: 'Orders' }).textContent).toBe('Moving to tile 5, 6');
    expect(screen.getByText('4 arcane damage, range 4 tiles, every 1.4 s')).toBeTruthy();
  });

  it('a unit with no orders says how to give one', () => {
    const { w, state } = world();
    const u = w.spawnUnit('serf', 0, 10, 10);
    render(<SelectionPanel model={selectionModel(state, rs, [entityKey(u)], 0)} />);
    expect(screen.getByText('No orders. Right-click the map to send it somewhere.')).toBeTruthy();
  });

  it('multi-select: wireframes up to 24, overflow count, subgroup highlight, and click, Shift and Ctrl behaviour', () => {
    const { w, state } = world();
    const keys: string[] = [];
    for (let i = 0; i < 30; i++) keys.push(entityKey(w.spawnUnit(i < 10 ? 'serf' : 'shieldsman', 0, 10 + (i % 10), 10 + Math.floor(i / 10))));
    const onSelectOnly = vi.fn();
    const onRemove = vi.fn();
    const onSelectType = vi.fn();
    const onActiveGroup = vi.fn();
    render(<SelectionPanel model={selectionModel(state, rs, keys, 0, 'shieldsman')} {...{ onSelectOnly, onRemove, onSelectType, onActiveGroup }} />);
    const grid = screen.getByRole('list', { name: 'Selected units' });
    const wires = within(grid).getAllByRole('button');
    expect(wires).toHaveLength(24);
    expect(screen.getByTestId('rts-overflow').textContent).toBe('+6 more selected');
    expect(screen.getByTestId('rts-selection-summary').textContent).toBe('10 Serfs, 20 Shieldsmen selected');
    // serfs sort first and are not the active group; the first shieldsman wireframe is highlighted
    expect(wires[0]!.getAttribute('data-subgroup')).toBe('other');
    expect(wires[23]!.getAttribute('data-subgroup')).toBe('active');
    expect(wires.every((b) => (b.getAttribute('aria-label') ?? '').length > 20)).toBe(true);
    fireEvent.click(wires[3]!);
    expect(onSelectOnly).toHaveBeenCalledWith(wires[3]!.getAttribute('data-key'));
    fireEvent.click(wires[4]!, { shiftKey: true });
    expect(onRemove).toHaveBeenCalledWith(wires[4]!.getAttribute('data-key'));
    fireEvent.click(wires[5]!, { ctrlKey: true });
    expect(onSelectType).toHaveBeenCalledWith('serf');
    const groups = screen.getByRole('group', { name: /Unit types in the selection/ });
    const buttons = within(groups).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    fireEvent.click(buttons[0]!);
    expect(onActiveGroup).toHaveBeenCalledWith('serf');
  });
});

describe('SelectionPanel without its grid', () => {
  it('keeps the summary and the subgroup buttons when the surface already draws the wireframes', () => {
    const { w, state } = world();
    const keys = [entityKey(w.spawnUnit('serf', 0, 10, 10)), entityKey(w.spawnUnit('shieldsman', 0, 11, 10))];
    render(<SelectionPanel model={selectionModel(state, rs, keys, 0)} grid={false} />);
    expect(screen.queryByRole('list', { name: 'Selected units' })).toBeNull();
    expect(screen.getByTestId('rts-selection-summary').textContent).toBe('1 Serf, 1 Shieldsman selected');
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });
});

describe('ProductionPanel', () => {
  it('shows progress, cancels an item by index, sets the rally point', () => {
    const { w, state } = world();
    const hall = w.spawnBuilding('muster-hall', 0, 10, 10);
    hall.queue.push({ kind: 'train', def: 'shieldsman', progress: 90, total: 180, paid: { gold: 60 } }, { kind: 'train', def: 'bowman', progress: 0, total: 200, paid: { gold: 60, lumber: 30 } });
    const onCancel = vi.fn();
    const onSetRally = vi.fn();
    render(<ProductionPanel model={queueModel(state, rs, entityKey(hall), 0)} onCancel={onCancel} onSetRally={onSetRally} />);
    expect(screen.getByRole('list', { name: 'Production queue' })).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Shieldsman progress' }).getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText(/50 percent, 9.0 s left/)).toBeTruthy();
    expect(screen.getByText('waiting')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Bowman. You get 60 gold, 30 lumber back.' }));
    expect(onCancel).toHaveBeenCalledWith(1);
    expect(screen.getByTestId('rts-rally-text').textContent).toBe('No rally point. New units stay beside the building.');
    fireEvent.click(screen.getByRole('button', { name: 'Set rally point' }));
    expect(onSetRally).toHaveBeenCalledOnce();
  });

  it('empty states say what to do next, and a building that cannot train has no rally button', () => {
    const { w, state } = world();
    const hall = w.spawnBuilding('muster-hall', 0, 10, 10);
    const granary = w.spawnBuilding('granary', 0, 20, 10);
    const { rerender } = render(<ProductionPanel model={queueModel(state, rs, null, 0)} />);
    expect(screen.getByTestId('rts-queue-empty').textContent).toMatch(/Select a building/);
    rerender(<ProductionPanel model={queueModel(state, rs, entityKey(hall), 0)} />);
    expect(screen.getByTestId('rts-queue-empty').textContent).toMatch(/Pick a unit on the command card/);
    expect(screen.getByRole('button', { name: 'Set rally point' })).toBeTruthy();
    rerender(<ProductionPanel model={queueModel(state, rs, entityKey(granary), 0)} />);
    expect(screen.queryByRole('button', { name: 'Set rally point' })).toBeNull();
  });
});

describe('ResearchPanel', () => {
  it('lists options with a status in words, a reason for every one that cannot start, and starts the ready one', () => {
    const { w, state } = world();
    w.spawnBuilding('muster-hall', 0, 8, 8);
    const lore = w.spawnBuilding('lore-hall', 0, 12, 12);
    state.players[0]!.resources = { gold: 160, lumber: 100, oil: 0 };
    const onResearch = vi.fn();
    render(<ResearchPanel model={researchModel(state, rs, entityKey(lore), 0)} onResearch={onResearch} />);
    const ready = screen.getByRole('button', { name: 'Research Tempered Steel' });
    fireEvent.click(ready);
    expect(onResearch).toHaveBeenCalledWith('tempered-steel');
    const locked = screen.getByRole('button', { name: 'Research Reinforced Plate' });
    expect(locked.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('rts-option-reason-reinforced-plate').textContent).toBe('Needs Tempered Steel first.');
    expect(locked.getAttribute('aria-describedby')).toBe(screen.getByTestId('rts-option-reason-reinforced-plate').id);
    fireEvent.click(locked);
    expect(onResearch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('rts-option-tempered-steel').textContent).toContain('Ready');
    expect(screen.getByTestId('rts-option-reinforced-plate').textContent).toContain('Locked');
  });

  it('has an empty state with a next step', () => {
    const { state } = world();
    render(<ResearchPanel model={researchModel(state, rs, null, 0)} />);
    expect(screen.getByTestId('rts-research-empty').textContent).toMatch(/Select one of your buildings/);
  });
});

describe('AlertFeed', () => {
  const items: AlertItem[] = [
    { id: 2, tick: 90, time: '0:09', text: 'Crown Hall is ready.', severity: 'good', at: { x: 5000, y: 6000 } },
    { id: 1, tick: 50, time: '0:05', text: 'Your forces are under attack.', severity: 'danger', at: null },
  ];
  it('is a polite live log, lists items newest first, and jumps to the place of an alert', () => {
    const onJump = vi.fn();
    render(<AlertFeed items={items} onJump={onJump} />);
    const log = screen.getByRole('log', { name: 'Alert list' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(within(log).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['0:09Crown Hall is ready.Go there', '0:05Your forces are under attack.']);
    fireEvent.click(screen.getByRole('button', { name: 'Go to the place of this alert: Crown Hall is ready.' }));
    expect(onJump).toHaveBeenCalledWith(items[0]);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
  it('has an empty state', () => {
    render(<AlertFeed items={[]} />);
    expect(screen.getByText(/No alerts yet\. You are told here when you are attacked/)).toBeTruthy();
  });
});

describe('GameControls', () => {
  it('pauses, resumes, steps while paused, and picks a speed from a radio group', () => {
    const onPause = vi.fn();
    const onSpeed = vi.fn();
    const onStep = vi.fn();
    const { rerender } = render(<GameControls paused={false} speedPermille={1000} clock="4:12" onPause={onPause} onSpeed={onSpeed} onStep={onStep} />);
    const pause = screen.getByRole('button', { name: 'Pause' });
    expect(pause.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Step one tick' })).toBeNull();
    fireEvent.click(pause);
    expect(onPause).toHaveBeenCalledWith(true);
    const group = screen.getByRole('radiogroup', { name: 'Game speed' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false', 'false']);
    fireEvent.click(screen.getByRole('radio', { name: 'Speed 2\u00D7' }));
    expect(onSpeed).toHaveBeenCalledWith(2000);
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('Game time 4:12');
    rerender(<GameControls paused speedPermille={1000} clock="4:12" onPause={onPause} onSpeed={onSpeed} onStep={onStep} />);
    expect(screen.getByRole('button', { name: 'Resume' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Paused')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Step one tick' }));
    expect(onStep).toHaveBeenCalledOnce();
  });
});

describe('GameOverOverlay', () => {
  const model = () => {
    const { w, state } = world();
    w.spawnUnit('serf', 0, 10, 10);
    state.match = { status: 'ended', winnerTeam: 0, endedTick: 1830 };
    state.gameOver = { winners: [0], winnerTeam: 0, reason: 'elimination', tick: 1830 };
    state.players[1]!.alive = false;
    return gameOverModel(state, rs, 0)!;
  };

  it('is a modal dialog with the winner, the reason and a Play again button that has focus', () => {
    const onPlayAgain = vi.fn();
    render(<GameOverOverlay model={model()} onPlayAgain={onPlayAgain} />);
    const dlg = screen.getByRole('dialog', { name: 'Victory' });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.getAttribute('aria-describedby')).toBe(screen.getByTestId('rts-gameover-reason').id);
    expect(screen.getByTestId('rts-gameover-reason').textContent).toBe('Every opposing side was eliminated.');
    expect(screen.getByText('Game length 3:03.')).toBeTruthy();
    expect(screen.getByRole('row', { name: /p0 \(yours\)/ }).textContent).toContain('Won');
    expect(screen.getByRole('row', { name: /p1 \(enemy\)/ }).textContent).toContain('Eliminated');
    const again = screen.getByRole('button', { name: 'Play again' });
    expect(document.activeElement).toBe(again);
    fireEvent.click(again);
    expect(onPlayAgain).toHaveBeenCalledOnce();
  });

  it('keeps Tab inside the dialog', () => {
    render(<GameOverOverlay model={model()} onPlayAgain={() => {}} onClose={() => {}} />);
    const again = screen.getByRole('button', { name: 'Play again' });
    const keep = screen.getByRole('button', { name: 'Keep looking at the map' });
    keep.focus();
    fireEvent.keyDown(keep, { key: 'Tab' });
    expect(document.activeElement).toBe(again);
    fireEvent.keyDown(again, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(keep);
  });
});

describe('connected panels follow the engine', () => {
  it('the resource bar and supply update as the engine ticks', () => {
    const { w, state } = world();
    state.players[0]!.resources = { gold: 500, lumber: 0, oil: 0 };
    render(<ConnectedResourceBar engine={w.view} />);
    expect(screen.getByText('500')).toBeTruthy();
    act(() => {
      state.players[0]!.resources.gold = 340;
      w.view.step(1);
    });
    expect(screen.getByText('340')).toBeTruthy();
  });

  it('the selection panel drops a unit that dies', () => {
    const { w, state } = world();
    const u = w.spawnUnit('serf', 0, 10, 10);
    render(<ConnectedSelectionPanel engine={w.view} selection={[entityKey(u)]} />);
    expect(screen.getByRole('heading', { name: 'Serf' })).toBeTruthy();
    act(() => {
      delete state.entities[u.id];
      w.view.step(1);
    });
    expect(screen.getByText(/Nothing is selected/)).toBeTruthy();
  });

  it('the alert feed collects events and the controls and game over follow the clock and the match', () => {
    const { w, state } = world();
    render(
      <>
        <ConnectedAlertFeed engine={w.view} />
        <ConnectedGameControls engine={w.view} onPause={() => {}} onSpeed={() => {}} />
        <ConnectedGameOver engine={w.view} onPlayAgain={() => {}} />
      </>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => {
      emit(state, { type: 'alert', tick: state.tick, owner: 0, alert: 'under-attack', x: 3000, y: 4000 });
      w.view.setClock({ paused: true, speedPermille: 2000 });
      w.view.step(1);
    });
    expect(screen.getByText('Your forces are under attack.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Speed 2\u00D7' }).getAttribute('aria-checked')).toBe('true');
    act(() => {
      state.match = { status: 'ended', winnerTeam: 1, endedTick: state.tick };
      w.view.step(1);
    });
    expect(screen.getByRole('dialog', { name: 'Defeat' })).toBeTruthy();
  });
});

describe('theme, contrast and wording', () => {
  const css = readFileSync(join(import.meta.dirname, 'panels.css'), 'utf8');

  it('the stylesheet names no colour: only theme variables', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(/);
    const declared = [...css.matchAll(/(?:^|[;{\s])(?:color|background(?:-color)?|border(?:-color)?|outline|box-shadow)\s*:\s*([^;]+);/g)].map((m) => m[1] as string);
    for (const v of declared) expect(v, v).toMatch(/var\(--dc-|none|transparent|color-mix\(|inherit|\d+px (?:solid )?var|solid var/);
    expect(css).not.toMatch(/\b(?:white|black|red|green|blue|gray|grey|yellow|orange)\b\s*[;}]/);
  });

  it('text colours used on the panel reach 4.5:1 in both themes', () => {
    for (const theme of ['skeleton-crew', 'neutral'] as const) {
      const t = themeTokens(theme);
      for (const [name, c] of [['text', t.text], ['text-dim', t.textDim], ['ok', t.ok], ['bad', t.bad], ['warn', t.warn]] as const) expect(contrast(c, t.panel), `${theme} ${name} on panel`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keyboard: every control in every panel is a native button with a name', () => {
    const { w, state } = world();
    const keys = Array.from({ length: 4 }, (_, i) => entityKey(w.spawnUnit('serf', 0, 10 + i, 10)));
    const hall = w.spawnBuilding('muster-hall', 0, 20, 10);
    hall.queue.push({ kind: 'train', def: 'bowman', progress: 0, total: 200, paid: { gold: 60 } });
    render(
      <>
        <SelectionPanel model={selectionModel(state, rs, keys, 0)} />
        <ProductionPanel model={queueModel(state, rs, entityKey(hall), 0)} />
        <GameControls paused={false} speedPermille={1000} clock="0:00" onPause={() => {}} onSpeed={() => {}} />
      </>,
    );
    const interactive = [...document.querySelectorAll('button, [role=button], [tabindex]')];
    expect(interactive.length).toBeGreaterThan(8);
    for (const el of interactive) {
      expect(el.tagName, el.outerHTML).toBe('BUTTON');
      expect((el.getAttribute('aria-label') ?? el.textContent ?? '').trim().length, el.outerHTML).toBeGreaterThan(0);
      if (el.getAttribute('role') !== 'radio') expect((el as HTMLButtonElement).tabIndex).toBeGreaterThanOrEqual(0); // radios are roving: one tab stop per group
    }
  });

  it('no internal word reaches the screen', () => {
    const { w, state } = world();
    const u = w.spawnUnit('serf', 0, 10, 10);
    const hall = w.spawnBuilding('lore-hall', 0, 20, 10);
    state.players[0]!.resources = { gold: 0, lumber: 0, oil: 0 };
    render(
      <>
        <ResourceBar model={resourceBarModel(state, rs, 0)} />
        <SelectionPanel model={selectionModel(state, rs, [entityKey(u)], 0)} />
        <ResearchPanel model={researchModel(state, rs, entityKey(hall), 0)} />
        <ProductionPanel model={queueModel(state, rs, entityKey(hall), 0)} />
        <AlertFeed items={[]} />
      </>,
    );
    expect(document.body.textContent).not.toMatch(/\b(no-op|no-target|ineligible|undefined|NaN)\b/i);
  });
});
