/* SPDX-License-Identifier: MPL-2.0 */
import { invoke } from '@tauri-apps/api/core';
import type { HttpResponse, HttpTransport } from './http';
import type { ProviderSession } from './provider-session';
import type { BinaryTransport } from './publication-providers';
import { MAX_PUBLICATION_BYTES } from './publications';

/** Fixed sentence for a native reply outside the documented transport shape. */
const INVALID_RESPONSE = 'Invalid native response';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A decoded transport status is a complete HTTP code, never a native message. */
function isHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599;
}

function isHeaderMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(header => typeof header === 'string');
}

/** Validates a JSON transport reply and drops any field outside the contract. */
function decodeJsonResponse(value: unknown): HttpResponse | null {
  if (!isRecord(value)) return null;
  const { status, headers, body } = value;
  if (!isHttpStatus(status) || typeof body !== 'string' || !isHeaderMap(headers)) return null;
  return { status, headers: { ...headers }, body };
}

/**
 * JSON transport for one approved provider session. Native resolves the
 * authoritative kind, destination and credential; this module never holds or
 * forwards a credential, so a request built here carries no authorization
 * header. A reply outside the bounded shape rejects instead of forwarding
 * untrusted fields. Availability is decided by the `provider-session` gate.
 */
export function nativeHttpTransport(session: ProviderSession): HttpTransport {
  return {
    request: async request => {
      const reply = decodeJsonResponse(
        await invoke<unknown>('sync_provider_request', {
          kind: session.kind,
          session: session.session,
          destination: session.destination,
          request,
        }),
      );
      if (reply === null) throw new Error(INVALID_RESPONSE);
      return reply;
    },
  };
}

/** Base64 is used only across IPC; provider requests carry raw EPUB bytes. */
export function encodeBinary(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  if (!bytes.length || bytes.length > MAX_PUBLICATION_BYTES) throw new Error('Invalid publication size');
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 24 * 1024) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24 * 1024))));
  }
  return chunks.join('');
}

export function decodeBinary(encoded: string): ArrayBuffer {
  if (encoded.length > Math.ceil(MAX_PUBLICATION_BYTES / 3) * 4 || encoded.length % 4 !== 0) {
    throw new Error('Invalid binary response size');
  }
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const length = encoded.length / 4 * 3 - padding;
  if (length > MAX_PUBLICATION_BYTES) throw new Error('Invalid binary response size');
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (let i = 0; i < encoded.length; i += 32 * 1024) {
    const chunk = atob(encoded.slice(i, i + 32 * 1024));
    for (let j = 0; j < chunk.length; j++) bytes[offset++] = chunk.charCodeAt(j);
  }
  return bytes.buffer;
}

/**
 * Binary transport for one approved provider session. Only the body is
 * encoded across IPC; native injects the credential, so the outbound request
 * must never contain an authorization header. The reply status and encoded
 * body are validated before the existing publication byte bound is applied.
 */
export function nativeBinaryTransport(session: ProviderSession): BinaryTransport {
  return {
    request: async ({body, ...request}) => {
      const reply = await invoke<unknown>('sync_provider_binary', {
        kind: session.kind,
        session: session.session,
        destination: session.destination,
        request: {...request, body: body === undefined ? undefined : encodeBinary(body)},
      });
      if (!isRecord(reply) || !isHttpStatus(reply.status) || typeof reply.encoded !== 'string') {
        throw new Error(INVALID_RESPONSE);
      }
      return {status:reply.status, body:decodeBinary(reply.encoded)};
    },
  };
}
