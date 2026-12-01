import { describe, expect, it } from 'vitest';
import type { DomainRegistration } from '@directorcraft/core';
import { Timeline, withTimelineWidget } from './index';

const provider = { id: 'p', duration: () => 1, tracks: () => [], retime: () => ({ domain: 'd', capability: 'c' }) };

describe('withTimelineWidget', () => {
  it('attaches the component to timeline-slot widgets and keeps the domain provider', () => {
    const reg: DomainRegistration = { domain: 'd', widgets: [{ id: 'timeline', title: 'T', slot: 'timeline', provider }, { id: 'other', title: 'O', slot: 'side' }] };
    const out = withTimelineWidget(reg);
    expect(out.widgets![0]).toMatchObject({ id: 'timeline', slot: 'timeline', provider, component: Timeline });
    expect(out.widgets![1]).toBe(reg.widgets![1]);
  });
  it('returns domains without a timeline widget unchanged', () => {
    const reg: DomainRegistration = { domain: 'crew' };
    expect(withTimelineWidget(reg)).toBe(reg);
  });
});
