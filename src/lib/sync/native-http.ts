/* SPDX-License-Identifier: MPL-2.0 */
import { invoke } from '@tauri-apps/api/core';
import type { HttpResponse, HttpTransport } from './http';
import type { ProviderSession } from './provider-session';
import type { BinaryTransport } from './publication-providers';
import { MAX_PUBLICATION_BYTES } from './publications';

/**
 * JSON transport for one approved provider session. Native resolves the
 * authoritative kind, destination and credential; this module never holds or
 * forwards a credential, so a request built here carries no authorization
 * header. Availability is decided by the `provider-session` gate, not here.
 */
export function nativeHttpTransport(session: ProviderSession): HttpTransport {
  return {
    request: request => invoke<HttpResponse>('sync_provider_request', {
      kind: session.kind,
      session: session.session,
      destination: session.destination,
      request,
    }),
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
 * must never contain an authorization header.
 */
export function nativeBinaryTransport(session: ProviderSession): BinaryTransport {
  return {
    request: async ({body, ...request}) => {
      const result = await invoke<{status:number;encoded:string}>('sync_provider_binary', {
        kind: session.kind,
        session: session.session,
        destination: session.destination,
        request: {...request, body: body === undefined ? undefined : encodeBinary(body)},
      });
      return {status:result.status, body:decodeBinary(result.encoded)};
    },
  };
}
