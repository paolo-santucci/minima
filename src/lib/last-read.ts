// SPDX-License-Identifier: MPL-2.0
import { statusText } from './status-line';

/**
 * The book last read on this device, for the library's Continue reading card
 * (bible §6.6). Device-local and descriptive only: it never decides where a
 * book opens, which stays the stored reading state's job.
 */
export interface LastRead {
  id: string;
  /** The chapter title where the reader left off; empty when the book has none there. */
  chapter: string;
  /** Estimated minutes left in that chapter when the reader left, as the status line showed them; null when it had no estimate. */
  minutes: number | null;
}

export function normalizeLastRead(value: unknown): LastRead | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<Record<keyof LastRead, unknown>>;
  if (typeof v.id !== 'string' || !/^[0-9a-f]{64}$/.test(v.id)) return null;
  const minutes = typeof v.minutes === 'number' && Number.isInteger(v.minutes) && v.minutes >= 0 && v.minutes <= 100_000 ? v.minutes : null;
  return { id: v.id, chapter: typeof v.chapter === 'string' ? v.chapter.slice(0, 200) : '', minutes };
}

/**
 * Where the reader is, as the Continue reading card says it (bible §6.6): the chapter, then the
 * time left in it. An unknown estimate is left out rather than guessed, and an empty chapter
 * title leaves the time alone.
 */
export function lastReadWhere(value: LastRead): string {
  const time = value.minutes === null ? '' : statusText('time', value.minutes, null);
  return [value.chapter, time].filter(Boolean).join(' · ');
}

/**
 * The card after a relocation, before its new estimate is known. In the same chapter the last
 * estimate stays, so the card does not lose its time on every page; in another chapter, or another
 * book, it describes the wrong place and is dropped.
 */
export function relocatedLastRead(previous: LastRead | null, id: string, chapter: string): LastRead {
  const samePlace = previous?.id === id && previous.chapter === chapter.slice(0, 200);
  return { id, chapter, minutes: samePlace ? previous.minutes : null };
}

const KEY = 'minima.last-read.v1';
export function loadLastRead(): LastRead | null {
  try { return normalizeLastRead(JSON.parse(localStorage.getItem(KEY) ?? 'null')); }
  catch { return null; }
}
export function saveLastRead(value: LastRead): void {
  const normalized = normalizeLastRead(value);
  if (normalized) localStorage.setItem(KEY, JSON.stringify(normalized));
}
