/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { WebDavJournalProvider } from './webdav';
import { DropboxJournalProvider } from './dropbox';
import { DropboxPublicationObjects, WebDavPublicationObjects, type BinaryRequest, type BinaryResponse } from './publication-providers';
import type { HttpRequest, HttpResponse, HttpTransport } from './http';
import { publicationObjectName } from './publications';

const response = (status: number,body='',headers: Record<string,string> = {}): HttpResponse => ({status,body,headers});
const transport = () => ({request:vi.fn< (request: HttpRequest) => Promise<HttpResponse> >()});
const pathError = (tag: string) => response(409,JSON.stringify({error:{'.tag':'path',path:{'.tag':tag}}}));

/**
 * Adapters must never construct a credential header: native owns it. The
 * check is casing-insensitive so `Authorization` cannot slip through as
 * `authorization` or `AUTHORIZATION`.
 */
function rejectsAuthorization(headers: Record<string,string>): boolean {
  return Object.keys(headers).every(name => name.toLowerCase() !== 'authorization');
}

/**
 * Compile-time guard: each adapter constructor takes exactly the transport and
 * the folder, so a reintroduced credential parameter breaks `npm run check`.
 */
function _journalConstructorsTakeNoCredential(http: HttpTransport): void {
  // @ts-expect-error -- WebDAV journal constructor accepts no credential parameter
  void new WebDavJournalProvider(http,'https://dav.example.test/books','Basic test');
  // @ts-expect-error -- Dropbox journal constructor accepts no token parameter
  void new DropboxJournalProvider(http,'/Apps/minima','test-token');
}
void _journalConstructorsTakeNoCredential;

describe('WebDAV journal adapter', () => {
  it('uses the exact ETag and conditional creation/update', async () => {
    const http = transport();
    http.request.mockResolvedValueOnce(response(200,'journal',{etag:'"r1"'})).mockResolvedValueOnce(response(201)).mockResolvedValueOnce(response(204)).mockResolvedValueOnce(response(412));
    const provider = new WebDavJournalProvider(http,'https://dav.example.test/books');
    expect(await provider.read()).toEqual({content:'journal',revision:'"r1"'});
    expect(await provider.compareAndSwap(null,'new')).toBe(true);
    expect(await provider.compareAndSwap('"r1"','updated')).toBe(true);
    expect(await provider.compareAndSwap('"r1"','stale')).toBe(false);
    expect(http.request.mock.calls[0][0].url).toBe('https://dav.example.test/books/minima-journal-v2.json');
    expect(http.request.mock.calls[1][0].headers['If-None-Match']).toBe('*');
    expect(http.request.mock.calls[2][0].headers['If-Match']).toBe('"r1"');
    for (const [request] of http.request.mock.calls) expect(rejectsAuthorization(request.headers)).toBe(true);
  });
  it('refuses weak ETags, insecure URLs, redirects and unexpected failures', async () => {
    const http = transport();
    expect(() => new WebDavJournalProvider(http,'http://dav.example.test')).toThrow('HTTPS');
    expect(() => new WebDavJournalProvider(http,'https://user:pass@dav.example.test')).toThrow('HTTPS');
    const provider = new WebDavJournalProvider(http,'https://dav.example.test');
    http.request.mockResolvedValueOnce(response(200,'journal',{etag:'W/"weak"'})).mockResolvedValueOnce(response(404)).mockResolvedValueOnce(response(302)).mockResolvedValueOnce(response(401));
    await expect(provider.read()).rejects.toThrow('strong ETag');
    expect(await provider.read()).toBeNull();
    await expect(provider.read()).rejects.toThrow('302');
    await expect(provider.compareAndSwap(null,'new')).rejects.toThrow('401');
  });
});
describe('journal v1 is read-only', () => {
  it('WebDAV reads the v1 object with GET only', async () => {
    const http = transport();
    http.request.mockResolvedValueOnce(response(200,'old',{etag:'"o1"'})).mockResolvedValueOnce(response(404));
    const provider = new WebDavJournalProvider(http,'https://dav.example.test/books');
    expect(await provider.readLegacy()).toEqual({content:'old',revision:'"o1"'});
    expect(await provider.readLegacy()).toBeNull();
    for (const [request] of http.request.mock.calls) {
      expect(request).toMatchObject({method:'GET',url:'https://dav.example.test/books/minima-journal-v1.json'});
    }
  });
  it('Dropbox downloads the v1 object only', async () => {
    const http = transport();
    http.request.mockResolvedValueOnce(response(200,'old',{'dropbox-api-result':'{"rev":"old1"}'})).mockResolvedValueOnce(pathError('not_found'));
    const provider = new DropboxJournalProvider(http,'/Letturé');
    expect(await provider.readLegacy()).toEqual({content:'old',revision:'old1'});
    expect(await provider.readLegacy()).toBeNull();
    for (const [request] of http.request.mock.calls) {
      expect(request.url).toMatch(/\/download$/);
      expect(JSON.parse(request.headers['Dropbox-API-Arg']).path).toBe('/Letturé/minima-journal-v1.json');
    }
  });
});
describe('Dropbox journal adapter', () => {
  it('reads revisions and uses add/update without autorename', async () => {
    const http = transport();
    http.request.mockResolvedValueOnce(response(200,'journal',{'dropbox-api-result':'{"rev":"abc1"}'})).mockResolvedValueOnce(response(200,'{"rev":"abc2"}')).mockResolvedValueOnce(response(200,'{"rev":"abc3"}')).mockResolvedValueOnce(pathError('conflict'));
    const provider = new DropboxJournalProvider(http,'/Letturé');
    expect(await provider.read()).toEqual({content:'journal',revision:'abc1'});
    expect(await provider.compareAndSwap(null,'new')).toBe(true);
    expect(await provider.compareAndSwap('abc2','updated')).toBe(true);
    expect(await provider.compareAndSwap('abc2','stale')).toBe(false);
    const arg = (i: number) => JSON.parse(http.request.mock.calls[i][0].headers['Dropbox-API-Arg']);
    expect(arg(0).path).toBe('/Letturé/minima-journal-v2.json');
    expect(http.request.mock.calls[0][0].headers['Dropbox-API-Arg']).not.toContain('é');
    expect(arg(1)).toMatchObject({mode:'add',autorename:false,strict_conflict:true});
    expect(arg(2).mode).toEqual({'.tag':'update',update:'abc2'});
    for (const [request] of http.request.mock.calls) expect(rejectsAuthorization(request.headers)).toBe(true);
  });
  it('distinguishes missing and conflicting files from other API errors', async () => {
    const http = transport();
    const provider = new DropboxJournalProvider(http,'');
    http.request.mockResolvedValueOnce(pathError('not_found')).mockResolvedValueOnce(pathError('restricted_content')).mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200,'journal'));
    expect(await provider.read()).toBeNull();
    await expect(provider.compareAndSwap(null,'new')).rejects.toThrow('409');
    await expect(provider.read()).rejects.toThrow('401');
    await expect(provider.read()).rejects.toThrow('revision');
  });
});

/**
 * Protocol conformance only: the journal and publication adapters keep two
 * independent path builders, and native validation is authoritative. This
 * table asserts both derive the same destination directory for one input.
 */
describe('journal and publication path derivation stay in lockstep', () => {
  const id = 'a'.repeat(64);
  const binary = () => ({ request: vi.fn<(request: BinaryRequest) => Promise<BinaryResponse>>() });
  const directoryOf = (pathname: string) => pathname.slice(0, pathname.lastIndexOf('/') + 1);

  it('derives the same WebDAV folder for both adapters', async () => {
    const folder = 'https://dav.example.test/books';
    const journalHttp = transport();
    journalHttp.request.mockResolvedValueOnce(response(200,'{}',{etag:'"r1"'}));
    await new WebDavJournalProvider(journalHttp,folder).read();
    const journalUrl = new URL(journalHttp.request.mock.calls[0][0].url);

    const binaryTransport = binary();
    binaryTransport.request.mockResolvedValueOnce({status:200,body:new Uint8Array([1]).buffer});
    await new WebDavPublicationObjects(binaryTransport,folder).read(id);
    const publicationUrl = new URL(binaryTransport.request.mock.calls[0][0].url);

    expect(publicationUrl.origin).toBe(journalUrl.origin);
    expect(directoryOf(publicationUrl.pathname)).toBe(directoryOf(journalUrl.pathname));
    expect(journalUrl.pathname).toBe('/books/minima-journal-v2.json');
    expect(publicationUrl.pathname).toBe('/books/' + publicationObjectName(id));
  });

  it('derives the same Dropbox folder for both adapters', async () => {
    const folder = '/Apps/Letturé';
    const journalHttp = transport();
    journalHttp.request.mockResolvedValueOnce(response(200,'journal',{'dropbox-api-result':'{"rev":"abc1"}'}));
    await new DropboxJournalProvider(journalHttp,folder).read();
    const journalPath = JSON.parse(journalHttp.request.mock.calls[0][0].headers['Dropbox-API-Arg']).path;

    const binaryTransport = binary();
    binaryTransport.request.mockResolvedValueOnce({status:200,body:new Uint8Array([1]).buffer});
    await new DropboxPublicationObjects(binaryTransport,folder).read(id);
    const publicationPath = JSON.parse(binaryTransport.request.mock.calls[0][0].headers['Dropbox-API-Arg']).path;

    expect(directoryOf(publicationPath)).toBe(directoryOf(journalPath));
    expect(journalPath).toBe('/Apps/Letturé/minima-journal-v2.json');
    expect(publicationPath).toBe('/Apps/Letturé/' + publicationObjectName(id));
  });
});
