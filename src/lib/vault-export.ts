// SPDX-License-Identifier: MPL-2.0
/** Export of a book's note into the vault (spec OBS-009, OBS-011, OBS-015): find it, update it, or create it. */
import type { NoteDraft } from './new-note';
import { mergeNote } from './obsidian-note';
import { nativeErrorCode, outcomeFromNativeError, writeSelected, type ExportOutcome } from './obsidian-export';
import { createVaultNote, findVaultNote, MAX_COVER_BYTES, writeVaultCover } from './vault';

/** Reads the open book's declared cover; null when it has none. */
export type CoverSource = () => Promise<Blob | null>;

/**
 * Resolves with an outcome for every failure but an unexpected one, which rejects
 * with a sanitized Error. A refusal comes before anything is written. `cover` is null
 * when no covers folder is set.
 */
export async function exportToVault(draft: NoteDraft, cover: CoverSource | null): Promise<ExportOutcome> {
  try {
    const found = await findVaultNote(draft.book.id);
    if (found.status === 'ambiguous') return { kind: 'refused', reason: 'ambiguous-note' };
    if (found.status === 'missing') {
      const values = { ...draft.values, cover: await exportCover(draft.stem, cover) };
      const created = await mergeNote({ ...draft, values }, null);
      return { kind: 'saved', filename: await createVaultNote(draft.book.id, draft.stem, created.content) };
    }
    const merged = await mergeNote(draft, found.content);
    if (merged.kind === 'conflict') return { kind: 'refused', reason: merged.code };
    await exportCover(draft.stem, cover);
    if (merged.kind === 'unchanged') return { kind: 'unchanged', filename: found.filename };
    return await writeSelected(found, merged.content);
  } catch (error) {
    return nativeErrorCode(error) === 'denied' ? { kind: 'vault-denied' } : outcomeFromNativeError(error, null);
  }
}

/** The vault path of the cover, or '' for a book without one the vault can hold: the note matters more. */
async function exportCover(stem: string, source: CoverSource | null): Promise<string> {
  const image = await source?.().catch(() => null);
  if (!image || image.size === 0 || image.size > MAX_COVER_BYTES) return '';
  try {
    return await writeVaultCover(stem, image);
  } catch (error) {
    if (nativeErrorCode(error) === 'invalid-selection') return ''; // not an image format OBS-011 names
    throw error;
  }
}
