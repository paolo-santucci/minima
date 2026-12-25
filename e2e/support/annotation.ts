/* SPDX-License-Identifier: MPL-2.0 */
// Shared Playwright steps for the Selection bar (bible §6.4): one place names the toolbar, so a
// change to its label or actions is a one-line edit. Every helper reaches the bar by role, as a
// reader's assistive technology does.
import { expect, type Frame, type Locator, type Page } from '@playwright/test';
import { annotationStrings } from '../../src/lib/strings';

/** A run of characters inside one paragraph of the book frame. */
export interface TextRange { paragraph?: number; start?: number; end?: number }

/** The annotation toolbar: it exists only while a passage is selected or a highlight is targeted. */
export const selectionBar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Annotation' });

/** Selects a run of characters in the book frame, as the pointer or the keyboard would leave it. */
export async function selectRange(frame: Frame, { paragraph = 0, start = 0, end = 30 }: TextRange = {}): Promise<void> {
  await frame.evaluate(({ paragraph, start, end }) => {
    const range = document.createRange();
    const text = document.querySelectorAll('p')[paragraph]!.firstChild!;
    range.setStart(text, start); range.setEnd(text, end);
    const selection = document.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }, { paragraph, start, end });
}

/**
 * Highlights the current selection with the bar's Highlight button. `enter` presses the button from
 * the keyboard instead of clicking it, for the specs that check keyboard activation and focus.
 */
export async function highlightSelection(page: Page, activate: 'click' | 'enter' = 'click'): Promise<void> {
  const button = selectionBar(page).getByRole('button', { name: 'Highlight', exact: true });
  if (activate === 'enter') await button.press('Enter'); else await button.click();
  await expect(selectionBar(page)).toHaveCount(0);
}

/** The middle of a run of characters, in page coordinates: where a pointer lands on that text. */
/** Exported so a spec can aim a drag or a touch at the same place a tap would land. */
export async function pointOn(frame: Frame, { paragraph = 0, start = 0, end = 30 }: TextRange): Promise<{ x: number; y: number }> {
  const inside = await frame.evaluate(({ paragraph, start, end }) => {
    const range = document.createRange();
    const text = document.querySelectorAll('p')[paragraph]!.firstChild!;
    range.setStart(text, start); range.setEnd(text, end);
    const rect = range.getClientRects()[0]!;
    return { x: rect.left + Math.min(rect.width / 2, 40), y: rect.top + rect.height / 2 };
  }, { paragraph, start, end });
  // The paginator makes the frame as wide as the section and scrolls it: the frame's own box places it.
  const box = (await (await frame.frameElement()).boundingBox())!;
  return { x: box.x + inside.x, y: box.y + inside.y };
}

/** A tap on an existing highlight: it targets the highlight and never turns the page. */
export async function tapHighlight(page: Page, frame: Frame, range: TextRange = {}): Promise<void> {
  const { x, y } = await pointOn(frame, range);
  await page.mouse.click(x, y);
}

/** A right-click on an existing highlight: the same bar as a tap. */
export async function rightClickHighlight(page: Page, frame: Frame, range: TextRange = {}): Promise<void> {
  const { x, y } = await pointOn(frame, range);
  await page.mouse.click(x, y, { button: 'right' });
}

/**
 * Tracks the IndexedDB transactions of the browser preview that write. A hook on `put` only says a write
 * was issued: the transaction commits a moment later, and a navigation in between drops it, so a spec that
 * reloads or leaves the page right after "saved" must wait for `awaitCommitted` first.
 */
export const trackCommits = (page: Page): Promise<void> => page.addInitScript(() => {
  const pending = new Set<IDBTransaction>();
  (window as unknown as { __txPending: Set<IDBTransaction> }).__txPending = pending;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const transaction = this.transaction;
    if (!pending.has(transaction)) {
      pending.add(transaction);
      for (const end of ['complete', 'abort', 'error']) transaction.addEventListener(end, () => pending.delete(transaction), { once: true });
    }
    return put.apply(this, args);
  };
});

/** Resolves once every write transaction seen by `trackCommits` has ended, so a reload keeps what was saved. */
export const awaitCommitted = (page: Page): Promise<void> =>
  expect.poll(() => page.evaluate(() => (window as unknown as { __txPending?: Set<IDBTransaction> }).__txPending?.size ?? 0)).toBe(0);

/** The text in the note sheet's field. */
export const readNote = (page: Page): Promise<string> =>
  page.getByRole('textbox', { name: 'Note', exact: true }).inputValue();

/** The note a book-map card shows under its passage; a card without a note has none. */
export const cardNotes = (page: Page): Locator => page.locator('.book-map .quote .note');

/** Opens the actions of a book-map card from its focus-only button, as the keyboard would. */
export async function openCardActions(page: Page, index = 0): Promise<Locator> {
  await page.getByRole('button', { name: annotationStrings.highlightActions, exact: true }).nth(index).press('Enter');
  const actions = page.getByRole('dialog', { name: annotationStrings.highlight, exact: true });
  await expect(actions).toBeVisible();
  return actions;
}

/** Writes the note of a book-map card through its actions and the note sheet. */
export async function writeCardNote(page: Page, text: string, index = 0): Promise<void> {
  await (await openCardActions(page, index)).getByRole('button', { name: /^(Add|Edit) note$/ }).click();
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
}

/** Deletes the highlight of a book-map card through its actions. */
export async function deleteCard(page: Page, index = 0): Promise<void> {
  await (await openCardActions(page, index)).getByRole('button', { name: annotationStrings.deleteHighlight, exact: true }).click();
}
