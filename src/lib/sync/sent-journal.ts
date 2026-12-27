/* SPDX-License-Identifier: MPL-2.0 */
/**
 * What the sync details say about changes still to send (bible §6.6). A converged run leaves this
 * device and the cloud with the same journal, so a journal that has grown since then holds changes
 * the cloud lacks. The mark is device-local and descriptive only: no run ever reads it.
 */
const KEY = 'minima.sent-journal.v1';

export interface SentJournal {
  readonly configurationId: string;
  readonly operations: number;
}

/** `unknown` when no converged run of this configuration was recorded here: nothing is claimed then. */
export type Unsent = 'none' | 'waiting' | 'unknown';

export function loadSentJournal(): SentJournal | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { configurationId, operations } = value as Record<string, unknown>;
    if (typeof configurationId !== 'string' || !Number.isSafeInteger(operations)) return null;
    return { configurationId, operations: operations as number };
  } catch { return null; }
}

/** The mark only words a line, so a full or missing storage loses it silently. */
export function saveSentJournal(sent: SentJournal): void {
  try { localStorage.setItem(KEY, JSON.stringify({ configurationId: sent.configurationId, operations: sent.operations })); }
  catch { /* the line is left out */ }
}

export function unsentChanges(input: {
  /** Local work not captured into the journal yet. */
  pending: boolean;
  /** Operations the journal holds now; null before it was read. */
  operations: number | null;
  sent: SentJournal | null;
  configurationId: string | null;
}): Unsent {
  if (input.pending) return 'waiting';
  const { operations, sent, configurationId } = input;
  if (operations === null || sent === null || sent.configurationId !== configurationId) return 'unknown';
  return operations === sent.operations ? 'none' : 'waiting';
}
