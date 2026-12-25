// SPDX-License-Identifier: MPL-2.0
/** Export of the book map into the vault as a canvas (spec OBS-012, OBS-013): find it, update it, or create it. */
import { mergeCanvas, readCanvas } from './map-canvas';
import { mapTree, type MapSource } from './map-tree';
import { fileStem, type NoteDraft } from './new-note';
import { nativeErrorCode, outcomeFromNativeError, writeSelected, type ExportOutcome } from './obsidian-export';
import type { SettingsModel } from './settings';
import { createVaultFile, findVaultFile } from './vault';
import { exportCover, type CoverSource } from './vault-export';

export interface MapDraft extends Omit<MapSource, 'cover'> {
  /** File name of a new map, without extension. */
  readonly stem: string;
  /** File name of the cover: the note's, so one file serves both when they share a folder (OBS-011). */
  readonly coverStem: string;
}

/** The map beside the note it belongs to: the same book, author and highlights. */
export function draftMap(
  { book, highlights, values, stem }: NoteDraft, { toc, sections }: Pick<MapSource, 'toc' | 'sections'>,
  settings: Pick<SettingsModel, 'map.canvasTitleTemplate'>,
): MapDraft {
  return {
    book, highlights, author: String(values.author), toc, sections,
    stem: fileStem(settings['map.canvasTitleTemplate'], values, 'map'), coverStem: stem,
  };
}

/** Outcomes in the words of a map where the shared ones speak of a note. */
function asMap(outcome: ExportOutcome): ExportOutcome {
  if (outcome.kind === 'denied' || outcome.kind === 'unavailable') return { kind: 'vault-denied' };
  if (outcome.kind !== 'refused') return outcome;
  if (outcome.reason === 'changed-since-selection') return { kind: 'refused', reason: 'map-changed' };
  if (outcome.reason === 'too-large') return { kind: 'refused', reason: 'map-too-large' };
  return { kind: 'refused', reason: 'invalid-map' };
}

/**
 * Resolves with an outcome for every failure but an unexpected one, which rejects with a sanitized
 * Error. A refusal comes before anything is written. `cover` is null when no covers folder is set.
 */
export async function exportMap(draft: MapDraft, cover: CoverSource | null): Promise<ExportOutcome> {
  const bookId = draft.book.id;
  try {
    const found = await findVaultFile('canvas', bookId);
    if (found.status === 'ambiguous') return { kind: 'refused', reason: 'ambiguous-map' };
    const existing = found.status === 'found' ? readCanvas(found.content ?? '', bookId) : null;
    if (found.status === 'found' && !existing) return { kind: 'refused', reason: 'invalid-map' };

    const tree = mapTree({ ...draft, cover: await exportCover('canvas', draft.coverStem, cover) });
    const { content, changes } = await mergeCanvas(tree, existing);
    if (found.status === 'missing') {
      await createVaultFile('canvas', bookId, draft.stem, content);
      return { kind: 'map-saved' };
    }
    if (changes.added + changes.updated + changes.removed > 0) {
      const written = await writeSelected(found, content);
      if (written.kind !== 'saved') return asMap(written);
    }
    return { kind: 'map-updated', changes };
  } catch (error) {
    return nativeErrorCode(error) === 'denied' ? { kind: 'vault-denied' } : asMap(outcomeFromNativeError(error, null));
  }
}
