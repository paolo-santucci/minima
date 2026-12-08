export const DEFAULT_WORDS_PER_MINUTE = 225;
export function remainingMinutes(words: number, wordsPerMinute = DEFAULT_WORDS_PER_MINUTE): number {
  if (!Number.isFinite(words) || words < 0) throw new RangeError('Invalid word count');
  if (!Number.isFinite(wordsPerMinute) || wordsPerMinute <= 0) throw new RangeError('Invalid reading speed');
  return Math.ceil(words / wordsPerMinute);
}
