// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PressActions } from './press-actions';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const trigger = {} as HTMLElement;
const event = (over: object = {}) =>
  ({ button: 0, clientX: 0, clientY: 0, key: '', shiftKey: false, currentTarget: trigger, preventDefault: vi.fn(), ...over }) as never;

function setup() {
  const ask = vi.fn();
  const press = new PressActions(ask);
  return { ask, press, ...press.handlers };
}

describe('press actions', () => {
  it('asks after half a second, and the release is not a tap', () => {
    const { ask, press, onpointerdown, onpointerup } = setup();
    onpointerdown(event());
    vi.advanceTimersByTime(499);
    expect(ask).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ask).toHaveBeenCalledExactlyOnceWith(trigger);
    onpointerup();
    expect(press.click()).toBe(false);
    expect(press.click()).toBe(true);
  });

  it('leaves a short press a tap', () => {
    const { ask, press, onpointerdown, onpointerup } = setup();
    onpointerdown(event());
    onpointerup();
    vi.advanceTimersByTime(1000);
    expect(ask).not.toHaveBeenCalled();
    expect(press.click()).toBe(true);
  });

  it('treats a press that drifts as a scroll', () => {
    const { ask, onpointerdown, onpointermove } = setup();
    onpointerdown(event());
    onpointermove(event({ clientY: 11 }));
    vi.advanceTimersByTime(1000);
    expect(ask).not.toHaveBeenCalled();
  });

  it('drops a press the system takes over', () => {
    const { ask, onpointerdown, onpointercancel } = setup();
    onpointerdown(event());
    onpointercancel();
    vi.advanceTimersByTime(1000);
    expect(ask).not.toHaveBeenCalled();
  });

  it('answers the context menu and the menu keys', () => {
    const { ask, oncontextmenu, onkeydown } = setup();
    oncontextmenu(event());
    onkeydown(event({ key: 'ContextMenu' }));
    onkeydown(event({ key: 'F10', shiftKey: true }));
    onkeydown(event({ key: 'Enter' }));
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('drops a waiting press on cancel', () => {
    const { ask, press, onpointerdown } = setup();
    onpointerdown(event());
    press.cancel();
    vi.advanceTimersByTime(1000);
    expect(ask).not.toHaveBeenCalled();
  });
});
