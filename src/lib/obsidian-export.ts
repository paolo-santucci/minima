/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { downloadNote } from './export';
import { exportStrings, type ExportStrings } from './export-strings';
import type { MapChanges } from './map-canvas';
import type { NoteDraft } from './new-note';
import { mergeNote } from './obsidian-note';

const MAX_NOTE_BYTES = 8 * 1024 * 1024;

export type ExportRefusal =
  | 'managed-region-edited' | 'foreign-publication' | 'invalid-markers'
  | 'invalid-encoding' | 'too-large' | 'changed-since-selection' | 'invalid-selection' | 'ambiguous-note' | 'file-exists'
  | 'ambiguous-map' | 'invalid-map' | 'map-changed' | 'map-too-large';

export interface NoteCopy { readonly filename: string; readonly content: string; }

export type ExportOutcome =
  | { kind: 'saved'; filename: string }
  | { kind: 'quote-saved' }
  | { kind: 'map-saved' }
  /** Nothing was written when no card was added, updated or removed. */
  | { kind: 'map-updated'; changes: MapChanges }
  | { kind: 'unchanged'; filename: string }
  | { kind: 'cancelled' }
  | { kind: 'denied'; copy: NoteCopy | null }
  | { kind: 'unavailable'; copy: NoteCopy | null }
  /** No vault is granted, or its folder is gone or not writable. */
  | { kind: 'vault-denied' }
  | { kind: 'refused'; reason: ExportRefusal }
  | { kind: 'copy-made'; filename: string };

export interface NoteSelection { token: string; content: string | null; filename: string }

/** Native `NoteFileError` codes that map one-to-one onto a refusal (`expired` means the selection is stale). */
const refusalByCode: Readonly<Record<string, ExportRefusal>> = {
  'invalid-selection': 'invalid-selection',
  'too-large': 'too-large',
  'invalid-encoding': 'invalid-encoding',
  changed: 'changed-since-selection',
  expired: 'changed-since-selection',
};

export function nativeErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}

/**
 * Maps a rejected native call to an outcome. Codes `io` and unknown shapes are rethrown as a
 * fixed-text Error because their payloads may carry paths or OS messages.
 */
export function outcomeFromNativeError(error: unknown, copy: NoteCopy | null): ExportOutcome {
  const code = nativeErrorCode(error);
  if (code === 'denied') return { kind: 'denied', copy };
  if (code === 'unavailable') return { kind: 'unavailable', copy };
  const reason = code === null ? undefined : refusalByCode[code];
  if (reason) return { kind: 'refused', reason };
  throw new Error(exportStrings.fileSystemError);
}

/** How a note leaves the app outside the vault: a save dialog on desktop, the share sheet on mobile, a download in a browser. */
export type NoteDelivery = 'dialog' | 'share' | 'download';

export async function noteDelivery(): Promise<NoteDelivery> {
  if (!isTauri()) return 'download';
  return await invoke<boolean>('supports_obsidian_file_export') ? 'dialog' : 'share';
}

const noteFilename = (draft: NoteDraft) => draft.stem + '.md';

/** Merges into a browser copy: `existing` null is a new note. Never writes the source of `existing`. */
export async function exportSnapshot(draft: NoteDraft, existing: string | null = null, filename = noteFilename(draft)): Promise<ExportOutcome> {
  const result = await mergeNote(draft, existing);
  if (result.kind === 'conflict') return { kind: 'refused', reason: result.code };
  downloadNote(result.content, filename);
  return { kind: 'copy-made', filename };
}

/**
 * Native guarded write. Resolves for cancel, denial, unavailability and refusal; rejects only for
 * code `io` and unexpected failures, with a sanitized Error. Desktop commands run only after the
 * capability probe succeeds.
 */
export async function exportToFile(draft: NoteDraft): Promise<ExportOutcome> {
  if (await noteDelivery() !== 'dialog') return unavailableWithCopy(draft);
  let selection: NoteSelection | null;
  try {
    selection = await invoke<NoteSelection | null>('choose_obsidian_note', { filename: noteFilename(draft) });
  } catch (error) {
    const outcome = outcomeFromNativeError(error, null);
    return outcome.kind === 'unavailable' ? unavailableWithCopy(draft) : outcome;
  }
  if (!selection) return { kind: 'cancelled' };
  const result = await mergeNote(draft, selection.content);
  if (result.kind === 'conflict') return { kind: 'refused', reason: result.code };
  if (result.kind === 'unchanged') return { kind: 'unchanged', filename: selection.filename };
  return writeSelected(selection, result.content);
}

/** Asks where to save a new file. A file already there is refused, never replaced. */
export async function saveNewNote(stem: string, content: string): Promise<ExportOutcome> {
  const copy = { filename: stem + '.md', content };
  if (await noteDelivery() !== 'dialog') return { kind: 'unavailable', copy };
  let selection: NoteSelection | null;
  try {
    selection = await invoke<NoteSelection | null>('choose_obsidian_note', { filename: copy.filename });
  } catch (error) {
    return outcomeFromNativeError(error, copy);
  }
  if (!selection) return { kind: 'cancelled' };
  if (selection.content !== null) return { kind: 'refused', reason: 'file-exists' };
  return writeSelected(selection, content);
}

/** The guarded write of a note chosen in the dialog or found in the vault. */
export async function writeSelected(selection: NoteSelection, content: string): Promise<ExportOutcome> {
  const copy = { filename: selection.filename, content };
  try {
    await invoke<void>('write_obsidian_note', { token: selection.token, content });
  } catch (error) {
    return outcomeFromNativeError(error, copy);
  }
  return { kind: 'saved', filename: selection.filename };
}

/**
 * Opens the system share sheet with a note as text and as a `.md` file (OBS-008, OBS-014). Resolves with
 * null once it is open: the system does not say what the reader did with it.
 */
export async function shareNote(stem: string, content: string): Promise<ExportOutcome | null> {
  try {
    await invoke<void>('share_note', { note: { stem, content } });
    return null;
  } catch (error) {
    return outcomeFromNativeError(error, null);
  }
}

/** Shares the note of a book as a new one. */
export async function shareBookNote(draft: NoteDraft): Promise<ExportOutcome | null> {
  return shareNote(draft.stem, (await mergeNote(draft, null)).content);
}

async function unavailableWithCopy(draft: NoteDraft): Promise<ExportOutcome> {
  const result = await mergeNote(draft, null);
  return { kind: 'unavailable', copy: { filename: noteFilename(draft), content: result.content } };
}

/** Reads a user-chosen note for the copy path: 8 MiB bound and strict UTF-8 (a BOM is kept). */
export async function readNoteFile(file: File): Promise<string | ExportOutcome> {
  if (file.size > MAX_NOTE_BYTES) return { kind: 'refused', reason: 'too-large' };
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  } catch (error) {
    if (error instanceof TypeError) return { kind: 'refused', reason: 'invalid-encoding' };
    throw error;
  }
}

/** Downloads a copy carried by a `denied` or `unavailable` outcome. */
export function saveCopy(copy: NoteCopy): ExportOutcome {
  downloadNote(copy.content, copy.filename);
  return { kind: 'copy-made', filename: copy.filename };
}

/** `Map updated · 3 added · 1 kept as you edited it`; counts of zero are left out. */
function mapUpdatedText({ added, updated, kept, removed }: MapChanges, strings: ExportStrings): string {
  const title = added + updated + removed > 0 ? strings.mapUpdated : strings.mapUnchanged;
  return [
    title,
    ...(added > 0 ? [strings.cardsAdded(added)] : []),
    ...(updated > 0 ? [strings.cardsUpdated(updated)] : []),
    ...(removed > 0 ? [strings.cardsRemoved(removed)] : []),
    ...(kept > 0 ? [strings.cardsKept(kept)] : []),
  ].join(' · ');
}

/** Fixed user-facing text per outcome; it never contains a path, note text or marker. */
export function exportOutcomeMessage(outcome: ExportOutcome, strings: ExportStrings = exportStrings): { text: string; success: boolean } {
  switch (outcome.kind) {
    case 'saved': return { text: strings.noteSaved, success: true };
    case 'quote-saved': return { text: strings.quoteSaved, success: true };
    case 'map-saved': return { text: strings.mapSaved, success: true };
    case 'map-updated': return { text: mapUpdatedText(outcome.changes, strings), success: true };
    case 'unchanged': return { text: strings.noteUnchanged, success: true };
    case 'copy-made': return { text: strings.noteCopied, success: true };
    case 'cancelled': return { text: strings.exportCancelled, success: false };
    case 'denied': return { text: outcome.copy ? `${strings.writeDenied} ${strings.copyOffered}` : strings.accessDenied, success: false };
    case 'unavailable': return { text: outcome.copy ? `${strings.writeUnavailable} ${strings.copyOffered}` : strings.writeUnavailable, success: false };
    case 'vault-denied': return { text: strings.vaultDenied, success: false };
    case 'refused': return { text: strings.refused[outcome.reason], success: false };
  }
}
