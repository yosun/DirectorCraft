import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ImageServicePanel, type ImageServiceLike } from './index';

afterEach(cleanup);

function fake(blocked: string | null = null) {
  let has = false;
  let remembered = false;
  const listeners = new Set<() => void>();
  let snap = { hasKey: false, remembered: false };
  const emit = () => {
    snap = { hasKey: has, remembered };
    listeners.forEach((l) => l());
  };
  const saved: { key: string; remember: boolean }[] = [];
  const svc: ImageServiceLike = {
    modelLabel: 'Test model',
    keyLabel: 'test key',
    access: () => snap,
    subscribe: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    saveKey(key, remember) {
      if (key.length < 8) return 'The key is too short.';
      saved.push({ key, remember });
      has = true;
      remembered = remember;
      emit();
      return null;
    },
    forgetKey() {
      has = false;
      remembered = false;
      emit();
    },
    blockedReason: () => Promise.resolve(blocked),
  };
  return { svc, saved };
}

describe('ImageServicePanel (shared by every vertical that draws pictures)', () => {
  it('says what draws the pictures, saves a key, shows where it is kept, and forgets it', async () => {
    const { svc, saved } = fake();
    render(<ImageServicePanel service={svc} />);
    expect(screen.getByText(/drawn by Test model with your own key/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save key' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText('test key'), { target: { value: 'abcdefgh1234' } });
    fireEvent.click(screen.getByLabelText('Remember in this browser'));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save key' })));
    expect(saved).toEqual([{ key: 'abcdefgh1234', remember: true }]);
    expect(screen.getByTestId('image-service-key-state').textContent).toBe('test key saved in this browser.');
    expect(screen.queryByLabelText('test key')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Forget key' }));
    expect(screen.getByLabelText('test key')).toBeTruthy();
  });

  it('shows a problem with the key in words and passes it up; shows the policy block as an alert', async () => {
    const { svc } = fake('This site blocks it.');
    const seen: string[] = [];
    render(<ImageServicePanel service={svc} onError={(w) => seen.push(w)} />);
    await act(async () => void (await Promise.resolve()));
    expect(screen.getByTestId('image-service-blocked').textContent).toBe('This site blocks it.');
    fireEvent.change(screen.getByLabelText('test key'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    expect(screen.getByText('The key is too short.')).toBeTruthy();
    expect(seen).toEqual(['The key is too short.']);
  });
});
