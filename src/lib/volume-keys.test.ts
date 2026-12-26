/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { followVolumeKeys, shellVolumeKeys } from './volume-keys';

function shell() {
  const capture = vi.fn();
  const target = Object.assign(new EventTarget(), { MinimaVolumeKeys: { capture } });
  const press = (detail: unknown) => target.dispatchEvent(new CustomEvent('minima-volume-key', { detail }));
  return { target, capture, press };
}

describe('volume keys', () => {
  it('are offered only where the shell has them', () => {
    expect(shellVolumeKeys(new EventTarget())).toBeNull();
    expect(shellVolumeKeys(shell().target)).not.toBeNull();
  });
  it('are held while followed and given back after', () => {
    const { target, capture, press } = shell();
    const handler = vi.fn();
    const stop = followVolumeKeys(shellVolumeKeys(target)!, handler);
    expect(capture.mock.calls).toEqual([[true]]);
    press('down'); press('up');
    expect(handler.mock.calls).toEqual([['down'], ['up']]);
    stop();
    expect(capture.mock.calls).toEqual([[true], [false]]);
    press('down');
    expect(handler).toHaveBeenCalledTimes(2);
  });
  it('ignore an event that names no key', () => {
    const { target, press } = shell();
    const handler = vi.fn();
    followVolumeKeys(shellVolumeKeys(target)!, handler);
    press('mute'); press(undefined);
    expect(handler).not.toHaveBeenCalled();
  });
});
