/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The reading positions the reader has already chosen between, per book (bible §6.7). Device-local and
 * never synchronized: the resume review asks about a position of another device once, and again only when
 * that device reads on, which gives it a new operation. Losing this record only repeats a question.
 */
export const RESUME_ANSWERS_KEY = 'minima.resume-answers.v1';
/** The newest answers kept, one per book. */
const MAX_BOOKS = 500;

type Answers = Map<string, string[]>;

function load(): Answers {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RESUME_ANSWERS_KEY) ?? '[]');
    if (!Array.isArray(stored)) return new Map();
    return new Map(stored.filter((entry): entry is [string, string[]] =>
      Array.isArray(entry) && typeof entry[0] === 'string' &&
      Array.isArray(entry[1]) && entry[1].every(id => typeof id === 'string')));
  } catch { return new Map(); }
}

/** The operations of the positions already answered for a book. Never throws. */
export function answeredPositions(bookId: string): ReadonlySet<string> {
  return new Set(load().get(bookId));
}

/** Records every position a review listed as answered, replacing the book's earlier answer. Never throws. */
export function rememberAnswer(bookId: string, operationIds: readonly string[]): void {
  const answers = load();
  answers.delete(bookId); // moves the book to the newest end
  answers.set(bookId, [...operationIds]);
  try { localStorage.setItem(RESUME_ANSWERS_KEY, JSON.stringify([...answers].slice(-MAX_BOOKS))); }
  catch { /* the question comes back at the next open; reading goes on */ }
}
