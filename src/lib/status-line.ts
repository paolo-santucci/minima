/* SPDX-License-Identifier: MPL-2.0 */
import { readerStrings, type ReaderStrings } from './reader-strings';
/**
 * The one line minima keeps on the page (bible §4.5, P1). A tap on it switches
 * between the time and the pages left in the chapter (owner decision,
 * 2026-12-17). The choice is device-local and never synchronized.
 */
export type StatusMode = 'time' | 'pages';

/** `59 min`, `1 h`, `1 h 20 min`. */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? hours + ' h' : hours + ' h ' + rest + ' min';
}

/**
 * The text of the status line. `pagesLeft` is null where the renderer has no
 * pages (scrolled layout, or before the first layout); the line then shows the
 * time rather than a guess.
 */
export function statusText(mode: StatusMode, minutes: number | null, pagesLeft: number | null,
  strings: ReaderStrings = readerStrings): string {
  if (mode === 'pages' && pagesLeft !== null) {
    return pagesLeft === 0 ? strings.lastPageOfChapter : strings.pagesLeftInChapter(pagesLeft);
  }
  if (minutes === null) return strings.chapterTimeUnknown;
  return minutes === 0 ? strings.endOfChapter : strings.timeLeftInChapter(formatMinutes(minutes));
}

/**
 * The short form of the status line, for `You are here · 12 min left` on the book map (bible §6.3):
 * the same value without "in chapter", since the row already sits under the chapter. Empty where
 * the value is unknown, so the map says only "You are here" rather than guessing.
 */
export function statusShort(mode: StatusMode, minutes: number | null, pagesLeft: number | null,
  strings: ReaderStrings = readerStrings): string {
  if (mode === 'pages' && pagesLeft !== null) {
    return pagesLeft === 0 ? strings.lastPage : strings.pagesLeft(pagesLeft);
  }
  if (minutes === null) return '';
  return minutes === 0 ? strings.endOfChapter : strings.timeLeft(formatMinutes(minutes));
}

/**
 * The accessible name of the status line: its visible text first (WCAG 2.5.3, label in
 * name), then the action a tap does (bible §11), for example
 * `12 min left in chapter. Show pages left`.
 */
export function statusLabel(mode: StatusMode, minutes: number | null, pagesLeft: number | null,
  strings: ReaderStrings = readerStrings): string {
  const showsPages = mode === 'pages' && pagesLeft !== null;
  return statusText(mode, minutes, pagesLeft, strings) + '. ' + (showsPages ? strings.showTimeLeft : strings.showPagesLeft);
}

export function nextStatusMode(mode: StatusMode): StatusMode {
  return mode === 'time' ? 'pages' : 'time';
}

export function normalizeStatusMode(value: unknown): StatusMode {
  return value === 'pages' ? 'pages' : 'time';
}

const KEY = 'minima.status-line.v1';
export function loadStatusMode(): StatusMode {
  try { return normalizeStatusMode(localStorage.getItem(KEY)); }
  catch { return 'time'; }
}
export function saveStatusMode(mode: StatusMode): void {
  localStorage.setItem(KEY, mode);
}
