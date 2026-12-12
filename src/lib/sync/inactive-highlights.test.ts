/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { emptyState, type ReadingState } from '../model';
import { ReadingStateService, type MigratableStateRepository } from '../state-repository';
import { InactiveHighlightMaterializer, ReaderSessionGate } from './inactive-highlights';

const id = 'a'.repeat(64);
const old = {...emptyState(id), cfi:'legacy-position'};
const canonical = {...old,cfi:'native-position'};
const projection = {state:canonical,observedUpdates:{},deferred:[]};
function fixture(legacy?: ReadingState, native?: ReadingState) {
  const browser = {get:vi.fn(async () => legacy),save:vi.fn(async () => {})};
  const sqlite: MigratableStateRepository = {
    get:vi.fn(async () => native),save:vi.fn(async () => {}),
    importIfMissing:vi.fn(async () => canonical),
  };
  const journal = {
    applyHighlights:vi.fn(async (_state:ReadingState) => projection),
    applyHighlightsForMissingState:vi.fn(async (_id:string) => projection),
  };
  const gate = new ReaderSessionGate();
  const states = new ReadingStateService(browser,sqlite);
  return {browser,sqlite,journal,gate,states,materializer:new InactiveHighlightMaterializer(gate,states,journal)};
}
describe('inactive highlight materialization', () => {
  it('uses the canonical migrated row, never the missing-row path for legacy data', async () => {
    const f = fixture(old);
    expect(await f.materializer.apply(id)).toEqual({status:'projected',projection});
    expect(f.sqlite.importIfMissing).toHaveBeenCalledWith(old);
    expect(f.journal.applyHighlights).toHaveBeenCalledWith(canonical);
    expect(f.journal.applyHighlightsForMissingState).not.toHaveBeenCalled();
  });
  it('uses absence CAS only when neither repository has a row', async () => {
    const f = fixture();
    await f.materializer.apply(id);
    expect(f.browser.get).toHaveBeenCalledWith(id);
    expect(f.sqlite.importIfMissing).not.toHaveBeenCalled();
    expect(f.journal.applyHighlightsForMissingState).toHaveBeenCalledWith(id);
    expect(f.journal.applyHighlights).not.toHaveBeenCalled();
    expect(await f.states.get(id)).toEqual(emptyState(id));
  });
  it('uses the native row without consulting stale legacy data', async () => {
    const f = fixture(old,canonical);
    await f.materializer.apply(id);
    expect(f.browser.get).not.toHaveBeenCalled();
    expect(f.journal.applyHighlights).toHaveBeenCalledWith(canonical);
  });
  it('defers before touching storage while a reader holds a lease', async () => {
    const f = fixture();
    const release = f.gate.tryAcquire(id)!;
    expect(await f.materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    expect(f.sqlite.get).not.toHaveBeenCalled();
    release();
    expect((await f.materializer.apply(id)).status).toBe('projected');
  });
  it('holds the lease across asynchronous migration and application, per book', async () => {
    const f = fixture(old);
    let finish!: (value:ReadingState) => void;
    f.sqlite.importIfMissing = vi.fn(() => new Promise<ReadingState>(resolve => {finish=resolve;}));
    const applying = f.materializer.apply(id);
    await vi.waitFor(() => expect(f.sqlite.importIfMissing).toHaveBeenCalled());
    expect(f.gate.tryAcquire(id)).toBeNull();
    expect(await f.materializer.apply(id)).toEqual({status:'deferred',reason:'reader-busy'});
    const other = f.gate.tryAcquire('b'.repeat(64));
    expect(other).not.toBeNull();
    other?.();
    finish(canonical);
    await applying;
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('releases after migration failures and does not apply or fall back', async () => {
    const f = fixture(old);
    f.sqlite.importIfMissing = vi.fn(async () => {throw new Error('disk error');});
    await expect(f.materializer.apply(id)).rejects.toThrow('disk error');
    expect(f.journal.applyHighlights).not.toHaveBeenCalled();
    expect(f.journal.applyHighlightsForMissingState).not.toHaveBeenCalled();
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('returns contention without retrying stale state and releases its lease', async () => {
    const f = fixture(old,canonical);
    const applyHighlights = vi.fn(async () => null);
    const materializer = new InactiveHighlightMaterializer(f.gate,f.states,
      {...f.journal,applyHighlights});
    expect(await materializer.apply(id)).toEqual({status:'deferred',reason:'storage-contention'});
    expect(applyHighlights).toHaveBeenCalledTimes(1);
    const release = f.gate.tryAcquire(id);
    expect(release).not.toBeNull();
    release?.();
  });
  it('does not let a stale double release unlock a newer lease', () => {
    const gate = new ReaderSessionGate();
    const first = gate.tryAcquire(id)!;
    first();
    const second = gate.tryAcquire(id)!;
    first();
    expect(gate.tryAcquire(id)).toBeNull();
    second();
  });
});
