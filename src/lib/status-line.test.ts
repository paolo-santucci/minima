/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { formatMinutes, nextStatusMode, normalizeStatusMode, statusShort, statusText, statusLabel } from './status-line';

describe('status line (bible §4.5)', () => {
  it('shows hours and minutes past an hour', () => {
    expect(formatMinutes(1)).toBe('1 min');
    expect(formatMinutes(59)).toBe('59 min');
    expect(formatMinutes(60)).toBe('1 h');
    expect(formatMinutes(80)).toBe('1 h 20 min');
    expect(formatMinutes(125)).toBe('2 h 5 min');
  });

  it('says the time left in the chapter', () => {
    expect(statusText('time', 12, 8)).toBe('12 min left in chapter');
    expect(statusText('time', 80, 8)).toBe('1 h 20 min left in chapter');
    expect(statusText('time', 0, 0)).toBe('End of chapter');
    expect(statusText('time', null, 8)).toBe('Chapter time unavailable');
  });

  it('says the pages left in the chapter', () => {
    expect(statusText('pages', 12, 8)).toBe('8 pages left in chapter');
    expect(statusText('pages', 12, 1)).toBe('1 page left in chapter');
    expect(statusText('pages', 0, 0)).toBe('Last page of chapter');
  });

  it('falls back to the time where pages are unknown, as in scrolled layout', () => {
    expect(statusText('pages', 12, null)).toBe('12 min left in chapter');
  });

  it('switches between time and pages on each tap', () => {
    expect(nextStatusMode('time')).toBe('pages');
    expect(nextStatusMode('pages')).toBe('time');
  });

  it('defaults to time', () => {
    expect(normalizeStatusMode(null)).toBe('time');
    expect(normalizeStatusMode('words')).toBe('time');
    expect(normalizeStatusMode('pages')).toBe('pages');
  });
});

describe('statusLabel', () => {
  it('starts with the visible text and names the action of the time mode', () => {
    expect(statusLabel('time', 12, 8)).toBe('12 min left in chapter. Show pages left');
    expect(statusLabel('time', 80, null)).toBe('1 h 20 min left in chapter. Show pages left');
    expect(statusLabel('time', 0, 8)).toBe('End of chapter. Show pages left');
    expect(statusLabel('time', null, null)).toBe('Chapter time unavailable. Show pages left');
  });

  it('names the action of the pages mode, and falls back to time without pages', () => {
    expect(statusLabel('pages', 12, 8)).toBe('8 pages left in chapter. Show time left');
    expect(statusLabel('pages', 12, 0)).toBe('Last page of chapter. Show time left');
    expect(statusLabel('pages', 12, null)).toBe('12 min left in chapter. Show pages left');
  });

  it('has a short form for the book map, without "in chapter" (bible §6.3)', () => {
    expect(statusShort('time', 12, 8)).toBe('12 min left');
    expect(statusShort('time', 80, 8)).toBe('1 h 20 min left');
    expect(statusShort('time', 0, 0)).toBe('End of chapter');
    expect(statusShort('pages', 12, 8)).toBe('8 pages left');
    expect(statusShort('pages', 12, 1)).toBe('1 page left');
    expect(statusShort('pages', 12, 0)).toBe('Last page');
  });

  it('has no short form where the value is unknown, instead of guessing', () => {
    expect(statusShort('time', null, 8)).toBe('');
    expect(statusShort('pages', null, null)).toBe('');
    expect(statusShort('pages', 12, null)).toBe('12 min left');
  });
});
