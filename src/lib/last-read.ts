// SPDX-License-Identifier: MPL-2.0
/**
 * The book last read on this device, for the library's Continue reading card
 * (bible §6.6). Device-local and descriptive only: it never decides where a
 * book opens, which stays the stored reading state's job.
 */
export interface LastRead {
  id: string;
  /** The chapter title where the reader left off; empty when the book has none there. */
  chapter: string;
}

export function normalizeLastRead(value: unknown): LastRead | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<Record<keyof LastRead, unknown>>;
  if (typeof v.id !== 'string' || !/^[0-9a-f]{64}$/.test(v.id)) return null;
  return { id: v.id, chapter: typeof v.chapter === 'string' ? v.chapter.slice(0, 200) : '' };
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
