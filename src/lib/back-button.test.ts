// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { followBackButton } from './back-button';
import { topLibraryLayer, type LibraryLayers } from './back-stack';

function port() {
  const unregister = vi.fn(async () => {});
  let press = () => {};
  const listen = vi.fn(async (handler: () => void) => { press = handler; return { unregister }; });
  return { listen, unregister, press: () => press() };
}

describe('followBackButton (bible §2)', () => {
  it('passes presses on until it is stopped, then removes the listener once', async () => {
    const p = port(); const handler = vi.fn();
    const stop = followBackButton(p.listen, handler, vi.fn());
    await Promise.resolve();
    p.press();
    expect(handler).toHaveBeenCalledTimes(1);
    stop(); stop();
    p.press();
    await Promise.resolve(); await Promise.resolve();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });
  it('removes a listener that arrives after it was stopped', async () => {
    const p = port();
    followBackButton(p.listen, vi.fn(), vi.fn())();
    await new Promise(resolve => setTimeout(resolve));
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });
  it('reports a listener that cannot be added', async () => {
    const onError = vi.fn(); const failure = new Error('denied');
    followBackButton(async () => { throw failure; }, vi.fn(), onError);
    await new Promise(resolve => setTimeout(resolve));
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it('is registered while only settings is open, once across changes, and removed with the last layer', async () => {
    const closed: LibraryLayers = { settings: false, clearConfirmation: false, viewSheet: false, inner: false, seriesFolder: false, syncPanel: false };
    const p = port();
    let stop: (() => void) | null = null;
    const sync = (open: LibraryLayers, current = false) => {
      const backNeeded = current || topLibraryLayer(open) !== null;
      if (backNeeded && !stop) stop = followBackButton(p.listen, vi.fn(), vi.fn());
      if (!backNeeded && stop) { stop(); stop = null; }
    };
    sync(closed);
    expect(p.listen).not.toHaveBeenCalled();
    sync({ ...closed, settings: true });
    sync({ ...closed, settings: true, syncPanel: true });
    sync({ ...closed, settings: true });
    expect(p.listen).toHaveBeenCalledTimes(1);
    sync(closed);
    await new Promise(resolve => setTimeout(resolve));
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });
});
