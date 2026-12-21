/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { BookMetadata, Highlight } from './model';
import { downloadNote } from './export';
import { mergeNote, noteFilename } from './obsidian-note';

const MAX_NOTE_BYTES = 8 * 1024 * 1024;

export type ExportRefusal =
  | 'managed-region-edited' | 'foreign-publication' | 'invalid-markers'
  | 'invalid-encoding' | 'too-large' | 'changed-since-selection' | 'invalid-selection';

export interface NoteCopy { readonly filename: string; readonly content: string; }

export type ExportOutcome =
  | { kind: 'saved'; filename: string }
  | { kind: 'unchanged'; filename: string }
  | { kind: 'cancelled' }
  | { kind: 'denied'; copy: NoteCopy | null }
  | { kind: 'unavailable'; copy: NoteCopy | null }
  | { kind: 'refused'; reason: ExportRefusal }
  | { kind: 'copy-made'; filename: string };

interface NoteSelection { token: string; content: string | null; filename: string }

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
};

function nativeErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}

/**
 * Maps a rejected native call to an outcome. Codes `io` and unknown shapes are rethrown as a
 * fixed-text Error because their payloads may carry paths or OS messages.
 */
function outcomeFromNativeError(error: unknown, copy: NoteCopy | null): ExportOutcome {
  const code = nativeErrorCode(error);
  if (code === 'denied') return { kind: 'denied', copy };
  if (code === 'unavailable') return { kind: 'unavailable', copy };
  const reason = code === null ? undefined : refusalByCode[code];
  if (reason) return { kind: 'refused', reason };
  throw new Error('The note could not be exported because of a file system error.');
}

export async function nativeExportAvailable(): Promise<boolean> {
  return isTauri() && await invoke<boolean>('supports_obsidian_file_export');
}

/** Merges into a browser copy: `existing` null is a new note. Never writes the source of `existing`. */
export async function exportSnapshot(book: BookMetadata, highlights: Highlight[], existing: string | null = null, filename?: string): Promise<ExportOutcome> {
  const result = await mergeNote(book, highlights, existing);
  if (result.kind === 'conflict') return { kind: 'refused', reason: result.code };
  const name = filename ?? noteFilename(book);
  downloadNote(result.content, name);
  return { kind: 'copy-made', filename: name };
}

/**
 * Native guarded write. Resolves for cancel, denial, unavailability and refusal; rejects only for
 * code `io` and unexpected failures, with a sanitized Error. Desktop commands run only after the
 * capability probe succeeds.
 */
export async function exportToFile(book: BookMetadata, highlights: Highlight[]): Promise<ExportOutcome> {
  const suggested = noteFilename(book);
  if (!await nativeExportAvailable()) return unavailableWithCopy(book, highlights, suggested);
  let selection: NoteSelection | null;
  try {
    selection = await invoke<NoteSelection | null>('choose_obsidian_note', { filename: suggested });
  } catch (error) {
    const outcome = outcomeFromNativeError(error, null);
    return outcome.kind === 'unavailable' ? unavailableWithCopy(book, highlights, suggested) : outcome;
  }
  if (!selection) return { kind: 'cancelled' };
  const result = await mergeNote(book, highlights, selection.content);
  if (result.kind === 'conflict') return { kind: 'refused', reason: result.code };
  if (result.kind === 'unchanged') return { kind: 'unchanged', filename: selection.filename };
  try {
    await invoke<void>('write_obsidian_note', { token: selection.token, content: result.content });
  } catch (error) {
    return outcomeFromNativeError(error, { filename: selection.filename, content: result.content });
  }
  return { kind: 'saved', filename: selection.filename };
}

async function unavailableWithCopy(book: BookMetadata, highlights: Highlight[], filename: string): Promise<ExportOutcome> {
  const result = await mergeNote(book, highlights, null);
  if (result.kind === 'conflict') return { kind: 'refused', reason: result.code };
  return { kind: 'unavailable', copy: { filename, content: result.content } };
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

/** Fixed user-facing text per outcome; it never contains a path, note text or marker. */
export function exportOutcomeMessage(outcome: ExportOutcome): { text: string; success: boolean } {
  switch (outcome.kind) {
    case 'saved': return { text: 'Note saved.', success: true };
    case 'unchanged': return { text: 'Note already up to date.', success: true };
    case 'copy-made': return { text: 'A copy of the note was downloaded.', success: true };
    case 'cancelled': return { text: 'Export cancelled. Nothing was written.', success: false };
    case 'denied': return { text: outcome.copy ? 'minima is not allowed to write that file. You can download a copy instead.' : 'minima is not allowed to access that file.', success: false };
    case 'unavailable': return { text: outcome.copy ? 'Writing to a chosen file is not available here. You can download a copy instead.' : 'Writing to a chosen file is not available here.', success: false };
    case 'refused': return { text: refusalMessages[outcome.reason], success: false };
  }
}
