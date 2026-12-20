/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { ReadingStateService, type StateRepository } from './state-repository';
import { emptyState, type ReadingState } from './model';
const old = { ...emptyState('book'), cfi: 'old-cfi' };
const newer = { ...old, cfi: 'new-cfi' };
const repository = (value?: ReadingState) => ({
  get: vi.fn<StateRepository['get']>(async () => value),
  save: vi.fn<StateRepository['save']>(async () => {}),
});
describe('reading state storage', () => {
  it('reads and writes through the single repository', async () => {
    const store = repository(old);
    const service = new ReadingStateService(store);
    expect(await service.get('book')).toEqual(old);
    await service.save(newer);
    expect(store.save).toHaveBeenCalledWith(newer);
  });
  it('reports an absent row as undefined and defaults only on get, without writing', async () => {
    const store = repository();
    const service = new ReadingStateService(store);
    expect(await service.getPersisted('absent')).toBeUndefined();
    expect(await service.get('absent')).toEqual(emptyState('absent'));
    expect(store.save).not.toHaveBeenCalled();
  });
  it('normalizes an invalid speed on read and on write', async () => {
    const store = repository({ ...old, wordsPerMinute: NaN });
    const service = new ReadingStateService(store);
    expect((await service.get('book')).wordsPerMinute).toBe(225);
    await service.save({ ...old, wordsPerMinute: 5000 });
    expect(store.save).toHaveBeenCalledWith({ ...old, wordsPerMinute: 225 });
  });
  it('keeps the fraction while normalizing the speed', async () => {
    const store = repository();
    await new ReadingStateService(store).save({ ...old, fraction: 0.4, wordsPerMinute: 5000 });
    expect(store.save).toHaveBeenCalledWith({ ...old, fraction: 0.4, wordsPerMinute: 225 });
  });
  it('propagates repository failures', async () => {
    const store = repository();
    store.get.mockRejectedValue(new Error('disk error'));
    store.save.mockRejectedValue(new Error('disk full'));
    const service = new ReadingStateService(store);
    await expect(service.get('book')).rejects.toThrow('disk error');
    await expect(service.save(old)).rejects.toThrow('disk full');
  });
});
