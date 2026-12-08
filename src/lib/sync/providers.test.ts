/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { WebDavJournalProvider } from './webdav';
import { DropboxJournalProvider } from './dropbox';
import type { HttpRequest, HttpResponse } from './http';
const response = (status: number,body='',headers: Record<string,string> = {}): HttpResponse => ({status,body,headers});
const transport = () => ({request:vi.fn< (request: HttpRequest) => Promise<HttpResponse> >()});
const pathError = (tag: string) => response(409,JSON.stringify({error:{'.tag':'path',path:{'.tag':tag}}}));
describe('WebDAV journal adapter', () => {
  it('uses the exact ETag and conditional creation/update', async () => {
    const http = transport();
    http.request.mockResolvedValueOnce(response(200,'journal',{etag:'"r1"'})).mockResolvedValueOnce(response(201)).mockResolvedValueOnce(response(204)).mockResolvedValueOnce(response(412));
    const provider = new WebDavJournalProvider(http,'https://dav.example.test/books','Basic test');
    expect(await provider.read()).toEqual({content:'journal',revision:'"r1"'});
    expect(await provider.compareAndSwap(null,'new')).toBe(true);
    expect(await provider.compareAndSwap('"r1"','updated')).toBe(true);
    expect(await provider.compareAndSwap('"r1"','stale')).toBe(false);
    expect(http.request.mock.calls[0][0].url).toBe('https://dav.example.test/books/minima-journal-v1.json');
    expect(http.request.mock.calls[1][0].headers['If-None-Match']).toBe('*');
    expect(http.request.mock.calls[2][0].headers['If-Match']).toBe('"r1"');
  });
  it('refuses weak ETags, insecure URLs, redirects and unexpected failures', async () => {
    const http = transport();
    expect(() => new WebDavJournalProvider(http,'http://dav.example.test','Basic test')).toThrow('HTTPS');
    expect(() => new WebDavJournalProvider(http,'https://user:pass@dav.example.test','Basic test')).toThrow('HTTPS');
    const provider = new WebDavJournalProvider(http,'https://dav.example.test','Basic test');
    http.request.mockResolvedValueOnce(response(200,'journal',{etag:'W/"weak"'})).mockResolvedValueOnce(response(404)).mockResolvedValueOnce(response(302)).mockResolvedValueOnce(response(401));
    await expect(provider.read()).rejects.toThrow('strong ETag');
    expect(await provider.read()).toBeNull();
    await expect(provider.read()).rejects.toThrow('302');
    await expect(provider.compareAndSwap(null,'new')).rejects.toThrow('401');
  });
});
describe('Dropbox journal adapter', () => {
  it('reads revisions and uses add/update without autorename', async () => {
    const http = transport();
    http.request.mockResolvedValueOnce(response(200,'journal',{'dropbox-api-result':'{"rev":"abc1"}'})).mockResolvedValueOnce(response(200,'{"rev":"abc2"}')).mockResolvedValueOnce(response(200,'{"rev":"abc3"}')).mockResolvedValueOnce(pathError('conflict'));
    const provider = new DropboxJournalProvider(http,'/Letturé','test-token');
    expect(await provider.read()).toEqual({content:'journal',revision:'abc1'});
    expect(await provider.compareAndSwap(null,'new')).toBe(true);
    expect(await provider.compareAndSwap('abc2','updated')).toBe(true);
    expect(await provider.compareAndSwap('abc2','stale')).toBe(false);
    const arg = (i: number) => JSON.parse(http.request.mock.calls[i][0].headers['Dropbox-API-Arg']);
    expect(arg(0).path).toBe('/Letturé/minima-journal-v1.json');
    expect(http.request.mock.calls[0][0].headers['Dropbox-API-Arg']).not.toContain('é');
    expect(arg(1)).toMatchObject({mode:'add',autorename:false,strict_conflict:true});
    expect(arg(2).mode).toEqual({'.tag':'update',update:'abc2'});
  });
  it('distinguishes missing and conflicting files from other API errors', async () => {
    const http = transport();
    const provider = new DropboxJournalProvider(http,'','test-token');
    http.request.mockResolvedValueOnce(pathError('not_found')).mockResolvedValueOnce(pathError('restricted_content')).mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200,'journal'));
    expect(await provider.read()).toBeNull();
    await expect(provider.compareAndSwap(null,'new')).rejects.toThrow('409');
    await expect(provider.read()).rejects.toThrow('401');
    await expect(provider.read()).rejects.toThrow('revision');
  });
});
