/* SPDX-License-Identifier: MPL-2.0 */
import type { ForegroundSessionPorts } from './foreground-session';
import {
  admissionRequestIds,
  syncForeground,
  type ProviderSession,
} from './provider-session';
import { nativeLibrary } from '../native-library';
import { nativeSelectedBookMaterializer, nativeUnknownBookPorts } from '../storage';
import { nativeStateRepository } from '../native-state';
import type { ExtractionPorts } from '../remote-extraction';
import type { CataloguePorts } from './catalogue-run';
import type { CloudDownloadPorts } from './cloud-download';
import { discoveringCycle } from './discovery-cycle';
import { journalReview } from './journal-review';
import { publicationPolicy, type PublicationPolicy } from './source-presence';
import { createUnknownBook, type UnknownBook } from './unknown-book';
import { SyncCoordinator } from './coordinator';
import { DropboxJournalProvider } from './dropbox';
import { WebDavJournalProvider } from './webdav';
import { DropboxPublicationObjects, WebDavPublicationObjects } from './publication-providers';
import { PublicationTransfer } from './publications';
import { nativeBinaryTransport, nativeHttpTransport } from './native-http';
import { nativeJournalRepository, nativeMaterializationIpc } from './native-repository';
import {
  downloadDiscovered,
  type DiscoveredBookReview,
  type DiscoveredDownloadResult,
} from './discovered-download';
import {
  nativeRemoteLibrary,
  nativeRemoteShelf,
  type DownloadOptions,
  type RemoteFileKey,
  type RemoteLibraryPort,
} from './remote-library';
import type { SelectedBookTransferConfirmation, TransferFlowControl } from './selected-book';

/** The immutable publication objects of one approved session, fed by the local library. */
function nativePublicationTransfer(session: ProviderSession, policy?: PublicationPolicy): PublicationTransfer {
  const library = nativeLibrary();
  if (!library) throw new Error('Native sync unavailable');
  const binary = nativeBinaryTransport(session);
  const objects = session.kind === 'dropbox'
    ? new DropboxPublicationObjects(binary,session.destination)
    : new WebDavPublicationObjects(binary,session.destination);
  return new PublicationTransfer(library,objects,policy);
}

/**
 * Composes one coordinator for a native-approved provider session. The
 * session carries only the non-secret kind, generation and canonical
 * destination, so no adapter here receives a credential or derives a scope from
 * settings. The immutable publication transfer is mandatory; without an argument
 * it has no publication policy and uploads every newly live book. Construction
 * performs no provider traffic.
 */
export function nativeSyncCoordinator(
  session: ProviderSession,
  publications: PublicationTransfer = nativePublicationTransfer(session),
): SyncCoordinator {
  const local = nativeJournalRepository();
  if (!local) throw new Error('Native sync unavailable');
  const http = nativeHttpTransport(session);
  const journal = session.kind === 'dropbox'
    ? new DropboxJournalProvider(http,session.destination)
    : new WebDavJournalProvider(http,session.destination);
  return new SyncCoordinator(local,journal,publications);
}

/**
 * The cycle of one "Synchronize now" over one session: the folder listing, the
 * publish and the source fallback share the session, the publication policy and
 * the transfer. Also returns the adapter whose listing a cancellation must stop.
 */
function nativeDiscoveringCycle(session: ProviderSession) {
  const local = nativeJournalRepository();
  const library = nativeLibrary();
  const remote = nativeRemoteLibrary(session);
  const shelf = nativeRemoteShelf(session.kind);
  if (!local || !library || !remote || !shelf) throw new Error('Native sync unavailable');
  const policy = publicationPolicy({ shelf, remote, library });
  const transfer = nativePublicationTransfer(session, policy);
  const cycle = discoveringCycle({
    provider: session,
    remote,
    coordinator: nativeSyncCoordinator(session, transfer),
    fallback: { journal: () => local.load(), policy, transfer },
  });
  return { cycle, remote };
}

/**
 * Inert application ports for the one foreground session of this library.
 *
 * `admissionWatermark` is the canonical native decimal string a settings read
 * reported; the returned generator advances above it with exact `u64`
 * arithmetic. Acquisition returns the provider session, scope and historical
 * completion from native, so neither a credential nor a configuration is
 * inferred here. No command runs until the owner starts an explicit action.
 * Cancelling a run also stops the folder listing of its cycle.
 */
export function nativeForegroundPorts(admissionWatermark: string): ForegroundSessionPorts {
  let listing: Pick<RemoteLibraryPort, 'cancelDiscovery'> | undefined;
  return {
    acquisition: { acquire: requestId => syncForeground.acquire(requestId) },
    cancellation: {
      cancel: async target => {
        const [run] = await Promise.all([
          syncForeground.cancel(target),
          // The run's own answer is authoritative: a listing that cannot be
          // stopped ends by itself and its result is discarded.
          listing?.cancelDiscovery().catch(() => undefined),
        ]);
        return run;
      },
    },
    finalization: { finish: input => syncForeground.finish(input) },
    cycle: session => {
      const { cycle, remote } = nativeDiscoveringCycle(session);
      listing = remote;
      return cycle;
    },
    nextRequestId: admissionRequestIds(admissionWatermark),
  };
}

/** Prepare an explicit selected-download action using the same provider
 * session as synchronization. Construction does not initiate traffic. */
export function nativeSelectedDownload(session: ProviderSession) {
  const binary = nativeBinaryTransport(session);
  const remote = session.kind === 'dropbox'
    ? new DropboxPublicationObjects(binary,session.destination)
    : new WebDavPublicationObjects(binary,session.destination);
  const materializer = nativeSelectedBookMaterializer(id => remote.read(id));
  if (!materializer) throw new Error('Native sync unavailable');
  return materializer;
}

/** Installs bytes already in memory through the guarded selected-download path. */
async function installBytes(bytes: ArrayBuffer, confirmation: SelectedBookTransferConfirmation) {
  const materializer = nativeSelectedBookMaterializer(async id =>
    id === confirmation.selection.bookId ? bytes : null);
  if (!materializer) throw new Error('Native sync unavailable');
  return materializer.transfer(confirmation);
}

/**
 * Prepare the first open of one discovered remote file with the same provider
 * session as synchronization. The install is the guarded selected-download path
 * (mutation lease, revision and row guards) with its read swapped to the bytes
 * that were just verified, so a second remote read never happens. The bytes are
 * copied once for the install and verified twice (the flow, then the install
 * path, which re-verifies by design). `review` is the application's journal
 * lookup for the downloaded SHA-256; `open` takes the application flow whose
 * generation is captured before the download, the SHA-256 the caller wants (other
 * bytes are refused) and the options of the file read. Construction does not
 * initiate traffic; `open` is the explicit action. Callers should route a row
 * they know is already linked to the local book (opening downloads first) and run
 * one open per book id at a time.
 */
export function nativeDiscoveredDownload(
  session: ProviderSession,
  review: (sha256: string) => Promise<DiscoveredBookReview>,
): {
  open(
    file: RemoteFileKey,
    flow: TransferFlowControl,
    expected?: string,
    options?: DownloadOptions,
  ): Promise<DiscoveredDownloadResult>;
} {
  const remote = nativeRemoteLibrary(session);
  if (!remote) throw new Error('Native sync unavailable');
  const create = async (book: UnknownBook) => {
    const ports = nativeUnknownBookPorts();
    if (!ports) throw new Error('Native sync unavailable');
    return createUnknownBook(ports, book);
  };
  return {
    open: (file, flow, expected, options) => downloadDiscovered({
      remote: { ...remote, download: (key, maxBytes) => remote.download(key, maxBytes, options) },
      flow,
      review,
      install: installBytes,
      create,
    }, file, expected),
  };
}

/**
 * The native parts of a tapped cloud download. The application supplies admission
 * and the screen ports. The provider session is the admitted one, passed per
 * call. Construction does not initiate traffic.
 */
export function nativeCloudDownloadParts(): Pick<
  CloudDownloadPorts,
  'remote' | 'openDiscovered' | 'installObject' | 'appendSource'
> {
  const journal = nativeJournalRepository();
  const catalog = nativeMaterializationIpc();
  const state = nativeStateRepository();
  if (!journal || !catalog || !state) throw new Error('Native sync unavailable');
  const reviewing = (flow: TransferFlowControl) => journalReview({ journal, catalog, state, flow });
  return {
    remote: session => {
      const remote = nativeRemoteLibrary(session);
      if (!remote) throw new Error('Native sync unavailable');
      return remote;
    },
    openDiscovered: (session, file, flow, expected, options) =>
      nativeDiscoveredDownload(session, reviewing(flow)).open(file, flow, expected, options),
    installObject: async (bookId, bytes, flow) => {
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
          if (review.install) return installBytes(bytes, review.install);
          const { title, author, filename } = review.value;
          return { status: 'already-local', book: { id: bookId, title, author, filename } };
        }
      }
    },
    appendSource: async (change, parents) => {
      if (change.kind !== 'book') throw new Error('Only a book change records a source');
      return journal.appendBookSource(change, parents);
    },
  };
}

/**
 * The native ports of the catalogue run, which reads titles and covers of listed
 * files. `makeThumbnail` needs a canvas, so the application supplies it; without
 * it only small covers are kept. Construction does not initiate traffic.
 */
export function nativeCataloguePorts(
  reloadShelf: CataloguePorts['reloadShelf'],
  makeThumbnail?: ExtractionPorts['makeThumbnail'],
): CataloguePorts {
  return {
    library: session => {
      const remote = nativeRemoteLibrary(session);
      if (!remote) throw new Error('Native sync unavailable');
      return remote;
    },
    makeThumbnail,
    reloadShelf,
  };
}
