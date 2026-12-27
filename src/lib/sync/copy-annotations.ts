/* SPDX-License-Identifier: MPL-2.0 */
/** What the journal knows a reader made in one book, whether or not its file is on this device. Pure. */
import type { Highlight } from '../model';
import { heads, type Journal, type ProgressValue } from './journal';

export interface CopyAnnotations {
  highlights: Highlight[];
  /** A highlight has versions the reader has not chosen between. */
  conflicted: boolean;
  /** The position left last, on any device; null when the book was never opened. */
  position: { cfi: string; fraction: number | null } | null;
  finished: boolean;
}

export function copyAnnotations(journal: Journal, bookId: string): CopyAnnotations {
  const result: CopyAnnotations = { highlights: [], conflicted: false, position: null, finished: false };
  let latest: ProgressValue | null = null;
  for (const versions of heads(journal).values()) {
    if (versions[0].bookId !== bookId) continue;
    const live = versions.filter(version => version.value !== null);
    for (const version of live) {
      if (version.kind === 'finished') result.finished = true;
      if (version.kind === 'progress' && version.value?.cfi
        && (!latest || Date.parse(version.value.readAt) > Date.parse(latest.readAt))) latest = version.value;
    }
    if (versions[0].kind !== 'highlight' || live.length === 0) continue;
    if (versions.length > 1) result.conflicted = true;
    else if (versions[0].value) result.highlights.push(versions[0].value);
  }
  if (latest?.cfi) result.position = { cfi: latest.cfi, fraction: latest.fraction ?? null };
  return result;
}
