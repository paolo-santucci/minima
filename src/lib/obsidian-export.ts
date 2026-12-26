/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { downloadNote } from './export';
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

const refusalMessages: Readonly<Record<ExportRefusal, string>> = {
  'managed-region-edited': 'The highlights section of this note was edited. Move your changes outside it and try again. The note was not changed.',
  'foreign-publication': 'This note belongs to a different book. The note was not changed.',
  'invalid-markers': 'This note has missing or damaged highlight markers. The note was not changed.',
  'invalid-encoding': 'This note is not valid UTF-8 text. The note was not changed.',
  'too-large': 'This note is larger than 8 MiB. The note was not changed.',
  'changed-since-selection': 'The note changed after you chose it. Export again. The note was not changed.',
  'invalid-selection': 'This file cannot be used for the export. Choose a regular Markdown file.',
  'ambiguous-note': 'Two notes claim this book. Keep one and export again.',
  'file-exists': 'A file with this name already exists. Choose another name. The file was not changed.',
  'ambiguous-map': 'Two maps claim this book. Keep one and export again.',
  'invalid-map': 'minima can’t update the map of this book. Move it out of the canvas folder and export again to make a new one. The map was not changed.',
  'map-changed': 'The map changed during the export. Export again. The map was not changed.',
  'map-too-large': 'This map is larger than 8 MiB. The map was not changed.',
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
  throw new Error('The note could not be exported because of a file system error.');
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
function mapUpdatedText({ added, updated, kept, removed }: MapChanges): string {
  const counts = [[added, 'added'], [updated, 'updated'], [removed, 'removed'], [kept, 'kept as you edited it']] as const;
  const title = added + updated + removed > 0 ? 'Map updated' : 'Map already up to date';
  return [title, ...counts.filter(([count]) => count > 0).map(([count, what]) => `${count} ${what}`)].join(' · ');
}

/** Fixed user-facing text per outcome; it never contains a path, note text or marker. */
export function exportOutcomeMessage(outcome: ExportOutcome): { text: string; success: boolean } {
  switch (outcome.kind) {
    case 'saved': return { text: 'Note saved.', success: true };
    case 'quote-saved': return { text: 'Quote saved', success: true };
    case 'map-saved': return { text: 'Map saved', success: true };
    case 'map-updated': return { text: mapUpdatedText(outcome.changes), success: true };
    case 'unchanged': return { text: 'Note already up to date.', success: true };
    case 'copy-made': return { text: 'A copy of the note was downloaded.', success: true };
    case 'cancelled': return { text: 'Export cancelled. Nothing was written.', success: false };
    case 'denied': return { text: outcome.copy ? 'minima is not allowed to write that file. You can download a copy instead.' : 'minima is not allowed to access that file.', success: false };
    case 'unavailable': return { text: outcome.copy ? 'Writing to a chosen file is not available here. You can download a copy instead.' : 'Writing to a chosen file is not available here.', success: false };
    case 'vault-denied': return { text: 'minima can’t write to the vault folder. Choose it again in Settings.', success: false };
    case 'refused': return { text: refusalMessages[outcome.reason], success: false };
  }
}
