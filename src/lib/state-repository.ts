/* SPDX-License-Identifier: MPL-2.0 */
import type { ReadingState } from './model';
import { emptyState } from './model';
import { DEFAULT_WORDS_PER_MINUTE } from './reading-time';

/** One persisted reading-state store, chosen by the composition root. */
export interface StateRepository {
  get(id: string): Promise<ReadingState | undefined>;
  save(state: ReadingState): Promise<void>;
}

function normalize(state: ReadingState): ReadingState {
  const speed = state.wordsPerMinute;
  if (Number.isInteger(speed) && speed >= 60 && speed <= 800) return state;
  return { ...state, wordsPerMinute: DEFAULT_WORDS_PER_MINUTE };
}

export class ReadingStateService {
  constructor(private repository: StateRepository) {}

  /** Normalized persisted row or undefined; never invents a default row. Errors propagate. */
  async getPersisted(id: string): Promise<ReadingState | undefined> {
    const current = await this.repository.get(id);
    return current ? normalize(current) : undefined;
  }

  async get(id: string): Promise<ReadingState> {
    return (await this.getPersisted(id)) ?? emptyState(id);
  }

  save(state: ReadingState): Promise<void> {
    return this.repository.save(normalize(state));
  }
}
