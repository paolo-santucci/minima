// SPDX-License-Identifier: MPL-2.0
import { invoke, isTauri } from '@tauri-apps/api/core';
import { exportStrings } from './export-strings';
import type { BookMetadata, LibraryEntry } from './model';
import { entryDetails, type BookDetails } from './new-note';

/**
 * The catalog facts of one book for the export placeholders. The app reads them from
 * the native catalog; the browser preview knows only what its library row carries.
 *
 * @throws Error with a fixed sentence: a note created without its metadata would stay so.
 */
export async function readBookDetails(book: BookMetadata & Partial<LibraryEntry>): Promise<BookDetails> {
  if (!isTauri()) return entryDetails(book);
  try {
    return await invoke<BookDetails>('read_book_details', { bookId: book.id });
  } catch {
    throw new Error(exportStrings.detailsUnreadable);
  }
}
