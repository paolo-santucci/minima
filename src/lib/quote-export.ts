// SPDX-License-Identifier: MPL-2.0
/** Where a single quote goes (spec OBS-014): the vault, else a file the reader chooses, else a download. */
import { nativeErrorCode, nativeExportAvailable, outcomeFromNativeError, saveCopy, saveNewNote, type ExportOutcome } from './obsidian-export';
import type { QuoteNote } from './quote-note';
import { createVaultQuote, readVault } from './vault';

/** Resolves with an outcome for every failure but an unexpected one, which rejects with a sanitized Error. */
export async function exportQuote({ stem, content }: QuoteNote): Promise<ExportOutcome> {
  try {
    if ((await readVault()).name !== null) {
      await createVaultQuote(stem, content);
      return { kind: 'quote-saved' };
    }
  } catch (error) {
    return nativeErrorCode(error) === 'denied' ? { kind: 'vault-denied' } : outcomeFromNativeError(error, null);
  }
  if (!await nativeExportAvailable()) return saveCopy({ filename: stem + '.md', content });
  const outcome = await saveNewNote(stem, content);
  return outcome.kind === 'saved' ? { kind: 'quote-saved' } : outcome;
}
