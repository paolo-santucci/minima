/* SPDX-License-Identifier: MPL-2.0 */
import type { JournalProvider, RemoteSnapshot } from './engine';
import { httpFailure, type HttpTransport } from './http';
import { MAX_JOURNAL_BYTES } from './journal';

function journalUrl(folder: string): string {
  const url = new URL(folder);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('WebDAV requires an HTTPS folder URL without embedded credentials');
  url.pathname = url.pathname.replace(/\/*$/, '/') + 'minima-journal-v1.json';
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
  constructor(private transport: HttpTransport, folder: string) {
    this.url = journalUrl(folder);
  }
  async read(): Promise<RemoteSnapshot | null> {
    const response = await this.transport.request({method:'GET',url:this.url,headers:{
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
