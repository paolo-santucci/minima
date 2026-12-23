/* SPDX-License-Identifier: MPL-2.0 */
import type { ConnectInput, DisclosureCategories, DisclosureConsent, ProviderKind, SyncError, SyncErrorCode, WebdavCredential } from './provider-session';

/** Maximum destination length, counted in Unicode code points like native. */
const MAX_DESTINATION = 4096;

/** Maximum WebDAV password or bearer-token length, in Unicode code points. */
const MAX_CREDENTIAL = 8192;

/** Control characters and Unicode whitespace are never valid inside a destination. */
const DESTINATION_FORBIDDEN = /[\p{Cc}\p{White_Space}]/u;

/** Control characters are never valid inside a credential field. */
const CREDENTIAL_CONTROL = /\p{Cc}/u;

/** Sanitized, actionable sentence for every code of the shared union. */
const MESSAGES: Record<SyncErrorCode, string> = {
  'invalid-destination':
    'Enter the folder as an HTTPS address with no query, fragment, user name or password.',
  'invalid-credential': 'Enter a user name and password, or a bearer token, for this folder.',
  'invalid-app-key': 'Enter the Dropbox app key exactly as the app console shows it.',
  'invalid-request': 'The sync request was rejected before it was sent.',
  'caller-authorization-rejected':
    'The request carried credentials from the wrong layer and was refused.',
  'destination-mismatch': 'The saved folder no longer matches this request; reconnect the provider.',
  'stale-session': 'The provider session expired; reconnect to continue syncing.',
  unapproved: 'No folder is approved for sync yet; connect a provider first.',
  unverified: 'Provider setup is not verified yet; finish connecting the provider.',
  'verification-failed': 'Provider verification failed; reconnect the provider to retry.',
  inactive: 'The provider is disconnected; connect it before syncing.',
  'credential-absent': 'No credential is stored; reconnect the provider.',
  'secure-storage-unavailable': 'This system has no secure credential store; sync is disabled.',
  'secure-storage-denied':
    'Access to the secure credential store was denied; allow it and retry.',
  'secure-storage-error': 'The secure credential store reported a failure; retry the operation.',
  'reauthorization-required':
    'The provider rejected the stored credential; reconnect the provider.',
  'webdav-folder-unusable': 'The WebDAV folder is missing or not a collection; check the address.',
  'provider-request-failed': 'The provider request failed; check the connection and retry.',
  offline: 'The provider cannot be reached; check the connection and retry.',
  'journal-contention': 'The journal changed concurrently; retry the synchronization.',
  'authorization-in-progress':
    'Another authorization is already running; finish or cancel it first.',
  'authorization-denied': 'The authorization was denied; nothing was saved.',
  cancelled: 'The operation was cancelled; nothing was changed.',
  'timed-out': 'The provider did not answer in time; retry the operation.',
  'port-unavailable':
    'The local callback port is in use; close the other authorization and retry.',
  contention: 'Another settings change is in progress; retry in a moment.',
  'storage-error': 'The local settings store reported a failure; retry the operation.',
  'runtime-unavailable':
    'Synchronization is unavailable on this system; no provider request was sent.',
};

/**
 * Message of the unknown-code fallback. It names neither the provider, the
 * folder nor the rejected value, so EC-21 can never surface untrusted text.
 */
const GENERIC_MESSAGE = 'The sync operation failed; retry in a moment.';

/**
 * The Dropbox account root is the only destination the panel offers: the app
 * key is the field the provider needs and the synced folder stays a native
 * policy decision.
 */
export const DROPBOX_ROOT = '/';

/**
 * Normalizes the build-time Dropbox app key: surrounding whitespace is ignored
 * and an absent or non-string value yields an empty field.
 */
export function buildDropboxAppKey(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Public Dropbox app key baked into a configured build through
 * `VITE_MINIMA_DROPBOX_APP_KEY`, or empty when the setup form requires manual
 * entry. The value is a non-secret public-client identifier, never a token.
 */
export const BUILT_IN_DROPBOX_APP_KEY = buildDropboxAppKey(
  import.meta.env?.VITE_MINIMA_DROPBOX_APP_KEY,
);

/**
 * The ordered disclosure tuple of consent version 4, kept here so this module
 * stays free of runtime imports (provider-session imports it back, and pulls in
 * Tauri). `satisfies` makes the compiler reject any drift from the contract
 * declared in `provider-session`.
 */
const CONSENT_CATEGORIES = [
  'library-metadata',
  'highlights-and-notes',
  'per-device-progress',
  'referenced-epub-files',
  'book-covers',
] as const satisfies DisclosureCategories;

/** The disclosure version native records and re-validates; see `provider-session`. */
const CONSENT_VERSION = 4 as const satisfies DisclosureConsent['disclosureVersion'];

/** Human label of every category that may be sent; the identifier stays the contract. */
export const CATEGORY_LABELS: Record<DisclosureCategories[number], string> = {
  'library-metadata': 'Library metadata',
  'highlights-and-notes': 'Highlights and notes',
  'per-device-progress': 'Per-device reading progress',
  'referenced-epub-files': 'Referenced EPUB files',
  'book-covers': 'Cover images of your books',
};

/** The raw fields of the provider setup form, as typed by the user. */
export interface SetupForm {
  readonly provider: ProviderKind;
  readonly appKey: string;
  readonly folder: string;
  readonly authMode: 'basic' | 'bearer';
  readonly username: string;
  readonly password: string;
  readonly token: string;
}

/** Outcome of validating one setup input: the accepted value or a typed error. */
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: SyncError };

/**
 * Returns the sanitized user-facing sentence for one error code.
 *
 * A code outside the closed native union (EC-21) falls back to the generic
 * sentence: a redefined union, an unparsed provider reply or a tampered value
 * never reaches the panel as text, and the operation still fails closed.
 */
export function messageFor(code: string): string {
  return isSyncErrorCode(code) ? MESSAGES[code] : GENERIC_MESSAGE;
}

function isSyncErrorCode(code: string): code is SyncErrorCode {
  return Object.hasOwn(MESSAGES, code);
}

/**
 * Validates and canonicalises a WebDAV folder entered in the settings panel.
 *
 * The accepted value is byte-identical to what `sync_http::validate_destination`
 * stores at approval: scheme and host lowercased, the default port removed, one
 * leading slash per path, a single trailing slash trimmed, and duplicate
 * slashes, dot segments and empty segments rejected before URL normalisation
 * could hide them. Running this locally means an invalid folder is refused
 * without invoking native.
 */
export function validateWebdavDestination(raw: string): ValidationResult<string> {
  const canonical = canonicalWebdavFolder(raw);
  return canonical === null
    ? { ok: false, error: invalid('invalid-destination') }
    : { ok: true, value: canonical };
}

/**
 * Validates the transient WebDAV credential before it crosses IPC.
 *
 * Basic requires a non-empty user name and a password within the length
 * ceiling; Bearer requires a non-empty token within it. Control characters and
 * surrounding whitespace are rejected in every field, while internal spaces
 * remain allowed because they are legitimate inside a password or user name.
 * The returned message is the constant sentence for `invalid-credential` and
 * never contains the entered value.
 */
export function validateWebdavCredential(
  credential: WebdavCredential,
): ValidationResult<WebdavCredential> {
  const usable =
    credential.mode === 'basic'
      ? credential.username !== '' &&
        !hasControlOrSurroundingSpace(credential.username) &&
        !hasControlOrSurroundingSpace(credential.password) &&
        codePointLength(credential.password) <= MAX_CREDENTIAL
      : credential.token !== '' &&
        !hasControlOrSurroundingSpace(credential.token) &&
        codePointLength(credential.token) <= MAX_CREDENTIAL;
  return usable
    ? { ok: true, value: credential }
    : { ok: false, error: invalid('invalid-credential') };
}

/**
 * Builds the connect input from the form fields, or the sanitized reason why it
 * cannot be built. Dropbox needs only a non-blank app key and targets the
 * account root; WebDAV validates the folder first, then the credential. The
 * returned error never contains the typed password or token.
 */
export function buildSetup(form: SetupForm): ValidationResult<ConnectInput> {
  if (form.provider === 'dropbox') {
    const key = form.appKey.trim();
    if (key === '') return { ok: false, error: invalid('invalid-app-key') };
    return { ok: true, value: { kind: 'dropbox', destination: DROPBOX_ROOT, appKey: key } };
  }
  const destination = validateWebdavDestination(form.folder);
  if (!destination.ok) return { ok: false, error: destination.error };
  const credential = validateWebdavCredential(
    form.authMode === 'basic'
      ? { mode: 'basic', username: form.username, password: form.password }
      : { mode: 'bearer', token: form.token },
  );
  if (!credential.ok) return { ok: false, error: credential.error };
  return {
    ok: true,
    value: { kind: 'webdav', destination: destination.value, credential: credential.value },
  };
}

/**
 * Adds the exact disclosure to one setup. The approval is recorded only by a
 * connect: a reauthorization never carries or infers one, and a destination
 * change is a fresh consented connect rather than a mutation. Re-applying it
 * yields an equal value.
 */
export function consented(setup: ConnectInput): ConnectInput {
  const consent: DisclosureConsent = {
    destination: setup.destination,
    disclosureVersion: CONSENT_VERSION,
    categories: CONSENT_CATEGORIES,
  };
  if (setup.kind === 'dropbox') {
    return { kind: 'dropbox', destination: setup.destination, appKey: setup.appKey, consent };
  }
  return { kind: 'webdav', destination: setup.destination, credential: setup.credential, consent };
}

function canonicalWebdavFolder(raw: string): string | null {
  if (
    raw === '' ||
    codePointLength(raw) > MAX_DESTINATION ||
    DESTINATION_FORBIDDEN.test(raw) ||
    raw.includes('\\') ||
    // Reject any query or fragment delimiter before parsing: a trailing `?` or
    // `#` yields an empty `search`/`hash` in the URL API while native sees a
    // present (empty) query/fragment and rejects it.
    raw.includes('?') ||
    raw.includes('#')
  ) {
    return null;
  }
  const schemeSeparator = raw.indexOf('://');
  if (schemeSeparator < 0) return null;
  const afterScheme = raw.slice(schemeSeparator + '://'.length);
  // A leading slash here means an empty authority; the URL parser would
  // promote the first path segment to the host, which we must not accept.
  if (afterScheme.startsWith('/')) return null;
  const pathStart = afterScheme.indexOf('/');
  const rawPath = pathStart < 0 ? '' : afterScheme.slice(pathStart);
  // Inspect the raw path before parsing: the URL parser resolves `.`/`..` and
  // collapses duplicate slashes, which would hide traversal and empty segments.
  const trimmedPath = rawPath.replace(/^\/+/, '');
  const path = trimmedPath.endsWith('/') ? trimmedPath.slice(0, -1) : trimmedPath;
  if (path !== '' && path.split('/').some(isHostileSegment)) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname === '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    return null;
  }
  return path === '' ? url.origin : `${url.origin}/${path}`;
}

/**
 * Rejects an empty segment, a dot segment, or a case-insensitive percent-encoded
 * dot segment that a server could normalise into traversal.
 */
function isHostileSegment(segment: string): boolean {
  if (segment === '') return true;
  const decoded = segment.toLowerCase().replaceAll('%2e', '.');
  return decoded === '.' || decoded === '..';
}

function hasControlOrSurroundingSpace(value: string): boolean {
  return CREDENTIAL_CONTROL.test(value) || value !== value.trim();
}

function codePointLength(value: string): number {
  return [...value].length;
}

function invalid(code: 'invalid-destination' | 'invalid-credential' | 'invalid-app-key'): SyncError {
  return { code, message: messageFor(code) };
}
