import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createCore, createCounterIds, createMemoryStore } from '@directorcraft/core';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorSurface, createSurfaceFixtureDomain, createSurfaceViewState } from './index';

afterEach(cleanup);
const mount = () => {
  const core = createCore({ registrations: [createSurfaceFixtureDomain()], clock: { now: () => 0 }, ids: createCounterIds(), store: createMemoryStore() });
  const vs = createSurfaceViewState('fx');
  vs.setHelp(true);
  render(<DirectorSurface core={core} theme="neutral" viewState={vs} />);
  return vs;
};

describe('first-run help is a dialog that holds focus (RA1 M-4)', () => {
  it('takes focus when it opens: "Got it" is where the first key press lands', () => {
    mount();
    expect(screen.getByTestId('help-panel').getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByTestId('help-dismiss'));
  });
  it('Tab and Shift+Tab stay inside it', () => {
    mount();
    const close = screen.getByTestId('help-close');
    const gotIt = screen.getByTestId('help-dismiss');
    fireEvent.keyDown(gotIt, { key: 'Tab' }); // Got it is the last stop: wraps to the first
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(gotIt);
  });
  it('on close with nothing focused before (first run) focus goes to the map; Esc closes it too', () => {
    const vs = mount();
    fireEvent.keyDown(screen.getByTestId('help-dismiss'), { key: 'Escape' });
    expect(vs.get().helpOpen).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId('viewport'));
  });
  it('opened with the ? button, closing returns focus to that button', () => {
    const vs = mount();
    act(() => vs.setHelp(false));
    const toggle = screen.getByTestId('help-toggle');
    toggle.focus();
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(screen.getByTestId('help-dismiss'));
    fireEvent.click(screen.getByTestId('help-dismiss'));
    expect(document.activeElement).toBe(toggle);
  });
});
