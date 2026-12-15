/* SPDX-License-Identifier: MPL-2.0 */
import type { JournalProvider, RemoteSnapshot } from './engine';
import { httpFailure, type HttpResponse, type HttpTransport } from './http';
import { MAX_JOURNAL_BYTES } from './journal';

const HOST = 'https://content.dropboxapi.com/2/files/';
function journalPath(folder: string): string {
  const path = folder.replace(/\/+$/, '');
  if (path && (!path.startsWith('/') || path.slice(1).split('/').some(part => !part || part === '.' || part === '..') || /[\u0000-\u001f\\]/.test(path)))
    throw new Error('Invalid Dropbox folder');
  return path + '/minima-journal-v1.json';
}
function apiArg(value: unknown): string {
  // HTTP header values must be ASCII, including non-ASCII folder names.
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'));
}
function revision(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9]{1,128}$/.test(value)) throw new Error('Invalid Dropbox revision');
  return value;
}
function pathError(response: HttpResponse, tag: string): boolean {
  if (response.status !== 409) return false;
  try {
    const error = JSON.parse(response.body).error;
    return error?.['.tag'] === 'path' && error.path?.['.tag'] === tag;
  } catch { return false; }
}
/** Dropbox journal adapter. Native injects the credential, so requests carry
 * no authorization header and the adapter holds no token. */
export class DropboxJournalProvider implements JournalProvider {
  private path: string;
  constructor(private transport: HttpTransport, folder: string) {
    this.path = journalPath(folder);
  }
  async read(): Promise<RemoteSnapshot | null> {
    const response = await this.transport.request({
      method:'POST',url:HOST+'download',headers:{
        'Dropbox-API-Arg':apiArg({path:this.path}),
      },
    });
    if (pathError(response,'not_found')) return null;
    if (response.status !== 200) throw httpFailure('Dropbox',response.status);
    if (new TextEncoder().encode(response.body).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
    let metadata;
    try { metadata = JSON.parse(response.headers['dropbox-api-result']); }
    catch { throw new Error('Missing Dropbox revision metadata'); }
    return {content:response.body,revision:revision(metadata?.rev)};
  }
  async compareAndSwap(expectedRevision: string | null, content: string): Promise<boolean> {
    if (new TextEncoder().encode(content).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
    const mode = expectedRevision === null ? 'add' : {'.tag':'update',update:revision(expectedRevision)};
    const response = await this.transport.request({
      method:'POST',url:HOST+'upload',headers:{
        'Content-Type':'application/octet-stream',
        'Dropbox-API-Arg':apiArg({path:this.path,mode,autorename:false,strict_conflict:true}),
      },body:content,
    });
    if (pathError(response,'conflict')) return false;
    if (response.status !== 200) throw httpFailure('Dropbox',response.status);
    let metadata;
    try { metadata = JSON.parse(response.body); } catch { throw new Error('Invalid Dropbox upload response'); }
    revision(metadata?.rev);
    return true;
  }
}
