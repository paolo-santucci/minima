/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { WebDavPublicationObjects, DropboxPublicationObjects, type BinaryRequest, type BinaryResponse } from './publication-providers';
import { publicationObjectName } from './publications';

const id='a'.repeat(64), bytes=new Uint8Array([1,2,3]).buffer;
const body=(text:string)=>new TextEncoder().encode(text).buffer;
const response=(status:number,data=new ArrayBuffer(0)):BinaryResponse=>({status,body:data});
const error=(tag:string)=>response(409,body(JSON.stringify({error:{'.tag':'path',path:{'.tag':tag}}})));
const transport=()=>({request:vi.fn<(request:BinaryRequest)=>Promise<BinaryResponse>>()});

/** Adapters must never construct a credential header; native injects it. */
function rejectsAuthorization(headers: Record<string,string>): boolean {
  return Object.keys(headers).every(name => name.toLowerCase() !== 'authorization');
}

/**
 * Compile-time guard: both publication constructors take exactly the binary
 * transport and the folder, so a reintroduced credential parameter fails
 * `npm run check`.
 */
function _publicationConstructorsTakeNoCredential(http: ReturnType<typeof transport>): void {
  // @ts-expect-error -- WebDAV publication constructor accepts no credential parameter
  void new WebDavPublicationObjects(http,'https://dav.example.test/books','Basic test');
  // @ts-expect-error -- Dropbox publication constructor accepts no token parameter
  void new DropboxPublicationObjects(http,'/Apps/minima','token');
}
void _publicationConstructorsTakeNoCredential;

describe('binary provider contracts',()=>{
  it('uses only create-only WebDAV uploads and content-addressed paths',async()=>{
    const http=transport();
    http.request.mockResolvedValueOnce(response(201)).mockResolvedValueOnce(response(412)).mockResolvedValueOnce(response(200,bytes)).mockResolvedValueOnce(response(404));
    const provider=new WebDavPublicationObjects(http,'https://dav.example.test/books');
    expect(await provider.create(id,bytes)).toBe(true);
    expect(await provider.create(id,bytes)).toBe(false);
    expect(await provider.read(id)).toEqual(bytes);
    expect(await provider.read(id)).toBeNull();
    expect(http.request.mock.calls[0][0]).toMatchObject({method:'PUT',url:'https://dav.example.test/books/'+publicationObjectName(id),headers:{'If-None-Match':'*'},body:bytes});
    await expect(provider.create('../bad',bytes)).rejects.toThrow('fingerprint');
    const insecure=new WebDavPublicationObjects(http,'http://dav.example.test');
    await expect(insecure.read(id)).rejects.toThrow('HTTPS');
    for (const [request] of http.request.mock.calls) expect(rejectsAuthorization(request.headers)).toBe(true);
  });
  it('uses strict Dropbox add with no rename; only exact path errors are recoverable',async()=>{
    const http=transport();
    http.request.mockResolvedValueOnce(response(200)).mockResolvedValueOnce(error('conflict')).mockResolvedValueOnce(response(200,bytes)).mockResolvedValueOnce(error('not_found')).mockResolvedValueOnce(error('restricted_content'));
    const provider=new DropboxPublicationObjects(http,'/Letturé');
    expect(await provider.create(id,bytes)).toBe(true);
    expect(await provider.create(id,bytes)).toBe(false);
    expect(await provider.read(id)).toEqual(bytes);
    expect(await provider.read(id)).toBeNull();
    await expect(provider.create(id,bytes)).rejects.toThrow('409');
    const arg=http.request.mock.calls[0][0].headers['Dropbox-API-Arg'];
    expect(arg).not.toContain('é');
    expect(JSON.parse(arg)).toEqual({path:'/Letturé/'+publicationObjectName(id),mode:'add',autorename:false,strict_conflict:true});
    for (const [request] of http.request.mock.calls) expect(rejectsAuthorization(request.headers)).toBe(true);
  });
  it('rejects empty or oversized publications and unexpected HTTP responses',async()=>{
    const http=transport();
    const provider=new WebDavPublicationObjects(http,'https://dav.example.test');
    await expect(provider.create(id,new ArrayBuffer(0))).rejects.toThrow('size');
    expect(http.request).not.toHaveBeenCalled();
    http.request.mockResolvedValueOnce(response(200));
    await expect(provider.read(id)).rejects.toThrow('size');
    http.request.mockResolvedValueOnce(response(302));
    await expect(provider.read(id)).rejects.toThrow('302');
  });
});
