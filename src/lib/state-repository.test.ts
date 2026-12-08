/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { ReadingStateService, type MigratableStateRepository, type StateRepository } from './state-repository';
import { emptyState } from './model';
const old = { ...emptyState('book'), cfi: 'old-cfi' };
const newer = { ...old, cfi: 'new-cfi' };
const legacy = (value = old): StateRepository => ({ get: vi.fn(async () => value), save: vi.fn(async () => {}) });
const native = (value?: typeof old): MigratableStateRepository => ({
  get: vi.fn(async () => value),
  save: vi.fn(async () => {}),
  importIfMissing: vi.fn(async state => state),
});
describe('reading state storage', () => {
  it('uses the browser repository without a native runtime', async () => {
    const browser = legacy();
    const service = new ReadingStateService(browser);
    expect(await service.get('book')).toEqual(old);
    await service.save(newer);
    expect(browser.save).toHaveBeenCalledWith(newer);
  });
  it('imports legacy data only when SQLite has no record', async () => {
    const browser = legacy();
    const sqlite = native();
    const service = new ReadingStateService(browser, sqlite);
    expect(await service.get('book')).toEqual(old);
    expect(sqlite.importIfMissing).toHaveBeenCalledWith(old);
    expect(browser.save).not.toHaveBeenCalled();
    await service.save(newer);
    expect(sqlite.save).toHaveBeenCalledWith(newer);
  });
  it('does not overwrite a newer native state', async () => {
    const browser = legacy();
    const sqlite = native(newer);
    expect(await new ReadingStateService(browser, sqlite).get('book')).toEqual(newer);
    expect(browser.get).not.toHaveBeenCalled();
    expect(sqlite.importIfMissing).not.toHaveBeenCalled();
  });
  it('returns the canonical state if migration races with a write', async () => {
    const sqlite = native();
    sqlite.importIfMissing = vi.fn(async () => newer);
    expect(await new ReadingStateService(legacy(), sqlite).get('book')).toEqual(newer);
  });
  it('never silently falls back after a native failure', async () => {
    const browser = legacy();
    const sqlite = native();
    sqlite.get = vi.fn(async () => { throw new Error('disk error'); });
    await expect(new ReadingStateService(browser, sqlite).get('book')).rejects.toThrow('disk error');
    expect(browser.get).not.toHaveBeenCalled();
  });
  it('normalizes invalid legacy speed and provides defaults for missing books', async () => {
    const browser = legacy({ ...old, wordsPerMinute: NaN });
    const sqlite = native();
    expect((await new ReadingStateService(browser, sqlite).get('book')).wordsPerMinute).toBe(225);
    const empty = { get: vi.fn(async () => undefined), save: vi.fn(async () => {}) };
    expect(await new ReadingStateService(empty, sqlite).get('absent')).toEqual(emptyState('absent'));
  });
});
