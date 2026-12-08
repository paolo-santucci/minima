/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
export const DEFAULT_WORDS_PER_MINUTE = 225;
export function remainingMinutes(words: number, wordsPerMinute = DEFAULT_WORDS_PER_MINUTE): number {
  if (!Number.isFinite(words) || words < 0) throw new RangeError('Invalid word count');
  if (!Number.isFinite(wordsPerMinute) || wordsPerMinute <= 0) throw new RangeError('Invalid reading speed');
  return Math.ceil(words / wordsPerMinute);
}
