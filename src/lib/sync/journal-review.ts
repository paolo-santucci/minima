// SPDX-License-Identifier: MPL-2.0
/**
 * What the journal and this device say about one publication before a discovered file is
 * installed for it: the `review` port of `discovered-download`.
 *
 * One job: read and classify. Nothing is written or observed here. The install plan is
 * advisory; the guarded native transaction rechecks the revision, rows and lease and owns
 * every refusal, so no eligibility rule is repeated here.
 */
import type { ReadingState } from '../model';
import type { DiscoveredBookReview } from './discovered-download';
import { heads } from './journal';
import type { NativeMaterializationIpc } from './native-repository';
import type { PersistentJournalRepository } from './persistent';
import { syncFailure } from './provider-session';
import type { TransferFlowControl } from './selected-book';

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
export function journalReview(ports: JournalReviewPorts): (sha256: string) => Promise<DiscoveredBookReview> {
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

    const known = { kind: 'known' as const, value: head.value, heads: [head.id] };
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
