// SPDX-License-Identifier: MPL-2.0
/**
 * Where a single quote goes (spec OBS-014): the share sheet on mobile; elsewhere the vault, else a file
 * the reader chooses, else a download.
 */
import { nativeErrorCode, outcomeFromNativeError, saveCopy, saveNewNote, shareNote, type ExportOutcome, type NoteDelivery } from './obsidian-export';
import type { QuoteNote } from './quote-note';
import { createVaultQuote, readVault } from './vault';

/**
 * Resolves with an outcome for every failure but an unexpected one, which rejects with a sanitized Error.
 * Null when there is nothing to say: the share sheet opened, or the dialog was dismissed.
 */
export async function exportQuote({ stem, content }: QuoteNote, delivery: NoteDelivery): Promise<ExportOutcome | null> {
  if (delivery === 'share') return shareNote(stem, content);
  try {
    if ((await readVault()).name !== null) {
      await createVaultQuote(stem, content);
      return { kind: 'quote-saved' };
    }
  } catch (error) {
    return nativeErrorCode(error) === 'denied' ? { kind: 'vault-denied' } : outcomeFromNativeError(error, null);
  }
  if (delivery === 'download') return saveCopy({ filename: stem + '.md', content });
  const outcome = await saveNewNote(stem, content);
  if (outcome.kind === 'cancelled') return null;
  return outcome.kind === 'saved' ? { kind: 'quote-saved' } : outcome;
}
