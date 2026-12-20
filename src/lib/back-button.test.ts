// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { followBackButton } from './back-button';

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
});
