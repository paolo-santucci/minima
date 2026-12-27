/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The clouds minima can synchronize with, as Settings lists them (bible §6.8). A new cloud is one
 * more kind here, its texts in `SettingsStrings.service` and its fields in `SyncConnect.svelte`;
 * the menu, the sync details and the page of the service in use stay as they are.
 */
import type { SettingsStrings } from '../strings';
import type { ProviderKind } from './provider-session';
import { webdavDestinationLabel, type SetupState } from './sync-section';

export const SYNC_SERVICES: readonly ProviderKind[] = ['dropbox', 'webdav'];

/** The states of a service that is set up: it can be disconnected, and its cloud can be looked into. */
const SET_UP: ReadonlySet<SetupState> = new Set(['connected', 'needs-authorization', 'needs-approval']);

/** The service in use, or null. A row left by a disconnect or a failed verification is not in use. */
export function serviceInUse(state: SetupState, provider: { kind: ProviderKind } | null): ProviderKind | null {
  return provider !== null && SET_UP.has(state) ? provider.kind : null;
}

/** Where a service keeps the library, in words: Dropbox names no folder, a WebDAV address loses its scheme. */
export function servicePlace(provider: { kind: ProviderKind; destination: string }, strings: SettingsStrings): string {
  return provider.kind === 'dropbox' ? strings.dropboxFolder : webdavDestinationLabel(provider.destination);
}

export interface ServiceRow {
  readonly kind: ProviderKind;
  readonly name: string;
  readonly detail: string;
  readonly inUse: boolean;
}

/** One row per cloud. `trouble` replaces the place of the one in use while it needs the reader. */
export function serviceRows(
  inUse: { kind: ProviderKind; destination: string } | null,
  trouble: string | null,
  strings: SettingsStrings,
): ServiceRow[] {
  return SYNC_SERVICES.map((kind) => inUse?.kind === kind
    ? { kind, name: strings.providerName(kind), detail: strings.serviceInUse(trouble ?? servicePlace(inUse, strings)), inUse: true }
    : { kind, name: strings.providerName(kind), detail: strings.service[kind].hint, inUse: false });
}
