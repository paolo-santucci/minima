/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { HttpResponse, HttpTransport } from './http';
import type { BinaryTransport } from './publication-providers';
import { MAX_PUBLICATION_BYTES } from './publications';

export type SyncScope = {kind:'dropbox'|'webdav';folder:string};
/** Credentials are supplied per request by the adapter. No storage or logging here. */
export function nativeHttpTransport(scope: SyncScope): HttpTransport {
  if (!isTauri()) throw new Error('Native sync HTTP is unavailable in browser preview');
  return {
    request: request => invoke<HttpResponse>('sync_http_request',{scope,request}),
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

export function nativeBinaryTransport(scope: SyncScope): BinaryTransport {
  if (!isTauri()) throw new Error('Native binary sync HTTP is unavailable in browser preview');
  return {
    request: async ({body, ...request}) => {
      const result = await invoke<{status:number;encoded:string}>('sync_binary_request', {
        scope, request: {...request, body: body === undefined ? undefined : encodeBinary(body)},
      });
      return {status:result.status, body:decodeBinary(result.encoded)};
    },
  };
}
