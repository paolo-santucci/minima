/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { messageFor } from './settings';

/** Provider kinds a single active synchronization session can target. */
export type ProviderKind = 'dropbox' | 'webdav';

/** Native verification state of the approved provider configuration. */
export type Verification = 'unverified' | 'verified' | 'failed';

/**
 * WebDAV credential sent on its single transit to the native setup command.
 * It is never stored in this module, echoed in a result or carried by a
 * request command: native owns persistence in the platform credential store.
 */
export type WebdavCredential =
  | { mode: 'basic'; username: string; password: string }
  | { mode: 'bearer'; token: string };

/**
 * The exact categories a synchronization may send, in their only accepted
 * order. The order is part of the disclosure contract: a reordered or resized
 * tuple is a different disclosure, so native rejects it instead of normalising.
 */
export const DISCLOSURE_CATEGORIES = [
  'library-metadata',
  'highlights-and-notes',
  'per-device-progress',
  'referenced-epub-files',
  'remote-library-discovery',
] as const;

/**
 * The disclosure contract version native records and re-validates; rows of an earlier version read
 * as no consent. Version 3 keeps the version 2 tuple and adds that a device holding a book uploads
 * its own copy when the book's source file disappears from the folder.
 */
export const DISCLOSURE_VERSION = 3 as const;

/** The ordered disclosure tuple native records and re-validates on read. */
export type DisclosureCategories = typeof DISCLOSURE_CATEGORIES;

/**
 * Destination-bound disclosure consent. It is recorded only by a fresh
 * consented connect; a reauthorization never invents or inherits one.
 */
export interface DisclosureConsent {
  readonly destination: string;
  readonly disclosureVersion: typeof DISCLOSURE_VERSION;
  readonly categories: DisclosureCategories;
}

/** Setup input for `connect_sync_provider`; the credential is transient. */
export type ConnectInput =
  | { kind: 'dropbox'; destination: string; appKey: string; consent?: DisclosureConsent }
  | {
      kind: 'webdav';
      destination: string;
      credential: WebdavCredential;
      consent?: DisclosureConsent;
    };

/** Setup input for `reauthorize_sync_provider`; the credential is transient. */
export type ReauthorizeInput =
  | { kind: 'dropbox' }
  | { kind: 'webdav'; credential: WebdavCredential };

/** Credential-free native provider configuration snapshot. */
export interface ProviderRecord {
  kind: ProviderKind;
  destination: string;
  verification: Verification;
  active: boolean;
  appKey: string | null;
  webdavAuthMode: 'basic' | 'bearer' | null;
  credentialPresent: boolean;
}

/**
 * Public configuration identity a journal completion belongs to. Configuration
 * IDs are opaque native values that are compared, never rendered.
 */
export interface JournalScope {
  readonly configurationId: string;
  readonly kind: ProviderKind;
  readonly destination: string;
}

/** Native journal completion, scoped to the configuration it converged. */
export interface JournalSuccess {
  readonly scope: JournalScope;
  readonly completedAt: string;
}

/**
 * Credential-free settings snapshot returned by `read_sync_settings`.
 *
 * `consent`, `lastSuccess` and `admissionWatermark` are additive: an absent
 * consent means no foreground publication approval for the current
 * configuration, an absent completion means no journal converge for it, and an
 * absent watermark means no admission has been reserved in this process.
 */
export interface SyncSettingsSnapshot {
  secureStorage: 'available' | 'unavailable';
  provider: ProviderRecord | null;
  readonly consent?: DisclosureConsent | null;
  readonly lastSuccess?: JournalSuccess | null;
  readonly admissionWatermark?: string;
}

/**
 * Non-secret handle for provider-scoped request commands. It carries the
 * native session generation and the canonical destination hint only; native
 * resolves kind, destination and credential authoritatively.
 */
export interface ProviderSession {
  kind: ProviderKind;
  session: number;
  destination: string;
}

/** Native ticket returned by one foreground acquisition. */
export interface AcquiredRun {
  /** The admitted correlation echoed back; it is not provider authority. */
  readonly requestId: string;
  /** Opaque native ticket, 1..128 ASCII characters. */
  readonly runId: string;
  readonly provider: ProviderSession;
  readonly scope: JournalScope;
  /** Completion of this exact configuration, or null when none is recorded. */
  readonly lastSuccess: JournalSuccess | null;
}

/** Native ticket selector; exactly one key is ever sent. */
export type RunTarget = { readonly runId: string } | { readonly requestId: string };

/** Terminal a finalization request may report; only `reconciled` persists success. */
export type FinishTerminal = 'reconciled' | 'deferred' | 'cancelled' | 'failed';

/** Finalization input: one ticket selector plus the terminal the run reached. */
export type FinishInput = RunTarget & { readonly terminal: FinishTerminal };

/** Native finalization answer; every non-reconciled terminal carries no completion. */
export type FinishResult =
  | { readonly terminal: 'reconciled'; readonly lastSuccess: JournalSuccess }
  | { readonly terminal: 'deferred' | 'cancelled' | 'failed' | 'stale' };

/** Acknowledgement of a cancellation intent; it grants no terminal result. */
export interface CancelRunOutcome {
  readonly cancelRequested: boolean;
}

/** Terminal a setup authorization cancellation reports. */
export interface CancelConnectOutcome {
  readonly cancelled: boolean;
}

/**
 * The closed native error taxonomy of spec §5.1. The const array is the single
 * source of both the runtime membership check and the TypeScript union, so an
 * unknown code can never be surfaced as a known one.
 */
export const SYNC_ERROR_CODES = [
  'invalid-destination',
  'invalid-credential',
  'invalid-app-key',
  'invalid-request',
  'caller-authorization-rejected',
  'destination-mismatch',
  'stale-session',
  'unapproved',
  'unverified',
  'verification-failed',
  'inactive',
  'credential-absent',
  'secure-storage-unavailable',
  'secure-storage-denied',
  'secure-storage-error',
  'reauthorization-required',
  'webdav-folder-unusable',
  'provider-request-failed',
  'offline',
  'journal-contention',
  'authorization-in-progress',
  'authorization-denied',
  'cancelled',
  'timed-out',
  'port-unavailable',
  'contention',
  'storage-error',
  'runtime-unavailable',
  'library-too-large',
  'range-unsupported',
  'revision-changed',
  'remote-file-gone',
  'invalid-remote-path',
] as const;

/** A code of the closed native error taxonomy. */
export type SyncErrorCode = (typeof SYNC_ERROR_CODES)[number];

/** The `{code, message}` contract every native command rejects with. */
export interface SyncError {
  code: SyncErrorCode;
  message: string;
}

/** Outcome of one settings operation, including the browser-preview gate. */
export type SettingsResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'error'; error: SyncError }
  | { status: 'unavailable'; reason: 'browser-preview' };

/** The settings IPC surface reachable from the panel. */
export interface SyncSettingsPort {
  read(): Promise<SettingsResult<SyncSettingsSnapshot>>;
  connect(input: ConnectInput): Promise<SettingsResult<ProviderSession>>;
  reauthorize(input: ReauthorizeInput): Promise<SettingsResult<ProviderSession>>;
  cancel(): Promise<SettingsResult<CancelConnectOutcome>>;
  disconnect(kind: ProviderKind): Promise<SettingsResult<SyncSettingsSnapshot>>;
}

/**
 * Native commands of the application-owned foreground session. Construction is
 * inert: no command is invoked until its owner performs an explicit action, and
 * an unknown or malformed reply rejects instead of producing a provider handle,
 * generation, scope or completion.
 */
export interface SyncForegroundPort {
  acquire(requestId: string): Promise<AcquiredRun>;
  cancel(target: RunTarget): Promise<CancelRunOutcome>;
  finish(input: FinishInput): Promise<FinishResult>;
}

/** Availability of the dynamic settings surface in the current host. */
export type SyncAvailability =
  | { status: 'available' }
  | { status: 'unavailable'; reason: 'browser-preview' };

/**
 * Message of the generic failure. It intentionally says nothing about the
 * provider, the path, the credential or the rejected value.
 */
const GENERIC_FAILURE_MESSAGE = 'The synchronization request failed.';

/** Runtime membership of the closed union, derived from the same array. */
const KNOWN_CODES: ReadonlySet<string> = new Set(SYNC_ERROR_CODES);

/** Canonical positive decimal admission correlation: no sign, no leading zero. */
const REQUEST_ID = /^[1-9][0-9]{0,19}$/;

/** The native watermark is "0" or a canonical positive decimal. */
const WATERMARK = /^(0|[1-9][0-9]{0,19})$/;

/** Opaque native identifiers are printable ASCII, 1..128 characters. */
const OPAQUE_ID = /^[\x21-\x7e]{1,128}$/;

/** Native UTC RFC3339 with an optional fraction and an explicit zone. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Control characters never belong in a decoded identifier, destination or message. */
const CONTROL = /\p{Cc}/u;

/** Maximum canonical destination length, counted in Unicode code points. */
const MAX_DESTINATION = 4096;

/** Maximum native error message length, matching the Rust taxonomy bound. */
const MAX_ERROR_MESSAGE = 256;

/** Maximum native completion timestamp length. */
const MAX_TIMESTAMP = 64;

/** The largest value the native `u64` admission correlation accepts. */
const MAX_REQUEST_ID = 18446744073709551615n;

/** Reports whether the current host can reach native sync commands. */
export function status(): SyncAvailability {
  return isTauri()
    ? { status: 'available' }
    : { status: 'unavailable', reason: 'browser-preview' };
}

/**
 * Invokes one settings command. Outside Tauri it returns the preview result
 * without touching `invoke`; a rejection or an undecodable success shape is
 * normalised to the fixed error contract, so unknown codes, unknown fields and
 * returned provider text never escape.
 */
async function invokeSettings<T>(
  command: string,
  decode: Decoder<T>,
  args?: Record<string, unknown>,
): Promise<SettingsResult<T>> {
  if (!isTauri()) return { status: 'unavailable', reason: 'browser-preview' };
  let value: unknown;
  try {
    value = args === undefined ? await invoke<unknown>(command) : await invoke<unknown>(command, args);
  } catch (error) {
    return { status: 'error', error: normalizeRejection(error) };
  }
  const decoded = decode(value);
  return decoded === null
    ? { status: 'error', error: invalidShape() }
    : { status: 'ok', value: decoded };
}

/** Runtime decoder for one successful native shape; `null` means reject. */
type Decoder<T> = (value: unknown) => T | null;

/**
 * Invokes one foreground command. A preview host rejects with the fixed runtime
 * reason before any `invoke`; native rejections and undecodable replies become
 * typed, sanitized errors, never a fabricated ticket or terminal result.
 */
async function invokeForeground<T>(
  command: string,
  args: Record<string, unknown>,
  decode: Decoder<T>,
): Promise<T> {
  if (!isTauri()) throw syncFailure('runtime-unavailable');
  let value: unknown;
  try {
    value = await invoke<unknown>(command, args);
  } catch (error) {
    throw syncRejection(error, 'provider-request-failed');
  }
  const decoded = decode(value);
  if (decoded === null) throw syncFailure('provider-request-failed');
  return decoded;
}

/**
 * Narrows an unknown rejection to the native `{code, message}` contract. Only
 * a known code with a bounded string message passes; the message is used solely
 * to validate the shape and is never surfaced. Every other shape becomes the
 * generic sanitized failure and no additional field is copied.
 */
function normalizeRejection(error: unknown): SyncError {
  if (!isNativeSyncError(error)) return invalidShape();
  return { code: error.code, message: messageFor(error.code) };
}

function invalidShape(): SyncError {
  return { code: 'provider-request-failed', message: GENERIC_FAILURE_MESSAGE };
}

/**
 * A fixed typed failure that is also a real `Error`, so an owner can read the
 * closed `code` while the stack stays available. The message is the sanitized
 * sentence for that code, never returned native text.
 */
export function syncFailure(code: SyncErrorCode): Error & SyncError {
  return Object.assign(new Error(messageFor(code)), { code });
}

/**
 * Normalises any rejection at an IPC boundary that is not a settings result. A
 * value from the closed union keeps only its code and receives that code's
 * fixed sanitized sentence; every other shape becomes the fixed `fallback`
 * failure. Native text, provider bodies and the original cause are deliberately
 * dropped, so no raw message can reach a caller even through an error object.
 */
export function syncRejection(error: unknown, fallback: SyncErrorCode): Error & SyncError {
  return syncFailure(isNativeSyncError(error) ? error.code : fallback);
}

/**
 * Builds the monotonic admission-correlation generator for one owner.
 *
 * `admissionWatermark` is the canonical decimal string a settings read reports;
 * `BigInt` keeps the sequence exact above `Number.MAX_SAFE_INTEGER`, so an ID is
 * never rounded or fabricated. A non-canonical watermark, or exhaustion of the
 * `u64` range, fails closed with the fixed `invalid-request` code instead of
 * reusing an older correlation.
 */
export function admissionRequestIds(admissionWatermark: string): () => string {
  if (!isWatermark(admissionWatermark)) throw syncFailure('invalid-request');
  let current = BigInt(admissionWatermark);
  return () => {
    current += 1n;
    if (current > MAX_REQUEST_ID) throw syncFailure('invalid-request');
    return current.toString();
  };
}

function isNativeSyncError(value: unknown): value is SyncError {
  if (!isRecord(value)) return false;
  const { code, message } = value;
  return (
    typeof code === 'string' &&
    KNOWN_CODES.has(code) &&
    typeof message === 'string' &&
    message !== '' &&
    message.length <= MAX_ERROR_MESSAGE &&
    !CONTROL.test(message)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProviderKind(value: unknown): value is ProviderKind {
  return value === 'dropbox' || value === 'webdav';
}

function isVerification(value: unknown): value is Verification {
  return value === 'unverified' || value === 'verified' || value === 'failed';
}

function isSessionNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && OPAQUE_ID.test(value);
}

function isDestination(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    [...value].length <= MAX_DESTINATION &&
    !CONTROL.test(value)
  );
}

function isShortText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_DESTINATION && !CONTROL.test(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_TIMESTAMP && TIMESTAMP.test(value);
}

function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID.test(value) && BigInt(value) <= MAX_REQUEST_ID;
}

function isWatermark(value: unknown): value is string {
  return typeof value === 'string' && WATERMARK.test(value) && BigInt(value) <= MAX_REQUEST_ID;
}

function isWebdavAuthMode(value: unknown): value is 'basic' | 'bearer' | null {
  return value === null || value === 'basic' || value === 'bearer';
}

function isDisclosureCategories(value: unknown): value is DisclosureCategories {
  return (
    Array.isArray(value) &&
    value.length === DISCLOSURE_CATEGORIES.length &&
    DISCLOSURE_CATEGORIES.every((category, index) => value[index] === category)
  );
}

function decodeProviderSession(value: unknown): ProviderSession | null {
  if (!isRecord(value)) return null;
  const { kind, session, destination } = value;
  if (!isProviderKind(kind) || !isSessionNumber(session) || !isDestination(destination)) {
    return null;
  }
  return { kind, session, destination };
}

function decodeProviderRecord(value: unknown): ProviderRecord | null {
  if (!isRecord(value)) return null;
  const { kind, destination, verification, active, appKey, webdavAuthMode, credentialPresent } =
    value;
  if (!isProviderKind(kind) || !isDestination(destination) || !isVerification(verification)) {
    return null;
  }
  if (typeof active !== 'boolean' || typeof credentialPresent !== 'boolean') return null;
  if (!Object.hasOwn(value, 'appKey') || (appKey !== null && !isShortText(appKey))) return null;
  if (!Object.hasOwn(value, 'webdavAuthMode') || !isWebdavAuthMode(webdavAuthMode)) return null;
  return { kind, destination, verification, active, appKey, webdavAuthMode, credentialPresent };
}

function decodeJournalScope(value: unknown): JournalScope | null {
  if (!isRecord(value)) return null;
  const { configurationId, kind, destination } = value;
  if (!isOpaqueId(configurationId) || !isProviderKind(kind) || !isDestination(destination)) {
    return null;
  }
  return { configurationId, kind, destination };
}

function decodeJournalSuccess(value: unknown): JournalSuccess | null {
  if (!isRecord(value)) return null;
  const scope = decodeJournalScope(value.scope);
  if (scope === null || !isTimestamp(value.completedAt)) return null;
  return { scope, completedAt: value.completedAt };
}

function decodeDisclosure(value: unknown): DisclosureConsent | null {
  if (!isRecord(value)) return null;
  const { destination, disclosureVersion, categories } = value;
  if (
    !isDestination(destination) ||
    disclosureVersion !== DISCLOSURE_VERSION ||
    !isDisclosureCategories(categories)
  ) {
    return null;
  }
  return { destination, disclosureVersion, categories };
}

/** Decodes an optional native `T | null` member; an absent key stays absent. */
function optionalMember<T>(
  value: unknown,
  hasKey: boolean,
  decode: Decoder<T>,
): { present: boolean; value: T | null } | null {
  if (!hasKey) return { present: false, value: null };
  if (value === null) return { present: true, value: null };
  const decoded = decode(value);
  return decoded === null ? null : { present: true, value: decoded };
}

function decodeSettingsSnapshot(value: unknown): SyncSettingsSnapshot | null {
  if (!isRecord(value)) return null;
  const { secureStorage, provider } = value;
  if (secureStorage !== 'available' && secureStorage !== 'unavailable') return null;
  if (!Object.hasOwn(value, 'provider')) return null;
  const record = provider === null ? null : decodeProviderRecord(provider);
  if (record === null && provider !== null) return null;
  const consent = optionalMember(value.consent, Object.hasOwn(value, 'consent'), decodeDisclosure);
  if (consent === null) return null;
  const lastSuccess = optionalMember(
    value.lastSuccess,
    Object.hasOwn(value, 'lastSuccess'),
    decodeJournalSuccess,
  );
  if (lastSuccess === null) return null;
  let admissionWatermark: string | undefined;
  if (Object.hasOwn(value, 'admissionWatermark')) {
    if (!isWatermark(value.admissionWatermark)) return null;
    admissionWatermark = value.admissionWatermark;
  }
  return {
    secureStorage,
    provider: record,
    ...(consent.present ? { consent: consent.value } : {}),
    ...(lastSuccess.present ? { lastSuccess: lastSuccess.value } : {}),
    ...(admissionWatermark === undefined ? {} : { admissionWatermark }),
  };
}

function decodeAcquiredRun(value: unknown): AcquiredRun | null {
  if (!isRecord(value)) return null;
  const { requestId, runId, provider, scope, lastSuccess } = value;
  if (!isRequestId(requestId) || !isOpaqueId(runId)) return null;
  const session = decodeProviderSession(provider);
  const configuration = decodeJournalScope(scope);
  if (session === null || configuration === null) return null;
  const completion = decodeJournalSuccess(lastSuccess);
  if (completion === null && lastSuccess !== null) return null;
  return {
    requestId,
    runId,
    provider: session,
    scope: configuration,
    lastSuccess: completion,
  };
}

function decodeFinishResult(value: unknown): FinishResult | null {
  if (!isRecord(value)) return null;
  switch (value.terminal) {
    case 'reconciled': {
      const lastSuccess = decodeJournalSuccess(value.lastSuccess);
      return lastSuccess === null ? null : { terminal: 'reconciled', lastSuccess };
    }
    case 'deferred':
    case 'cancelled':
    case 'failed':
    case 'stale':
      return { terminal: value.terminal };
    default:
      return null;
  }
}

function decodeCancelRun(value: unknown): CancelRunOutcome | null {
  if (!isRecord(value) || typeof value.cancelRequested !== 'boolean') return null;
  return { cancelRequested: value.cancelRequested };
}

function decodeCancelConnect(value: unknown): CancelConnectOutcome | null {
  if (!isRecord(value) || typeof value.cancelled !== 'boolean') return null;
  return { cancelled: value.cancelled };
}

/**
 * The settings gate used by the panel. Command argument objects mirror the
 * native signatures: `connect_sync_provider` and `reauthorize_sync_provider`
 * take one `input` (the connect input carries its optional disclosure),
 * `disconnect_sync_provider` takes `kind`, and `read` / `cancel` take none.
 * Request commands are intentionally absent: they belong to the provider
 * transports, which receive only a `ProviderSession`.
 */
export const syncSettings: SyncSettingsPort = {
  read: () => invokeSettings('read_sync_settings', decodeSettingsSnapshot),
  connect: input => invokeSettings('connect_sync_provider', decodeProviderSession, { input }),
  reauthorize: input =>
    invokeSettings('reauthorize_sync_provider', decodeProviderSession, { input }),
  cancel: () => invokeSettings('cancel_sync_connect', decodeCancelConnect),
  disconnect: kind =>
    invokeSettings('disconnect_sync_provider', decodeSettingsSnapshot, { kind }),
};

/**
 * The foreground command port used by the application-owned session. Command
 * arguments mirror the native signatures exactly: `{input:{requestId}}`,
 * `{input:target}` and `{input:{...target,terminal}}`. Nothing runs until the
 * owner calls one of these methods. An acquisition reply that echoes a
 * different correlation is rejected, so a ticket can never be attributed to an
 * admission the owner did not request.
 */
export const syncForeground: SyncForegroundPort = {
  acquire: async requestId => {
    const run = await invokeForeground(
      'acquire_sync_session',
      { input: { requestId } },
      decodeAcquiredRun,
    );
    if (run.requestId !== requestId) throw syncFailure('provider-request-failed');
    return run;
  },
  cancel: target => invokeForeground('cancel_sync_run', { input: target }, decodeCancelRun),
  finish: input => invokeForeground('finish_sync_run', { input }, decodeFinishResult),
};
