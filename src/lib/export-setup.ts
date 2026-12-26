// SPDX-License-Identifier: MPL-2.0
/** What an export into the vault still needs before it can run, and the section of Settings that holds it (bible §6.3.1). */
import type { VaultState } from './vault';

/** The Settings sections an export can send the reader to. */
export type ExportSection = 'obsidian' | 'map';

/**
 * Null when the export can run. Each export depends on its own settings only: the note needs the vault,
 * and the map needs a canvas folder too. A vault that is gone has to be chosen again, like a missing one.
 */
export function sectionToSetUp(destination: 'vault' | 'map', vault: VaultState, canvasFolder: string): ExportSection | null {
  if (vault.name === null || !vault.reachable) return 'obsidian';
  return destination === 'map' && canvasFolder === '' ? 'map' : null;
}
