/* SPDX-License-Identifier: MPL-2.0 */
import { decodeJournal, encodeJournal, emptyJournal, mergeJournals, type Journal } from './journal';

export interface RemoteSnapshot { content: string; revision: string }
export interface JournalProvider {
  read(): Promise<RemoteSnapshot | null>;
  /** Null revision means create-only. False means a conditional-write conflict. */
  compareAndSwap(expectedRevision: string | null, content: string): Promise<boolean>;
}
export interface JournalRepository {
  load(): Promise<Journal>;
  /** Atomically union with local operations, never replace the local journal. */
  merge(incoming: Journal): Promise<Journal>;
}
export interface PublicationPreparation {
  beforePublish(remote: Journal, merged: Journal): Promise<void>;
}
export interface SyncResult { attempts: number; uploaded: boolean; operationCount: number }

export class SyncEngine {
  constructor(private local: JournalRepository, private remote: JournalProvider, private maxAttempts = 4, private publications?: PublicationPreparation) {}

  async synchronize(): Promise<SyncResult> {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const snapshot = await this.remote.read();
      const remote = snapshot ? decodeJournal(snapshot.content) : emptyJournal();
      // Store fetched operations before publishing: interruption cannot discard a fetched edit.
      const merged = await this.local.merge(remote);
      const content = encodeJournal(merged);
      if (snapshot && content === encodeJournal(remote))
        return { attempts: attempt, uploaded: false, operationCount: merged.operations.length };
      if (!snapshot && merged.operations.length === 0)
        return { attempts: attempt, uploaded: false, operationCount: 0 };
      // Production orchestration must provide publication preparation before enabling sync.
      await this.publications?.beforePublish(remote,merged);
      if (await this.remote.compareAndSwap(snapshot?.revision ?? null, content))
        return { attempts: attempt, uploaded: true, operationCount: merged.operations.length };
    }
    throw new Error('Sync conflict retry limit exceeded; local changes retained');
  }
}

/** In-memory reference repository for protocol tests; not production persistence. */
export class MemoryJournalRepository implements JournalRepository {
  private journal: Journal;
  constructor(initial = emptyJournal()) { this.journal = mergeJournals(initial); }
  async load() { return decodeJournal(encodeJournal(this.journal)); }
  async merge(incoming: Journal) {
    const merged = mergeJournals(this.journal,incoming);
    this.journal = decodeJournal(encodeJournal(merged));
    return this.load();
  }
}
