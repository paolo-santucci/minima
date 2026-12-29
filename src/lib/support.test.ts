/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));

import { openSupportPage } from './support';

beforeEach(() => { host.invoke.mockReset(); });

it('asks the native side for the page and gives it no address', async () => {
  host.invoke.mockResolvedValue(null);
  expect(await openSupportPage()).toBe(true);
  expect(host.invoke).toHaveBeenCalledExactlyOnceWith('open_support_page');
});

it('says when no browser could be opened', async () => {
  host.invoke.mockRejectedValue('unavailable');
  expect(await openSupportPage()).toBe(false);
});
