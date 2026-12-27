/* SPDX-License-Identifier: MPL-2.0 */
import type { ForegroundCycle, ForegroundSessionPorts } from './foreground-session';
import { cloudCleanup, type CloudCleanup } from './cloud-cleanup';
import type { JournalProvider } from './engine';
import { runCoverPass, type CoverPassControl, type CoverPassReport } from './cover-pass';
import { remoteCatalog } from './remote-catalog';
import {
  admissionRequestIds,
  syncFailure,
  syncForeground,
  type ProviderSession,
} from './provider-session';
import { nativeLibrary, readBookDescription } from '../native-library';
import { nativeSelectedBookMaterializer } from '../storage';
import { nativeStateRepository } from '../native-state';
import type { CloudDownloadPorts } from './cloud-download';
import { journalReview } from './journal-review';
import { drainCapture, SyncCoordinator, type CaptureRepository } from './coordinator';
import { DropboxJournalProvider } from './dropbox';
import { WebDavJournalProvider } from './webdav';
import { DropboxPublicationObjects, WebDavPublicationObjects } from './publication-providers';
import { PublicationTransfer, type PublicationObjects } from './publications';
import { nativeBinaryTransport, nativeHttpTransport } from './native-http';
import { nativeJournalRepository, nativeMaterializationIpc } from './native-repository';
import { nativeCloudDeletion, nativeCoverObjects, nativeRemoteLibrary } from './remote-library';
import type { SelectedTransferResult, TransferFlowControl } from './selected-book';

function publicationObjects(session: ProviderSession): PublicationObjects {
  const binary = nativeBinaryTransport(session);
  return session.kind === 'dropbox'
    ? new DropboxPublicationObjects(binary,session.destination)
    : new WebDavPublicationObjects(binary,session.destination);
}

function journalProvider(session: ProviderSession): JournalProvider {
  const http = nativeHttpTransport(session);
  return session.kind === 'dropbox'
    ? new DropboxJournalProvider(http,session.destination)
    : new WebDavJournalProvider(http,session.destination);
}

/**
 * The immutable publication objects of one approved session, fed by the local library. A book
 * whose content this device does not hold is published without its object (exception B), so the
 * library's own list is the `held` port.
 */
function nativePublicationTransfer(session: ProviderSession): PublicationTransfer {
  const library = nativeLibrary();
  if (!library) throw new Error('Native sync unavailable');
  return new PublicationTransfer(library, publicationObjects(session), async () => new Set((await library.list()).map(({ id }) => id)));
}

/**
 * The local journal with this device's own reading of the books it holds. Without it another
 * device arranges a cloud book by its title and author alone; that is no reason to stop a
 * synchronization, so only a cancellation passes.
 */
function describingRepository(): CaptureRepository {
  const local = nativeJournalRepository();
  const library = nativeLibrary();
  if (!local || !library) throw new Error('Native sync unavailable');
  const held = async () => new Set((await library.list()).map(({ id }) => id));
  return {
    load: () => local.load(),
    merge: incoming => local.merge(incoming),
    epoch: () => local.epoch(),
    adoptEpoch: epoch => local.adoptEpoch(epoch),
    capture: (maxSnapshots, control) => local.capture(maxSnapshots, control),
    describe: async control => {
      try {
        await local.describeBooks({ held, read: readBookDescription }, control);
      } catch (error) {
        control?.checkpoint();
        console.error('Minima: the books of this device could not be described', error);
      }
    },
  };
}

/**
 * Composes one coordinator for a native-approved provider session. The
 * session carries only the non-secret kind, generation and canonical
 * destination, so no adapter here receives a credential or derives a scope from
 * settings. Construction performs no provider traffic.
 */
export function nativeSyncCoordinator(session: ProviderSession): SyncCoordinator {
  return new SyncCoordinator(describingRepository(),journalProvider(session),nativePublicationTransfer(session));
}

/** Names a folder in the notes of the files deleted from it (LIB-018). */
export function cleanupScope({ kind, destination }: Pick<ProviderSession, 'kind' | 'destination'>): string {
  return kind + ' ' + destination;
}

/** One confirmed cleanup of the folder of an approved session. Construction performs no traffic. */
export function nativeCloudCleanup(session: ProviderSession, cleanup: CloudCleanup): ForegroundCycle {
  const local = nativeJournalRepository();
  const library = nativeLibrary();
  const deletion = nativeCloudDeletion(session);
  if (!local || !library || !deletion) throw new Error('Native sync unavailable');
  return cloudCleanup({
    local, library,
    remote: journalProvider(session),
    objects: publicationObjects(session),
    synchronize: nativeSyncCoordinator(session),
    scope: cleanupScope(session),
    delete: async bookId => {
      const reply = await deletion(bookId);
      if (!reply.ok) throw syncFailure(reply.code);
    },
    createId: () => crypto.randomUUID(),
  }, cleanup);
}

/**
 * Inert application ports for the one foreground session of this library.
 *
 * `admissionWatermark` is the canonical native decimal string a settings read
 * reported; the returned generator advances above it with exact `u64`
 * arithmetic. Acquisition returns the provider session, scope and historical
 * completion from native, so neither a credential nor a configuration is
 * inferred here. No command runs until the owner starts an explicit action.
 */
export function nativeForegroundPorts(admissionWatermark: string): ForegroundSessionPorts {
  return {
    acquisition: { acquire: requestId => syncForeground.acquire(requestId) },
    cancellation: { cancel: target => syncForeground.cancel(target) },
    finalization: { finish: input => syncForeground.finish(input) },
    cycle: session => nativeSyncCoordinator(session),
    nextRequestId: admissionRequestIds(admissionWatermark),
  };
}

/**
 * The cover pass of one run over the local library and the merged journal: held books upload,
 * live journal books not held download. `undefined` in the browser preview, where nothing is
 * transferred. Construction performs no traffic.
 */
export function nativeCoverPass(): ((session: ProviderSession, control: CoverPassControl) => Promise<CoverPassReport>) | undefined {
  const library = nativeLibrary();
  const journal = nativeJournalRepository();
  if (!library || !journal) return undefined;
  return (session, control) => {
    const covers = nativeCoverObjects(session);
    if (!covers) throw new Error('Native sync unavailable');
    return runCoverPass({
      held: async () => (await library.list()).map(({ id }) => id),
      live: async () => {
        const local = await journal.loadObserved();
        return remoteCatalog(local.journal, local.observed)
          .filter(({ status }) => status === 'live')
          .map(({ bookId }) => bookId);
      },
      upload: covers.uploadCover,
      download: covers.downloadCover,
    }, control);
  };
}

/** Reviews of one downloaded book before an edit that keeps arriving is reported. */
const INSTALL_ATTEMPTS = 3;

/** Whether a local edit reached the store after the review, so a new review can succeed. */
function editedSinceReview(result: SelectedTransferResult): boolean {
  return result.status === 'outcome' && result.outcome.kind === 'deferred'
    && (result.outcome.reason === 'pending-capture' || result.outcome.reason === 'stale-revision');
}

/**
 * The native parts of a tapped cloud download. The application supplies admission
 * and the screen ports. The provider session is the admitted one, passed per
 * call. Construction does not initiate traffic.
 *
 * Reading or importing any book stages an edit, and the native install refuses while one is
 * staged. The install therefore captures the edits into the local journal first; the next
 * synchronization publishes them. An edit made during the install starts a new review of the
 * same bytes, a bounded number of times.
 */
export function nativeCloudDownloadParts(): Pick<CloudDownloadPorts, 'remote' | 'installObject'> {
  const journal = nativeJournalRepository();
  const catalog = nativeMaterializationIpc();
  const state = nativeStateRepository();
  if (!journal || !catalog || !state) throw new Error('Native sync unavailable');
  const reviewing = (flow: TransferFlowControl) => journalReview({ journal, catalog, state, flow });
  const install: CloudDownloadPorts['installObject'] = async (bookId, bytes, flow) => {
    await drainCapture(journal);
    const review = await reviewing(flow)(bookId);
    switch (review.kind) {
      case 'capture-pending':
        return { status: 'outcome', outcome: { kind: 'deferred', reason: 'pending-capture' } };
      case 'removed':
        return { status: 'outcome', outcome: { kind: 'refused', reason: 'removed' } };
      case 'conflicted':
        return { status: 'outcome', outcome: { kind: 'refused', reason: 'book-conflict' } };
      // The card came from the journal, which no longer knows the book.
      case 'unknown':
        return { status: 'outcome', outcome: { kind: 'refused', reason: 'stale-review' } };
      case 'known': {
        if (review.install) {
          // The guarded selected-download path (mutation lease, revision and row guards) with
          // its read swapped to the bytes the caller already verified, so no second remote
          // read happens. The path re-verifies the bytes by design.
          const { install } = review;
          const materializer = nativeSelectedBookMaterializer(async id =>
            id === install.selection.bookId ? bytes : null);
          if (!materializer) throw new Error('Native sync unavailable');
          return materializer.transfer(install);
        }
        const { title, author, filename } = review.value;
        return { status: 'already-local', book: { id: bookId, title, author, filename } };
      }
    }
  };
  return {
    remote: session => {
      const remote = nativeRemoteLibrary(session);
      if (!remote) throw new Error('Native sync unavailable');
      return remote;
    },
    installObject: async (bookId, bytes, flow) => {
      let result = await install(bookId, bytes, flow);
      for (let attempt = 1; attempt < INSTALL_ATTEMPTS && editedSinceReview(result); attempt++) {
        result = await install(bookId, bytes, flow);
      }
      return result;
    },
  };
}
