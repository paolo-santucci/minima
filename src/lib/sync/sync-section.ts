/* SPDX-License-Identifier: MPL-2.0 */
import type { SettingsStrings } from '../strings';
import type { SyncSettingsSnapshot } from './provider-session';

/** Every state the setup of a provider can be in. */
export type SetupState =
  | 'none'
  | 'secure-storage-unavailable'
  | 'failed'
  | 'inactive'
  | 'needs-authorization'
  | 'needs-approval'
  | 'connected';

/**
 * The setup state of a settings snapshot.
 *
 * The checks run in a fixed order and the first match wins; the order is the
 * contract. Native writes `active = true` only together with a verified
 * provider, and a disconnect leaves the row unverified and inactive, so a
 * failed verification must be looked at before inactivity. Only the last case
 * is a connection: a verified, active row with a stored credential and a
 * consent recorded for its own destination. Total over every snapshot.
 */
export function setupState({ provider, consent, secureStorage }: SyncSettingsSnapshot): SetupState {
  if (secureStorage === 'unavailable') return 'secure-storage-unavailable';
  if (provider === null) return 'none';
  if (provider.verification === 'failed') return 'failed';
  // Native never stores active without verified; an unverified active row is
  // treated as inactive so that a connection can only come from a verification.
  if (!provider.active || provider.verification !== 'verified') return 'inactive';
  if (!provider.credentialPresent) return 'needs-authorization';
  return consent?.destination === provider.destination ? 'connected' : 'needs-approval';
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
