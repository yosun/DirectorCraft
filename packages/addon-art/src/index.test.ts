import { describe, expect, it } from 'vitest';
import { ADDON_ART_PACKAGE } from './index';

describe('addon-art skeleton', () => {
  it('exposes its package id from the public entry', () => {
    expect(ADDON_ART_PACKAGE).toBe('@directorcraft/addon-art');
  });
});
