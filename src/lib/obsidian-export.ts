/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { BookMetadata, Highlight } from './model';
import { downloadNote } from './export';
import { mergeNote, noteFilename } from './obsidian-note';

export async function nativeExportAvailable(): Promise<boolean> {
  return isTauri() && await invoke<boolean>('supports_obsidian_file_export');
}

export async function exportSnapshot(book: BookMetadata, highlights: Highlight[], existing: string | null = null, filename?: string) {
  const result = await mergeNote(book, highlights, existing);
  if (result.kind === 'conflict') throw new Error(result.reason);
  downloadNote(result.content, filename ?? noteFilename(book));
}

export async function exportToFile(book: BookMetadata, highlights: Highlight[]): Promise<string> {
  const selection = await invoke<{ token: string; content: string | null; filename: string } | null>('choose_obsidian_note', { filename: noteFilename(book) });
  if (!selection) return '';
  const result = await mergeNote(book, highlights, selection.content);
  if (result.kind === 'conflict') throw new Error(result.reason);
  if (result.kind !== 'unchanged') {
    await invoke<void>('write_obsidian_note', { token: selection.token, content: result.content });
  }
  return result.kind === 'unchanged' ? 'Note already up to date.' : 'Saved ' + selection.filename;
}
