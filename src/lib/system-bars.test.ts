/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { APPEARANCES } from './appearance';
import { matchSystemBars } from './system-bars';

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
