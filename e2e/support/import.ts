/* SPDX-License-Identifier: MPL-2.0 */
import { expect, type Page } from '@playwright/test';

export interface EpubFile { name: string; buffer: Buffer }

/** Chooses EPUB files in the library's file input, as the system picker would return them. */
export async function chooseFiles(page: Page, ...files: EpubFile[]): Promise<void> {
  await page.locator('.library > input[type=file]').setInputFiles(files.map(file => ({ ...file, mimeType: 'application/epub+zip' })));
}

/** Opens a book of the shelf from the keyboard, so the pointer stays where the test left it. */
export async function openFromShelf(page: Page, title?: string): Promise<void> {
  const books = page.locator('.shelf .book');
  const book = title === undefined ? books : books.filter({ hasText: title });
  await expect(book).toBeEnabled({ timeout: 15000 });
  await book.press('Enter');
}

/** Imports one EPUB into an empty library and opens it: an import alone stays in the library (LIB-017). */
export async function importAndOpen(page: Page, name: string, buffer: Buffer): Promise<void> {
  await chooseFiles(page, { name, buffer });
  await openFromShelf(page);
}
