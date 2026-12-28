/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPEARANCES } from './appearance';
import { hideSystemBars, matchSystemBars } from './system-bars';

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);

describe('system bars', () => {
  it('are told whether the page behind them is dark, in every appearance', () => {
    const darkPage = vi.fn();
    const target = { MinimaSystemBars: { darkPage } };
    for (const appearance of APPEARANCES) matchSystemBars(target, appearance);
    expect(darkPage.mock.calls).toEqual([[false], [true], [false], [true]]);
  });
  it('are called on the bridge, which refuses any other receiver', () => {
    const bridge = { receiver: null as unknown, darkPage() { this.receiver = this; } };
    matchSystemBars({ MinimaSystemBars: bridge }, 'paper');
    expect(bridge.receiver).toBe(bridge);
  });
  it('are left alone where the shell does not offer them', () => {
    expect(() => matchSystemBars({}, 'night')).not.toThrow();
  });
});

describe('hiding the system bars', () => {
  beforeEach(() => { tauri.isTauri.mockReturnValue(true); tauri.invoke.mockResolvedValue(null); });
  afterEach(() => { vi.resetAllMocks(); });

  it('is asked of the Android bridge, on the bridge itself', () => {
    const calls: { receiver: unknown; hidden: boolean }[] = [];
    const bridge = { hide(hidden: boolean) { calls.push({ receiver: this, hidden }); } };
    hideSystemBars({ MinimaSystemBars: bridge }, true);
    hideSystemBars({ MinimaSystemBars: bridge }, false);
    expect(calls).toEqual([{ receiver: bridge, hidden: true }, { receiver: bridge, hidden: false }]);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
  it('is asked of the native side where there is no bridge', () => {
    hideSystemBars({}, true);
    expect(tauri.invoke).toHaveBeenCalledExactlyOnceWith('set_status_bar_hidden', { hidden: true });
  });
  it('does not disturb reading when the native side refuses', async () => {
    const refusal = Promise.reject(new Error('no window'));
    tauri.invoke.mockReturnValue(refusal);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    hideSystemBars({}, true);
    await new Promise(resolve => setTimeout(resolve));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
  it('asks nothing in the browser preview', () => {
    tauri.isTauri.mockReturnValue(false);
    hideSystemBars({}, true);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
