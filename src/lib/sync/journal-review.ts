// SPDX-License-Identifier: MPL-2.0
/**
 * What the journal and this device say about one publication before the book downloaded for
 * its cloud card is installed.
 *
 * One job: read and classify. Nothing is written or observed here. The install plan is
 * advisory; the guarded native transaction rechecks the revision, rows and lease and owns
 * every refusal, so no eligibility rule is repeated here.
 */
import type { ReadingState } from '../model';
import { heads, type BookValue } from './journal';
import type { NativeMaterializationIpc } from './native-repository';
import type { PersistentJournalRepository } from './persistent';
import { syncFailure } from './provider-session';
import type { SelectedBookTransferConfirmation, TransferFlowControl } from './selected-book';

/** What the journal says about the downloaded SHA-256. */
export type BookReview =
  /** No journal entry has this id: the card the download started from is stale. */
  | { kind: 'unknown' }
  | {
      kind: 'known';
      /** The current head's value. */
      value: BookValue;
      /** The reviewed transfer, or `null` when the bytes are already on this device. */
      install: SelectedBookTransferConfirmation | null;
    }
  /** The book was removed here or in the journal. */
  | { kind: 'removed' }
  /** The journal holds concurrent versions that the user has not resolved. */
  | { kind: 'conflicted' }
  /** Local edits are not captured yet, so the journal cannot answer. */
  | { kind: 'capture-pending' };

export interface JournalReviewPorts {
  journal: Pick<PersistentJournalRepository, 'loadObserved'>;
  catalog: Pick<NativeMaterializationIpc, 'listMaterializationCatalog'>;
  state: { getV2(bookId: string): Promise<ReadingState | undefined> };
  /** The application flow the planned install belongs to. */
  flow: TransferFlowControl;
}

/**
 * Builds the review of one SHA-256.
 *
 * Rejects with `journal-contention` when the journal and the native rows belong to
 * different revisions, and with the underlying error of a failed read.
 */
export function journalReview(ports: JournalReviewPorts): (sha256: string) => Promise<BookReview> {
  return async (sha256) => {
    const local = await ports.journal.loadObserved();
    const catalog = await ports.catalog.listMaterializationCatalog();
    if (local.pending || catalog.pendingCapture) return { kind: 'capture-pending' };
    if (local.revision !== catalog.revision) throw syncFailure('journal-contention');

    const item = catalog.items.find(candidate => candidate.metadata.id === sha256);
    const versions = (heads(local.journal).get(sha256 + '/book') ?? [])
      .flatMap(operation => operation.kind === 'book' ? [operation] : []);
    if (item?.removed || (versions.length > 0 && versions.every(version => version.value === null))) {
      return { kind: 'removed' };
    }
    if (versions.length === 0) return { kind: 'unknown' };
    const [head] = versions;
    if (versions.length > 1 || head.value === null) return { kind: 'conflicted' };

    const known = { kind: 'known' as const, value: head.value };
    if (item?.content.kind === 'present') return { ...known, install: null };
    return {
      ...known,
      install: {
        selection: {
          bookId: sha256, revision: catalog.revision, operationId: head.id,
          // A retained row without bytes is redownloaded; otherwise this is the first install.
          kind: item ? 'redownload' : 'download',
        },
        expected: {
          metadata: item?.metadata ?? null,
          state: (await ports.state.getV2(sha256)) ?? null,
          content: item?.content ?? null,
          removed: false,
        },
        flow: ports.flow,
      },
    };
  };
}
