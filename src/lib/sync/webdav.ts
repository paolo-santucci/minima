/* SPDX-License-Identifier: MPL-2.0 */
import type { JournalProvider, RemoteSnapshot } from './engine';
import { httpFailure, type HttpTransport } from './http';
import { MAX_JOURNAL_BYTES } from './journal';

const JOURNAL_NAME = 'minima-journal-v2.json';
/** Read-only: the v1 object is fetched to upgrade it and is never written. */
const LEGACY_JOURNAL_NAME = 'minima-journal-v1.json';
function journalUrl(folder: string, name: string): string {
  const url = new URL(folder);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('WebDAV requires an HTTPS folder URL without embedded credentials');
  url.pathname = url.pathname.replace(/\/*$/, '/') + name;
  return url.href;
}
function strongETag(value: string | undefined): string {
  if (!value || !/^"[^"\r\n]*"$/.test(value)) throw new Error('WebDAV requires a strong ETag');
  return value;
}
/** WebDAV journal adapter. Native injects the credential, so requests carry no
 * authorization header and the adapter holds no credential. */
export class WebDavJournalProvider implements JournalProvider {
  private url: string;
  private legacyUrl: string;
  constructor(private transport: HttpTransport, folder: string) {
    this.url = journalUrl(folder, JOURNAL_NAME);
    this.legacyUrl = journalUrl(folder, LEGACY_JOURNAL_NAME);
  }
  read(): Promise<RemoteSnapshot | null> { return this.get(this.url); }
  /** GET-only access to the v1 journal for the upgrade read. */
  readLegacy(): Promise<RemoteSnapshot | null> { return this.get(this.legacyUrl); }
  private async get(url: string): Promise<RemoteSnapshot | null> {
    const response = await this.transport.request({method:'GET',url,headers:{
      Accept:'application/json',
    }});
    if (response.status === 404) return null;
    if (response.status !== 200) throw httpFailure('WebDAV',response.status);
    if (new TextEncoder().encode(response.body).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
    return {content:response.body,revision:strongETag(response.headers.etag)};
  }
  async compareAndSwap(expectedRevision: string | null, content: string): Promise<boolean> {
    if (new TextEncoder().encode(content).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
    const condition: Record<string,string> = expectedRevision === null ? {'If-None-Match':'*'} : {'If-Match':strongETag(expectedRevision)};
    const response = await this.transport.request({method:'PUT',url:this.url,headers:{
      'Content-Type':'application/json;charset=utf-8',...condition,
    },body:content});
    if (response.status === 412) return false;
    if (![200,201,204].includes(response.status)) throw httpFailure('WebDAV',response.status);
    // A server must be independently probed for actual conditional-write support before use.
    return true;
  }
}
