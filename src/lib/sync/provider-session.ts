/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';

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

/** Setup input for `connect_sync_provider`; the credential is transient. */
export type ConnectInput =
  | { kind: 'dropbox'; destination: string; appKey: string }
  | { kind: 'webdav'; destination: string; credential: WebdavCredential };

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

/** Credential-free settings snapshot returned by `read_sync_settings`. */
export interface SyncSettingsSnapshot {
  secureStorage: 'available' | 'unavailable';
  provider: ProviderRecord | null;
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
  'authorization-in-progress',
  'authorization-denied',
  'cancelled',
  'timed-out',
  'port-unavailable',
  'contention',
  'storage-error',
] as const;

/** A code of the closed native error taxonomy. */
export type SyncErrorCode = (typeof SYNC_ERROR_CODES)[number];

/** The `{code, message}` contract every new native command rejects with. */
export interface SyncError {
  code: SyncErrorCode;
  message: string;
}

/** Outcome of one settings operation, including the browser-preview gate. */
export type SettingsResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'error'; error: SyncError }
  | { status: 'unavailable'; reason: 'browser-preview' };

/** The single UI-reachable synchronization IPC surface. */
export interface SyncSettingsPort {
  read(): Promise<SettingsResult<SyncSettingsSnapshot>>;
  connect(input: ConnectInput): Promise<SettingsResult<ProviderSession>>;
  reauthorize(input: ReauthorizeInput): Promise<SettingsResult<ProviderSession>>;
  cancel(): Promise<SettingsResult<{ cancelled: boolean }>>;
  disconnect(kind: ProviderKind): Promise<SettingsResult<SyncSettingsSnapshot>>;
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

/**
 * Reports whether the current host can reach native sync commands. Browser
 * preview is the only unavailable reason; the settings panel discloses it and
 * renders no credential field.
 */
export function status(): SyncAvailability {
  return isTauri()
    ? { status: 'available' }
    : { status: 'unavailable', reason: 'browser-preview' };
}

/**
 * Invokes one settings command. Outside Tauri it returns the preview result
 * without touching `invoke`; any rejection is normalised to the shared error
 * contract so unknown codes, unknown fields and provider text never escape.
 */
async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<SettingsResult<T>> {
  if (!isTauri()) return { status: 'unavailable', reason: 'browser-preview' };
  try {
    const value = args === undefined ? await invoke<T>(command) : await invoke<T>(command, args);
    return { status: 'ok', value };
  } catch (error) {
    return { status: 'error', error: normalizeRejection(error) };
  }
}

/**
 * Narrows an unknown rejection to the native `{code, message}` contract. Only
 * a known code and a string message pass; every other shape becomes the
 * generic sanitized failure and no additional field is copied.
 */
function normalizeRejection(error: unknown): SyncError {
  if (!isNativeSyncError(error)) {
    return { code: 'provider-request-failed', message: GENERIC_FAILURE_MESSAGE };
  }
  return { code: error.code, message: error.message };
}

function isNativeSyncError(value: unknown): value is SyncError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return (
    typeof candidate.code === 'string' &&
    KNOWN_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

/**
 * The gate used by the settings panel. Command argument objects mirror the
 * native signatures: `connect_sync_provider`/`reauthorize_sync_provider` take
 * one `input` parameter, `disconnect_sync_provider` takes `kind`, and `read` /
 * `cancel` take none. Request commands are intentionally absent: they belong
 * to the provider transports, which receive only a `ProviderSession`.
 */
export const syncSettings: SyncSettingsPort = {
  read: () => invokeCommand<SyncSettingsSnapshot>('read_sync_settings'),
  connect: input => invokeCommand<ProviderSession>('connect_sync_provider', { input }),
  reauthorize: input => invokeCommand<ProviderSession>('reauthorize_sync_provider', { input }),
  cancel: () => invokeCommand<{ cancelled: boolean }>('cancel_sync_connect'),
  disconnect: kind => invokeCommand<SyncSettingsSnapshot>('disconnect_sync_provider', { kind }),
};
