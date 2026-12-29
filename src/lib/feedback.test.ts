/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));

import { openFeedbackEmail } from './feedback';

const TEXT = { subject: 'Feedback on minima', note: 'These lines help.' };

beforeEach(() => { host.invoke.mockReset(); });

it('hands the texts of the email to the native side and nothing else', async () => {
  host.invoke.mockResolvedValue(null);
  expect(await openFeedbackEmail(TEXT)).toBe(true);
  expect(host.invoke).toHaveBeenCalledExactlyOnceWith('open_feedback_email', { text: TEXT });
});

it('says when no email could be opened', async () => {
  host.invoke.mockRejectedValue('unavailable');
  expect(await openFeedbackEmail(TEXT)).toBe(false);
});
