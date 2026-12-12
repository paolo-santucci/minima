/* SPDX-License-Identifier: MPL-2.0 */
import { httpFailure } from './http';
import { publicationObjectName, MAX_PUBLICATION_BYTES, type PublicationObjects } from './publications';

export interface BinaryRequest {
  method: 'GET' | 'PUT' | 'POST';
  url: string;
  headers: Record<string,string>;
  body?: ArrayBuffer;
}
export interface BinaryResponse {
  status: number;
  body: ArrayBuffer;
}
/** Native implementation must enforce HTTPS, no redirects and byte bounds while receiving. */
export interface BinaryTransport {
  request(request: BinaryRequest): Promise<BinaryResponse>;
}

function bounded(bytes: ArrayBuffer): ArrayBuffer {
  if (!bytes.byteLength || bytes.byteLength > MAX_PUBLICATION_BYTES) throw new Error('Invalid publication size');
  return bytes;
}
function webdavUrl(folder: string, id: string): string {
  const url = new URL(folder);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('WebDAV requires an HTTPS folder URL without embedded credentials');
  url.pathname = url.pathname.replace(/\/*$/, '/') + publicationObjectName(id);
  return url.href;
}
function dropboxPath(folder: string, id: string): string {
  const path = folder.replace(/\/+$/, '');
  if (path && (!path.startsWith('/') || path.slice(1).split('/').some(part => !part || part === '.' || part === '..') || /[\u0000-\u001f\\]/.test(path)))
    throw new Error('Invalid Dropbox folder');
  return path + '/' + publicationObjectName(id);
}
function apiArg(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'));
}
function pathError(response: BinaryResponse, tag: string): boolean {
  if (response.status !== 409 || response.body.byteLength > 65536) return false;
  try {
    const error = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(response.body)).error;
    return error?.['.tag'] === 'path' && error.path?.['.tag'] === tag;
  } catch { return false; }
}

/** WebDAV publication objects. Native injects the credential; the adapter
 * holds none and adds no authorization header. */
export class WebDavPublicationObjects implements PublicationObjects {
  constructor(private transport: BinaryTransport, private folder: string) {}
  async read(id: string): Promise<ArrayBuffer | null> {
    const result = await this.transport.request({method:'GET',url:webdavUrl(this.folder,id),headers:{
      Accept:'application/epub+zip',
    }});
    if (result.status === 404) return null;
    if (result.status !== 200) throw httpFailure('WebDAV',result.status);
    return bounded(result.body);
  }
  async create(id: string, bytes: ArrayBuffer): Promise<boolean> {
    const result = await this.transport.request({method:'PUT',url:webdavUrl(this.folder,id),headers:{
      'Content-Type':'application/epub+zip','If-None-Match':'*',
    },body:bounded(bytes)});
    if (result.status === 412) return false;
    if (result.status !== 201) throw httpFailure('WebDAV create',result.status);
    return true;
  }
}
const HOST = 'https://content.dropboxapi.com/2/files/';
/** Dropbox publication objects. Native injects the credential; the adapter
 * holds no token and adds no authorization header. */
export class DropboxPublicationObjects implements PublicationObjects {
  constructor(private transport: BinaryTransport, private folder: string) {}
  async read(id: string): Promise<ArrayBuffer | null> {
    const result = await this.transport.request({method:'POST',url:HOST+'download',headers:{
      'Dropbox-API-Arg':apiArg({path:dropboxPath(this.folder,id)}),
    }});
    if (pathError(result,'not_found')) return null;
    if (result.status !== 200) throw httpFailure('Dropbox',result.status);
    return bounded(result.body);
  }
  async create(id: string, bytes: ArrayBuffer): Promise<boolean> {
    const result = await this.transport.request({method:'POST',url:HOST+'upload',headers:{
      'Content-Type':'application/octet-stream',
      'Dropbox-API-Arg':apiArg({path:dropboxPath(this.folder,id),mode:'add',autorename:false,strict_conflict:true}),
    },body:bounded(bytes)});
    if (pathError(result,'conflict')) return false;
    if (result.status !== 200) throw httpFailure('Dropbox',result.status);
    return true;
  }
}
