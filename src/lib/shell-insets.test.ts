/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { followShellInsets } from './shell-insets';

function shell() {
  const request = vi.fn();
  const target = Object.assign(new EventTarget(), { MinimaInsets: { request } });
  const report = (detail: unknown) => target.dispatchEvent(new CustomEvent('minima-insets', { detail }));
  const set = new Map<string, string>();
  const root = { style: { setProperty: (name: string, value: string) => { set.set(name, value); } } };
  return { target, request, report, set, root };
}

describe('shell insets', () => {
  it('are asked for once the page listens, and written as custom properties', () => {
    const { target, request, report, set, root } = shell();
    request.mockImplementation(() => report({ top: 24, right: 0, bottom: 48, left: 0 }));
    followShellInsets(target, root);
    expect(request).toHaveBeenCalledOnce();
    expect(Object.fromEntries(set)).toEqual({
      '--shell-inset-top': '24px', '--shell-inset-right': '0px', '--shell-inset-bottom': '48px', '--shell-inset-left': '0px',
    });
  });
  it('follow a change, such as a rotation', () => {
    const { target, report, set, root } = shell();
    followShellInsets(target, root);
    report({ top: 24, right: 0, bottom: 48, left: 0 });
    report({ top: 0, right: 48, bottom: 0, left: 24 });
    expect(set.get('--shell-inset-right')).toBe('48px');
    expect(set.get('--shell-inset-bottom')).toBe('0px');
  });
  it('ignore a report that is not four lengths', () => {
    const { target, report, set, root } = shell();
    followShellInsets(target, root);
    for (const detail of [undefined, 'x', { top: 1 }, { top: -1, right: 0, bottom: 0, left: 0 }, { top: NaN, right: 0, bottom: 0, left: 0 }]) report(detail);
    expect(set.size).toBe(0);
  });
  it('are left to the browser where the shell reports none', () => {
    const { set, root } = shell();
    followShellInsets(new EventTarget(), root);
    expect(set.size).toBe(0);
  });
});
