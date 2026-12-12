/* SPDX-License-Identifier: MPL-2.0 */
import type { ReadingState } from './model';
import { emptyState } from './model';
import { DEFAULT_WORDS_PER_MINUTE } from './reading-time';

export interface StateRepository {
  get(id: string): Promise<ReadingState | undefined>;
  save(state: ReadingState): Promise<void>;
}
export interface MigratableStateRepository extends StateRepository {
  importIfMissing(state: ReadingState): Promise<ReadingState>;
}

function normalize(state: ReadingState): ReadingState {
  const speed = state.wordsPerMinute;
  if (Number.isInteger(speed) && speed >= 60 && speed <= 800) return state;
  return { ...state, wordsPerMinute: DEFAULT_WORDS_PER_MINUTE };
}

export class ReadingStateService {
  constructor(private legacy: StateRepository, private native?: MigratableStateRepository) {}

  /** Resolve legacy migration without inventing a persisted default row. */
  async getPersisted(id: string): Promise<ReadingState | undefined> {
    const current = await (this.native ?? this.legacy).get(id);
    if (current) return normalize(current);
    if (this.native) {
      const old = await this.legacy.get(id);
      if (old) return this.native.importIfMissing(normalize(old));
    }
    return undefined;
  }

  async get(id: string): Promise<ReadingState> {
    return (await this.getPersisted(id)) ?? emptyState(id);
  }

  save(state: ReadingState) {
    return (this.native ?? this.legacy).save(normalize(state));
  }
}
