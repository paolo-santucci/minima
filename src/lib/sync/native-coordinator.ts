/* SPDX-License-Identifier: MPL-2.0 */
import type { ForegroundSessionPorts } from './foreground-session';
import {
  admissionRequestIds,
  syncForeground,
  type ProviderSession,
} from './provider-session';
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
 * destination, so no adapter here receives a credential or derives a scope from
 * settings. The immutable publication transfer is mandatory. Construction
 * performs no provider traffic.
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
