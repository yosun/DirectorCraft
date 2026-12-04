// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import type { SurfaceApi } from '@directorcraft/surface';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFlyTo } from './cameraBridge';
import { filterResources } from './index';
import { FilterPanel, buildLeaf } from './FilterPanel';
import { SearchPanel } from './SearchPanel';
import { filterStore, pinStore } from './stores';
import { makeWorld } from './testWorld';
import { facet, text } from './types';

const w = makeWorld(30);
const view = w.view();

/** Both panels on one fake SurfaceApi, the way the surface mounts them (toolbar and side). */
function Harness({ select, start = [] }: { select?: (ids: readonly string[]) => void; start?: readonly string[] }) {
  const [selection, setSelection] = useState<readonly string[]>(start);
  const api = {
    domain: 'aws',
    view,
    selection,
    select: (ids: readonly string[]) => {
      select?.(ids);
      setSelection(ids);
    },
  } as unknown as SurfaceApi;
  return (
    <>
      <SearchPanel api={api} />
      <FilterPanel api={api} />
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('dc:aws:filters-open', '1'); // the bar is collapsed by default; these tests exercise it open (the collapsed state is tested below)
  filterStore.reload();
  pinStore.reload();
});
afterEach(() => {
  cleanup();
  filterStore.clear();
  pinStore.clear();
});

const box = () => screen.getByRole('combobox', { name: /search resources/i });
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });

describe('registration', () => {
  it('registers the search box in the toolbar and the filter bar in the side slot', () => {
    const panels = filterResources.map((r) => r.data as { id: string; slot: string });
    expect(panels.map((p) => [p.id, p.slot])).toEqual([['aws-search', 'toolbar'], ['aws-filters', 'side']]);
  });
});

describe('search box', () => {
  it('lists results with name, type, region and health, and exposes them as a listbox', () => {
    render(<Harness />);
    type('web-0');
    const list = screen.getByRole('listbox', { name: 'Search results' });
    const first = within(list).getAllByRole('option')[0]!;
    expect(first.textContent).toContain('web-0');
    expect(first.textContent).toContain('EC2 Instance');
    expect(first.textContent).toContain('us-west-2');
    expect(box().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('aws-search-status').textContent).toMatch(/results?\./);
  });

  it('arrow keys move, Enter flies the map and selects, Shift+Enter adds, Esc clears', () => {
    const fly = vi.fn();
    const off = registerFlyTo(fly);
    const select = vi.fn();
    render(<Harness select={select} />);
    type('api');
    const options = () => screen.getAllByRole('option');
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(options()[1]!.getAttribute('aria-selected')).toBe('true');
    expect(box().getAttribute('aria-activedescendant')).toBe(options()[1]!.id);
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(options().at(-1)!.getAttribute('aria-selected')).toBe('true'); // wraps

    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    const target = options()[0]!.getAttribute('data-entity')!;
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(select).toHaveBeenLastCalledWith([target]);
    const pos = w.entities.find((e) => e.id === target)!.props;
    expect(fly).toHaveBeenLastCalledWith(pos['x'], pos['y']);
    expect(screen.getByTestId('aws-search-status').textContent).toContain('Selected');

    fireEvent.keyDown(box(), { key: 'ArrowDown' }); // reopen
    const second = screen.getAllByRole('option')[1]!.getAttribute('data-entity')!;
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(select).toHaveBeenLastCalledWith([target, second]);

    fireEvent.keyDown(box(), { key: 'Escape' });
    expect((box() as HTMLInputElement).value).toBe('');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    off();
  });

  it('selects even when no map is showing, and says so', () => {
    const select = vi.fn();
    render(<Harness select={select} />);
    type('db-2');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('aws-search-status').textContent).toContain('Map is not showing');
  });

  it('clicking a result selects it', () => {
    const select = vi.fn();
    render(<Harness select={select} />);
    type('cache');
    fireEvent.click(screen.getAllByRole('option')[0]!);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('says when nothing matches and explains the disabled Filter button', () => {
    render(<Harness />);
    type('zzzzzz');
    expect(screen.getByTestId('aws-search-status').textContent).toBe('No resources match "zzzzzz".');
    const b = screen.getByTestId('aws-search-to-filter');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.getAttribute('title')).toContain('Nothing matches');
    fireEvent.click(b);
    expect(filterStore.get().filter.kind).toBe('and'); // unchanged: still the empty filter
  });

  it('does not touch the filter unless the user presses "Filter to these results"', () => {
    render(<Harness />);
    type('web');
    expect(filterStore.get().text).toBe('');
    fireEvent.click(screen.getByTestId('aws-search-to-filter'));
    expect(filterStore.get().filter).toEqual(text('web'));
    expect(screen.getByTestId('aws-ghost-chip').textContent).toMatch(/^\d+ ghosted by filter$/);
  });

  it('"/" focuses the box from the map, but not while typing elsewhere', () => {
    render(<Harness />);
    document.body.focus();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(box());
    const q = screen.getByTestId('aws-filter-query');
    q.focus();
    fireEvent.keyDown(q, { key: '/' });
    expect(document.activeElement).toBe(q);
  });

  it('"P" pins and unpins the selection; with nothing selected it does nothing', () => {
    render(<Harness start={['res-1', 'res-2']} />);
    fireEvent.keyDown(document.body, { key: 'p' });
    expect(pinStore.get().ids).toEqual(['res-1', 'res-2']);
    expect(screen.getByTestId('aws-pin').textContent).toBe('Unpin 2 selected (P)');
    fireEvent.keyDown(document.body, { key: 'P' });
    expect(pinStore.get().ids).toEqual([]);
    cleanup();
    render(<Harness />);
    fireEvent.keyDown(document.body, { key: 'p' });
    expect(pinStore.get().ids).toEqual([]);
  });
});

describe('filter bar', () => {
  it('starts with no ghost chip, an empty-world-safe layout and a reason on the Pin button', () => {
    render(<Harness />);
    expect(screen.queryByTestId('aws-ghost-chip')).toBeNull();
    const pin = screen.getByTestId('aws-pin');
    expect(pin.getAttribute('aria-disabled')).toBe('true');
    expect(pin.getAttribute('title')).toContain('Select a resource');
    expect(screen.getByTestId('aws-save-filter').getAttribute('title')).toContain('Set a filter first');
  });

  it('applies a preset: chip, ghost count and Show all', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Public exposure' }));
    expect(screen.getByTestId('aws-filter-query')).toHaveProperty('value', 'exposure:public');
    expect(screen.getAllByTestId('aws-filter-chip')).toHaveLength(1);
    const chip = screen.getByTestId('aws-ghost-chip');
    expect(Number(chip.textContent!.split(' ')[0])).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('aws-show-all'));
    expect(screen.queryByTestId('aws-ghost-chip')).toBeNull();
    expect(filterStore.get().text).toBe('');
  });

  it('shows the parse error with its position and keeps the last working filter', () => {
    render(<Harness />);
    const q = screen.getByTestId('aws-filter-query');
    fireEvent.change(q, { target: { value: 'region:us-west-2' } });
    fireEvent.change(q, { target: { value: 'region:us-west-2 colour:red' } });
    const err = screen.getByRole('alert');
    expect(err.textContent).toContain('"colour" is not a filter I know');
    expect(err.textContent).toContain('character 18');
    expect(q.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getAllByTestId('aws-filter-chip')).toHaveLength(1);
    fireEvent.change(q, { target: { value: 'region:us-west-2 health:critical' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByTestId('aws-filter-chip')).toHaveLength(2);
  });

  it('removes a chip', () => {
    render(<Harness />);
    fireEvent.change(screen.getByTestId('aws-filter-query'), { target: { value: 'env:prod cost>100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter env:prod' }));
    expect(filterStore.get().text).toBe('cost>100');
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter cost>100' }));
    expect(filterStore.get().text).toBe('');
  });

  it('builds a filter with the Add filter form, with AND, OR and NOT', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('aws-add-filter'));
    const submit = screen.getByTestId('aws-add-filter-submit');
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('aws-add-filter-problem').textContent).toContain('Enter a value');
    fireEvent.change(screen.getByLabelText('Filter by'), { target: { value: 'region' } });
    fireEvent.change(screen.getByTestId('aws-add-filter-value'), { target: { value: 'us-west-2' } });
    fireEvent.click(screen.getByTestId('aws-add-filter-submit'));
    expect(filterStore.get().text).toBe('region:us-west-2');

    fireEvent.change(screen.getByLabelText('Filter by'), { target: { value: 'lifecycle' } });
    fireEvent.change(screen.getByTestId('aws-add-filter-value'), { target: { value: 'stopped' } });
    fireEvent.click(screen.getByLabelText(/^Exclude/));
    fireEvent.click(screen.getByTestId('aws-add-filter-submit'));
    expect(filterStore.get().text).toBe('region:us-west-2 not:lifecycle:stopped');

    fireEvent.change(screen.getByLabelText('Combine with'), { target: { value: 'OR' } });
    fireEvent.change(screen.getByLabelText('Filter by'), { target: { value: 'health' } });
    fireEvent.change(screen.getByTestId('aws-add-filter-value'), { target: { value: 'critical' } });
    fireEvent.click(screen.getByTestId('aws-add-filter-submit'));
    expect(filterStore.get().text).toBe('region:us-west-2 not:lifecycle:stopped OR health:critical');
    expect(filterStore.get().filter.kind).toBe('or'); // AND binds tighter: (region AND not stopped) OR critical
  });

  it('builds number, tag and relation filters', () => {
    expect(buildLeaf({ field: 'monthlyCostUsd', op: 'gt', value: '200', tagKey: '', hops: '1', negate: false, join: 'AND' }, undefined)).toEqual({ problem: 'Pick what to filter by.' });
    const costDef = { key: 'monthlyCostUsd', label: 'c', type: 'number', defaultOp: 'eq', read: () => undefined } as const;
    expect(buildLeaf({ field: 'monthlyCostUsd', op: 'gt', value: '200', tagKey: '', hops: '1', negate: false, join: 'AND' }, costDef)).toEqual({ leaf: facet('monthlyCostUsd', 'gt', 200) });
    expect(buildLeaf({ field: 'monthlyCostUsd', op: 'gt', value: 'x', tagKey: '', hops: '1', negate: false, join: 'AND' }, costDef)).toEqual({ problem: 'Enter a number.' });
    expect(buildLeaf({ field: 'tag', op: 'eq', value: 'ana', tagKey: ' Owner ', hops: '1', negate: false, join: 'AND' }, undefined)).toEqual({ leaf: facet('tag:Owner', 'eq', 'ana') });
    expect(buildLeaf({ field: 'tag', op: 'exists', value: '', tagKey: 'Owner', hops: '1', negate: false, join: 'AND' }, undefined)).toEqual({ leaf: facet('tag:Owner', 'exists') });
    expect(buildLeaf({ field: 'related:in', op: 'eq', value: 'db', tagKey: '', hops: '3', negate: false, join: 'AND' }, undefined)).toMatchObject({ leaf: { kind: 'related', target: 'db', direction: 'in', hops: 3 } });
    expect(buildLeaf({ field: 'related:in', op: 'eq', value: 'db', tagKey: '', hops: '0', negate: false, join: 'AND' }, undefined)).toHaveProperty('problem');
  });

  it('saves, applies and deletes a named filter', () => {
    render(<Harness />);
    fireEvent.change(screen.getByTestId('aws-filter-query'), { target: { value: 'env:prod' } });
    fireEvent.change(screen.getByPlaceholderText('Name (optional)'), { target: { value: 'Prod only' } });
    fireEvent.click(screen.getByTestId('aws-save-filter'));
    const list = screen.getByTestId('aws-saved-filters');
    expect(within(list).getByRole('button', { name: 'Prod only' })).toBeTruthy();
    fireEvent.click(screen.getByTestId('aws-show-all'));
    expect(filterStore.get().text).toBe('');
    fireEvent.click(within(list).getByRole('button', { name: 'Prod only' }));
    expect(filterStore.get().text).toBe('env:prod');
    fireEvent.click(screen.getByRole('button', { name: 'Delete saved filter Prod only' }));
    expect(screen.queryByTestId('aws-saved-filters')).toBeNull();
  });

  it('pins the selection and lists pins with unpin buttons', () => {
    render(<Harness start={['res-3']} />);
    fireEvent.click(screen.getByTestId('aws-pin'));
    const list = screen.getByTestId('aws-pinned');
    expect(within(list).getByRole('button', { name: /^Unpin / })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: /^Unpin / }));
    expect(pinStore.get().ids).toEqual([]);
    fireEvent.click(screen.getByTestId('aws-pin'));
    fireEvent.click(screen.getByTestId('aws-clear-pins'));
    expect(pinStore.get().ids).toEqual([]);
  });

  it('shows an empty state with a next step when the filter matches nothing', () => {
    render(<Harness />);
    fireEvent.change(screen.getByTestId('aws-filter-query'), { target: { value: 'region:mars-1' } });
    const empty = screen.getByTestId('aws-filter-empty');
    expect(empty.textContent).toContain('Show all');
    fireEvent.click(within(empty).getByRole('button', { name: 'Show all' }));
    expect(screen.queryByTestId('aws-filter-empty')).toBeNull();
  });

  it('keeps working when storage is corrupt, and tells the user', () => {
    localStorage.setItem('dc:aws:filter', '{broken');
    localStorage.setItem('dc:aws:pins', '42');
    filterStore.reload();
    pinStore.reload();
    render(<Harness />);
    expect(screen.getAllByText(/unreadable and have been reset/)).toHaveLength(2);
    expect(screen.getByTestId('aws-filter-bar')).toBeTruthy();
    act(() => filterStore.setQuery('env:prod'));
    expect(screen.getAllByTestId('aws-filter-chip')).toHaveLength(1);
  });

  it('every control has an accessible name', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('aws-add-filter'));
    for (const el of [...screen.getByTestId('aws-filter-bar').querySelectorAll('input,select,button')]) {
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '';
      const labelled = (el as HTMLInputElement).labels?.length ? true : !!name;
      expect(labelled, el.outerHTML).toBe(true);
    }
  });
});

describe('collapsible bar', () => {
  it('is collapsed by default with a summary, opens with its toggle, and the choice is remembered', () => {
    localStorage.removeItem('dc:aws:filters-open');
    render(<Harness />);
    const toggle = screen.getByRole('button', { name: /Filters/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('aws-filter-query')).toBeNull();
    expect(screen.getByTestId('aws-filter-summary').textContent).toBe('No filter');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('aws-filter-query')).toBeTruthy();
    expect(localStorage.getItem('dc:aws:filters-open')).toBe('1');
  });

  it('shows the active filter and the ghost count while collapsed', () => {
    localStorage.removeItem('dc:aws:filters-open');
    filterStore.setQuery('health:critical');
    render(<Harness />);
    expect(screen.getByTestId('aws-filter-summary').textContent).toMatch(/^Filter: .*critical/);
    expect(screen.getByTestId('aws-ghost-chip').textContent).toMatch(/ghosted by filter/);
    expect(screen.queryByTestId('aws-filter-query')).toBeNull();
  });
});
