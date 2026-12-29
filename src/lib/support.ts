/* SPDX-License-Identifier: MPL-2.0 */
import { invoke } from '@tauri-apps/api/core';

/** The Ko-fi page of minima. `src-tauri/src/support.rs` opens it; here it is only shown. */
export const SUPPORT_ADDRESS = 'ko-fi.com/D1D31YPYRX';

/** Opens the Ko-fi page in the browser of the device. False when nothing opened it. */
export async function openSupportPage(): Promise<boolean> {
  try {
    await invoke('open_support_page');
    return true;
  } catch {
    return false;
  }
}
