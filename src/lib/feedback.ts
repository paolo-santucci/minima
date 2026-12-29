/* SPDX-License-Identifier: MPL-2.0 */
import { invoke } from '@tauri-apps/api/core';

/** Where feedback goes. `src-tauri/src/feedback.rs` sends it there; here it is only shown. */
export const FEEDBACK_ADDRESS = 'apps@paolosantucci.com';

/** The words of the email that depend on the language of the interface. */
export interface FeedbackText {
  subject: string;
  /** Says what the lines about the app and the device, which follow it, are for. */
  note: string;
}

/**
 * Opens an email to minima in the email app of the device. The native side adds the version, the
 * system and the device; the reader sees all of it and sends it, or does not.
 *
 * False when no app took it. Only Android always knows, so the address has to be on screen anyway.
 */
export async function openFeedbackEmail(text: FeedbackText): Promise<boolean> {
  try {
    await invoke('open_feedback_email', { text });
    return true;
  } catch {
    return false;
  }
}
