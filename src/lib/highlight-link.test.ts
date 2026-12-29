// SPDX-License-Identifier: MPL-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followHighlightLinks, highlightLink } from './highlight-link';

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);

const link = { bookId: 'a'.repeat(64), highlightId: '11111111-2222-4333-8444-555555555555' };

it('writes the address the native side reads', () => {
  expect(highlightLink(link)).toBe(`minima://highlight/${'a'.repeat(64)}/11111111-2222-4333-8444-555555555555`);
});

describe('following links', () => {
  let target: EventTarget;
  const arrive = () => target.dispatchEvent(new Event('minima-highlight-link'));
  beforeEach(() => { target = new EventTarget(); tauri.isTauri.mockReturnValue(true); tauri.invoke.mockResolvedValue(null); });
  afterEach(() => { vi.resetAllMocks(); });

  it('takes the link the application was started with, and each later one', async () => {
    tauri.invoke.mockResolvedValueOnce(link);
    const handler = vi.fn();
    followHighlightLinks(handler, target);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledExactlyOnceWith(link));
    tauri.invoke.mockResolvedValueOnce({ ...link, bookId: 'b' });
    arrive();
    await vi.waitFor(() => expect(handler).toHaveBeenLastCalledWith({ ...link, bookId: 'b' }));
  });
  it('hears nothing without a link or after it stops', async () => {
    const handler = vi.fn();
    const stop = followHighlightLinks(handler, target);
    await Promise.resolve();
    tauri.invoke.mockResolvedValue(link);
    arrive();
    stop();
    arrive();
    await new Promise(resolve => setTimeout(resolve));
    expect(tauri.invoke).toHaveBeenCalledTimes(2);
    expect(handler).not.toHaveBeenCalled();
  });
  it('asks nothing in the browser preview', () => {
    tauri.isTauri.mockReturnValue(false);
    followHighlightLinks(vi.fn(), target);
    arrive();
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
