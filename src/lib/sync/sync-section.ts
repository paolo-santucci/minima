/* SPDX-License-Identifier: MPL-2.0 */
import type { ShelfEntry } from '../shelf';
import type { SettingsStrings } from '../strings';
import type { JournalSuccessView } from './foreground-status';
import type { SyncSettingsSnapshot } from './provider-session';

/** Every state the Synchronization provider row can be in. */
export type ProviderRowState =
  | 'none'
  | 'secure-storage-unavailable'
  | 'failed'
  | 'inactive'
  | 'needs-authorization'
  | 'needs-approval'
  | 'connected';

/** The two lines of the provider row. */
export interface ProviderRow {
  /** Machine-readable, rendered as data-provider-state for tests; never shown. */
  readonly state: ProviderRowState;
  /** First line: the provider name, or the not-connected text. */
  readonly title: string;
  /** Muted second line; null when the row has one line. */
  readonly detail: string | null;
}

/** What the Last synchronized row says about the shelf. */
export interface ShelfCounts {
  readonly books: number;
  readonly notOnDevice: number;
}

/**
 * Maps a settings snapshot to the provider row text.
 *
 * The checks run in a fixed order and the first match wins; the order is the
 * contract. Native writes `active = true` only together with a verified
 * provider, and a disconnect leaves the row unverified and inactive, so a
 * failed verification must be looked at before inactivity. Only the last case
 * says "Connected": a verified, active row with a stored credential and a
 * consent recorded for its own destination. Total over every snapshot, and it
 * reads no credential field: the app key never reaches the text.
 */
export function providerRow(snapshot: SyncSettingsSnapshot, strings: SettingsStrings): ProviderRow {
  const { provider } = snapshot;
  const name = provider === null ? strings.notConnected : strings.providerName(provider.kind);
  if (snapshot.secureStorage === 'unavailable') {
    return { state: 'secure-storage-unavailable', title: name, detail: strings.stateSecureStorageUnavailable };
  }
  if (provider === null) return { state: 'none', title: strings.notConnected, detail: null };
  if (provider.verification === 'failed') {
    return { state: 'failed', title: name, detail: strings.stateFailed };
  }
  // Native never stores active without verified; an unverified active row is
  // treated as inactive so that "Connected" can only come from a verification.
  if (!provider.active || provider.verification !== 'verified') {
    return { state: 'inactive', title: strings.notConnected, detail: strings.inactiveDetail(name) };
  }
  if (!provider.credentialPresent) {
    return { state: 'needs-authorization', title: name, detail: strings.stateNeedsAuthorization };
  }
  if (snapshot.consent?.destination !== provider.destination) {
    return { state: 'needs-approval', title: name, detail: strings.stateNeedsApproval };
  }
  const detail =
    provider.kind === 'dropbox'
      ? strings.connectedDropbox
      : strings.connectedWebdav(webdavDestinationLabel(provider.destination));
  return { state: 'connected', title: name, detail };
}

/**
 * Shows a WebDAV destination as `host[:port]/path`: no scheme, no trailing
 * slash and never user info. A string that does not parse as a URL with a host
 * is returned unchanged, so a surprising value stays visible instead of
 * becoming a misleading label.
 */
export function webdavDestinationLabel(destination: string): string {
  let url: URL;
  try {
    url = new URL(destination);
  } catch {
    return destination;
  }
  if (url.host === '') return destination;
  return `${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

/** books = every shelf card; notOnDevice = the cards of journal books this device does not hold. */
export function shelfCounts(entries: readonly ShelfEntry[]): ShelfCounts {
  return {
    books: entries.length,
    notOnDevice: entries.filter((entry) => entry.origin === 'journal').length,
  };
}

/**
 * The Last synchronized detail line: when, then how many books.
 *
 * A null or unparseable `completedAt` is "not yet synchronized" and carries no
 * counts. A completion on the same local calendar day as `now` reads as time
 * only; any other day gets a localized short date and time, never the raw
 * timestamp. A completion later than `now` on the same day still reads as today
 * (clock skew must not print a date). `locale` undefined means the device
 * locale; tests pass a fixed one.
 */
export function lastSynchronized(
  success: JournalSuccessView | null,
  counts: ShelfCounts,
  now: Date,
  strings: SettingsStrings,
  locale: string | undefined,
): string {
  const when = success === null ? null : whenSynchronized(success.completedAt, now, strings, locale);
  if (when === null) return strings.notYetSynchronized;
  return `${when} · ${strings.shelfCounts(counts.books, counts.notOnDevice)}`;
}

/**
 * Reads a completion timestamp for a person: time only on the same local day as
 * `now`, else a localized short date and time. Null when the timestamp does not
 * parse. Shared by every line that shows a completion, so none prints ISO.
 */
export function whenSynchronized(
  completedAt: string,
  now: Date,
  strings: SettingsStrings,
  locale: string | undefined,
): string | null {
  const completed = new Date(completedAt);
  if (Number.isNaN(completed.getTime())) return null;
  if (isSameLocalDay(completed, now)) {
    return strings.syncedToday(new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(completed));
  }
  return strings.syncedOn(
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(completed),
  );
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  );
}
