/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { HttpResponse, HttpTransport } from './http';

export type SyncScope = {kind:'dropbox'|'webdav';folder:string};
/** Credentials are supplied per request by the adapter. No storage or logging here. */
export function nativeHttpTransport(scope: SyncScope): HttpTransport {
  if (!isTauri()) throw new Error('Native sync HTTP is unavailable in browser preview');
  return {
    request: request => invoke<HttpResponse>('sync_http_request',{scope,request}),
  };
}
