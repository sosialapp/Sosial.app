import { describe, expect, it } from 'vitest';
import { pickPopup } from './popupPick';

const rows = [{ id: 'c' }, { id: 'b' }, { id: 'a' }]; // newest first

describe('pickPopup', () => {
  it('shows the newest popup the user has not seen', () => {
    expect(pickPopup(rows, [], [])?.id).toBe('c');
  });
  it('skips popups seen in the database or on this device', () => {
    expect(pickPopup(rows, ['c'], [])?.id).toBe('b');
    expect(pickPopup(rows, [], ['c', 'b'])?.id).toBe('a');
  });
  it('shows nothing once everything is seen', () => {
    expect(pickPopup(rows, ['a', 'c'], ['b'])).toBeNull();
    expect(pickPopup([], [], [])).toBeNull();
  });
  it('accepts Sets as well as arrays', () => {
    expect(pickPopup(rows, new Set(['c']), new Set(['b']))?.id).toBe('a');
  });
});
