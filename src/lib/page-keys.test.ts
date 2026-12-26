// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { keyAction } from './page-keys';

const press = (key: string, more: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) =>
  ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...more });

describe('keyAction (bible §9.3)', () => {
  it('turns forward with PageDown and Space, back with PageUp and Shift+Space', () => {
    expect(keyAction(press('PageDown'), false)).toBe('right');
    expect(keyAction(press(' '), false)).toBe('right');
    expect(keyAction(press('PageUp'), false)).toBe('left');
    expect(keyAction(press(' ', { shiftKey: true }), false)).toBe('left');
  });
  it('mirrors forward and back for right-to-left books, while arrows stay physical', () => {
    expect(keyAction(press('PageDown'), true)).toBe('left');
    expect(keyAction(press(' ', { shiftKey: true }), true)).toBe('right');
    expect(keyAction(press('ArrowLeft'), true)).toBe('left');
    expect(keyAction(press('ArrowRight'), false)).toBe('right');
  });
  it('moves the text with up and down only in the Scroll layout', () => {
    expect(keyAction(press('ArrowDown'), false, true)).toBe('down');
    expect(keyAction(press('ArrowUp'), true, true)).toBe('up');
    expect(keyAction(press('ArrowDown'), false)).toBeNull();
  });
  it('shows or hides the controls with Enter', () => {
    expect(keyAction(press('Enter'), false)).toBe('controls');
  });
  it('leaves shortcuts and other keys alone', () => {
    expect(keyAction(press('ArrowLeft', { altKey: true }), false)).toBeNull();
    expect(keyAction(press(' ', { ctrlKey: true }), false)).toBeNull();
    expect(keyAction(press('PageDown', { metaKey: true }), false)).toBeNull();
    expect(keyAction(press('a'), false)).toBeNull();
  });
});
