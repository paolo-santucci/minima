/* SPDX-License-Identifier: MPL-2.0 */
import type { ProviderSession } from './provider-session';
import { nativeLibrary } from '../native-library';
import { nativeSelectedBookMaterializer } from '../storage';
import { SyncCoordinator } from './coordinator';
import { DropboxJournalProvider } from './dropbox';
import { WebDavJournalProvider } from './webdav';
import { DropboxPublicationObjects, WebDavPublicationObjects } from './publication-providers';
import { PublicationTransfer } from './publications';
import { nativeBinaryTransport, nativeHttpTransport } from './native-http';
import { nativeJournalRepository } from './native-repository';

/**
 * Composes one coordinator for a native-approved provider session. The
 * session carries only the non-secret kind, generation and canonical
 * destination; native injects the credential, so no adapter here receives one.
 * Construction performs no provider traffic.
 */
export function nativeSyncCoordinator(session: ProviderSession): SyncCoordinator {
  const local = nativeJournalRepository();
  const library = nativeLibrary();
  if (!local || !library) throw new Error('Native sync unavailable');
  const http = nativeHttpTransport(session);
  const binary = nativeBinaryTransport(session);
  if (session.kind === 'dropbox') {
    return new SyncCoordinator(local,
      new DropboxJournalProvider(http,session.destination),
      new PublicationTransfer(library,new DropboxPublicationObjects(binary,session.destination)));
  }
  return new SyncCoordinator(local,
    new WebDavJournalProvider(http,session.destination),
    new PublicationTransfer(library,new WebDavPublicationObjects(binary,session.destination)));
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
