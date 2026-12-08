/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { PublicationTransfer, publicationObjectName, verifyPublication, type PublicationObjects } from './publications';
import { appendChange, emptyJournal } from './journal';
import type { BookMetadata } from '../model';

function epub(protectedBook = false): ArrayBuffer {
  const data = zipSync({
    mimetype:[strToU8('application/epub+zip'),{level:0}],
    'META-INF/container.xml':strToU8('<container/>'),
    ...(protectedBook ? {'META-INF/encryption.xml':strToU8('<encryption/>')} : {}),
  });
  return new Uint8Array(data).buffer;
}
async function identity(data: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
}
async function setup(bytes = epub()) {
  const id = await identity(bytes);
  const book: BookMetadata = {id,title:'Book',author:'Author',filename:'book.epub'};
  const local = {read:vi.fn(async (_id: string) => bytes)};
  const remote: PublicationObjects = {read:vi.fn(async (_id: string) => bytes),create:vi.fn(async (_id: string,_bytes: ArrayBuffer)=>true)};
  return {id,book,local,remote,transfer:new PublicationTransfer(local,remote)};
}
const op = '00000000-0000-4000-8000-000000000001';
describe('immutable publication transfer',()=>{
  it('prepares only newly referenced content and never deletes on tombstones',async()=>{
    const {id,local,remote,transfer}=await setup();
    const journal=appendChange(emptyJournal(),{kind:'book',bookId:id,value:{title:'Book',author:'Author',filename:'book.epub'}},op,[]);
    await transfer.beforePublish(emptyJournal(),journal);
    expect(remote.create).toHaveBeenCalledTimes(1);
    expect(local.read).toHaveBeenCalledWith(id);
    await transfer.beforePublish(journal,journal);
    const removed=appendChange(journal,{kind:'book',bookId:id,value:null},'00000000-0000-4000-8000-000000000002',[op]);
    await transfer.beforePublish(journal,removed);
    expect(remote.create).toHaveBeenCalledTimes(1);
  });
  it('verifies existing bytes after a conditional creation conflict',async()=>{
    const {id,remote,transfer}=await setup();
    vi.mocked(remote.create).mockResolvedValue(false);
    await transfer.ensureRemote(id);
    expect(remote.read).toHaveBeenCalledWith(id);
    vi.mocked(remote.read).mockResolvedValue(new Uint8Array([0]).buffer);
    await expect(transfer.ensureRemote(id)).rejects.toThrow('fingerprint mismatch');
    vi.mocked(remote.read).mockResolvedValue(null);
    await expect(transfer.ensureRemote(id)).rejects.toThrow('disappeared');
  });
  it('rejects protected or mismatched local data before uploading',async()=>{
    const {id,local,remote,transfer}=await setup(epub(true));
    await expect(transfer.ensureRemote(id)).rejects.toThrow('Protected');
    expect(remote.create).not.toHaveBeenCalled();
    local.read.mockResolvedValue(epub(false));
    await expect(transfer.ensureRemote(id)).rejects.toThrow('fingerprint mismatch');
    expect(remote.create).not.toHaveBeenCalled();
  });
  it('validates downloads before returning a record for materialization',async()=>{
    const {book,remote,transfer}=await setup();
    expect(await transfer.download(book)).toMatchObject(book);
    vi.mocked(remote.read).mockResolvedValue(null);
    await expect(transfer.download(book)).rejects.toThrow('missing');
    vi.mocked(remote.read).mockResolvedValue(new Uint8Array([1]).buffer);
    await expect(transfer.download(book)).rejects.toThrow('fingerprint mismatch');
  });
  it('rejects unsafe IDs and matching non-EPUB payloads',async()=>{
    expect(()=>publicationObjectName('../book')).toThrow('fingerprint');
    const invalid=new Uint8Array([1,2,3]).buffer;
    await expect(verifyPublication(await identity(invalid),invalid)).rejects.toThrow();
  });
});
