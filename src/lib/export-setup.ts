// SPDX-License-Identifier: MPL-2.0
/** What an export into the vault still needs before it can run, and the place in Settings that holds it (bible §6.3.1, §6.8). */
import type { VaultState } from './vault';

/** The exports with a menu of their own in Settings, in its order. */
export const EXPORT_KINDS = ['note', 'map', 'quote'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** The places in Settings an export can send the reader to: the vault, or the menu of the map. */
export type ExportSection = 'vault' | 'map';

/**
 * Whether the menu of an export can be opened (owner decision, 2026-12-27): one that writes to the vault waits
 * for it to be chosen. Shared quotes never go there, and where no vault can be granted the templates still apply.
 */
export function canOpenExport(kind: ExportKind, vault: VaultState, quotesShared: boolean): boolean {
  if (kind === 'quote' && quotesShared) return true;
  return !vault.supported || vault.name !== null;
}

/**
 * Null when the export can run. Each export depends on its own settings only: the note needs the vault,
 * and the map needs a canvas folder too. A vault that is gone has to be chosen again, like a missing one.
 */
export function sectionToSetUp(destination: 'vault' | 'map', vault: VaultState, canvasFolder: string): ExportSection | null {
  if (vault.name === null || !vault.reachable) return 'vault';
  return destination === 'map' && canvasFolder === '' ? 'map' : null;
}
