/* SPDX-License-Identifier: MPL-2.0 */
import { nativeLibrary } from '../native-library';
import { nativeSelectedBookMaterializer } from '../storage';
import { SyncCoordinator } from './coordinator';
import { DropboxJournalProvider } from './dropbox';
import { WebDavJournalProvider } from './webdav';
import { DropboxPublicationObjects, WebDavPublicationObjects } from './publication-providers';
import { PublicationTransfer } from './publications';
import { nativeBinaryTransport, nativeHttpTransport, type SyncScope } from './native-http';
import { nativeJournalRepository } from './native-repository';

export type SyncSession =
  | {kind:'dropbox'; folder:string; token:string}
  | {kind:'webdav'; folder:string; authorization:string};

/** Composition only. Do not call from UI until consent, provider validation,
 * secure credential retrieval and remote materialization are implemented.
 * The caller must reuse one coordinator per active session. */
export function nativeSyncCoordinator(session: SyncSession): SyncCoordinator {
  const local = nativeJournalRepository();
  const library = nativeLibrary();
  if (!local || !library) throw new Error('Native sync unavailable');
  const scope: SyncScope = {kind:session.kind,folder:session.folder};
  const http = nativeHttpTransport(scope);
  const binary = nativeBinaryTransport(scope);
  if (session.kind === 'dropbox') {
    return new SyncCoordinator(local,
      new DropboxJournalProvider(http,session.folder,session.token),
      new PublicationTransfer(library,new DropboxPublicationObjects(binary,session.folder,session.token)));
  }
  return new SyncCoordinator(local,
    new WebDavJournalProvider(http,session.folder,session.authorization),
    new PublicationTransfer(library,new WebDavPublicationObjects(binary,session.folder,session.authorization)));
}

/** Prepare an explicit selected-download action using the same scoped provider
 * as synchronization. No production UI may invoke it until authorization and
 * provider validation are in place. Construction does not initiate traffic. */
export function nativeSelectedDownload(session: SyncSession) {
  const scope: SyncScope = {kind:session.kind,folder:session.folder};
  const binary = nativeBinaryTransport(scope);
  const remote = session.kind === 'dropbox'
    ? new DropboxPublicationObjects(binary,session.folder,session.token)
    : new WebDavPublicationObjects(binary,session.folder,session.authorization);
  const materializer = nativeSelectedBookMaterializer(id => remote.read(id));
  if (!materializer) throw new Error('Native sync unavailable');
  return materializer;
}
