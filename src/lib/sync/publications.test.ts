/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  MAX_PUBLICATION_BYTES,
  PreparationError,
  PublicationTransfer,
  publicationObjectName,
  verifyPublication,
  type PublicationObjects,
} from './publications';
import { appendChange, emptyJournal } from './journal';
import type { CycleControl } from './engine';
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
const opFor = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
function epubVariant(container: string): ArrayBuffer {
  const data = zipSync({mimetype:[strToU8('application/epub+zip'),{level:0}],'META-INF/container.xml':strToU8(container)});
  return new Uint8Array(data).buffer;
}
async function setupMany(containers: string[]) {
  const publications: {id:string;filename:string;bytes:ArrayBuffer}[] = [];
  for (const [index,container] of containers.entries()) {
    const bytes = epubVariant(container);
    publications.push({id:await identity(bytes),filename:`book-${index}.epub`,bytes});
  }
  const byId = new Map(publications.map(publication => [publication.id,publication.bytes]));
  const local = {read:vi.fn(async (id: string) => {
    const bytes = byId.get(id);
    if (!bytes) throw new Error('Unexpected publication');
    return bytes;
  })};
  const remote: PublicationObjects = {
    read:vi.fn(async (_id: string) => null),
    create:vi.fn(async (_id: string,_bytes: ArrayBuffer) => true),
  };
  let journal = emptyJournal();
  publications.forEach((publication,index) => {
    journal = appendChange(journal,{kind:'book',bookId:publication.id,value:{title:'Book',author:'Author',filename:publication.filename}},opFor(index + 1),[]);
  });
  return {publications,local,remote,journal,transfer:new PublicationTransfer(local,remote)};
}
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
    await expect(transfer.ensureRemote(id)).rejects.toBeInstanceOf(PreparationError);
    vi.mocked(remote.read).mockResolvedValue(null);
    await expect(transfer.ensureRemote(id)).rejects.toBeInstanceOf(PreparationError);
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

describe('preparation scope and classified failures',()=>{
  it('reports one verified new reference before journal publication',async()=>{
    const {publications,local,remote,journal,transfer}=await setupMany(['<container>one</container>']);
    await expect(transfer.beforePublish(emptyJournal(),journal)).resolves.toEqual({
      verifiedObjects:1,scope:'new-references-only',
    });
    expect(local.read).toHaveBeenCalledTimes(1);
    expect(local.read).toHaveBeenCalledWith(publications[0].id);
    expect(remote.create).toHaveBeenCalledTimes(1);
  });
  it('reports a vacuous zero-object scope when nothing new is referenced',async()=>{
    const {local,remote,journal,transfer}=await setupMany(['<container>one</container>']);
    await expect(transfer.beforePublish(journal,journal)).resolves.toEqual({
      verifiedObjects:0,scope:'new-references-only',
    });
    expect(local.read).not.toHaveBeenCalled();
    expect(remote.create).not.toHaveBeenCalled();
    expect(remote.read).not.toHaveBeenCalled();
  });
  it('classifies a missing competing object without overwriting it',async()=>{
    const {remote,journal,transfer}=await setupMany(['<container>one</container>']);
    vi.mocked(remote.create).mockResolvedValue(false);
    vi.mocked(remote.read).mockResolvedValue(null);
    let failure: unknown;
    try { await transfer.beforePublish(emptyJournal(),journal); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PreparationError);
    expect(failure).toMatchObject({code:'preparation-failed',verifiedObjects:0,scope:'new-references-only'});
    expect(remote.create).toHaveBeenCalledTimes(1);
  });
  it('classifies a corrupt competing object as a preparation failure',async()=>{
    const {remote,journal,transfer}=await setupMany(['<container>one</container>']);
    vi.mocked(remote.create).mockResolvedValue(false);
    vi.mocked(remote.read).mockResolvedValue(new Uint8Array([0]).buffer);
    let failure: unknown;
    try { await transfer.beforePublish(emptyJournal(),journal); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PreparationError);
    expect(failure).toMatchObject({code:'preparation-failed',verifiedObjects:0,scope:'new-references-only'});
  });
  it('preserves a classified transport code and the count verified before it',async()=>{
    const {remote,journal,transfer}=await setupMany(['<container>one</container>','<container>two</container>']);
    const raw = new Error('provider failed at /private/folder with token=secret');
    Object.assign(raw,{code:'offline'});
    let calls = 0;
    vi.mocked(remote.create).mockImplementation(async () => {
      calls += 1;
      if (calls === 2) throw raw;
      return true;
    });
    let failure: unknown;
    try { await transfer.beforePublish(emptyJournal(),journal); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PreparationError);
    expect(failure).toMatchObject({code:'offline',verifiedObjects:1,scope:'new-references-only'});
    expect((failure as Error).message).not.toContain('/private');
    expect((failure as Error).message).not.toContain('secret');
  });
  it('sanitizes an unclassified failed create with a fixed message',async()=>{
    const {remote,journal,transfer}=await setupMany(['<container>one</container>']);
    vi.mocked(remote.create).mockRejectedValue(new Error('raw provider text'));
    let failure: unknown;
    try { await transfer.beforePublish(emptyJournal(),journal); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PreparationError);
    expect(failure).toMatchObject({code:'preparation-failed',verifiedObjects:0,scope:'new-references-only'});
    expect((failure as Error).message).not.toContain('raw provider text');
  });
  it('propagates the cancellation sentinel instead of classifying it',async()=>{
    const {local,remote,journal,transfer}=await setupMany(['<container>one</container>','<container>two</container>']);
    const sentinel = new Error('foreground cancelled');
    const control: CycleControl = {
      checkpoint: () => {
        if (vi.mocked(remote.create).mock.calls.length === 1) throw sentinel;
      },
    };
    await expect(transfer.beforePublish(emptyJournal(),journal,control)).rejects.toBe(sentinel);
    expect(local.read).toHaveBeenCalledTimes(1);
    expect(remote.create).toHaveBeenCalledTimes(1);
  });
  it('keeps the existing size validation and never uploads an oversized object',async()=>{
    const local = {read:vi.fn(async () => new ArrayBuffer(MAX_PUBLICATION_BYTES + 1))};
    const remote: PublicationObjects = {read:vi.fn(async () => null),create:vi.fn(async () => true)};
    const transfer = new PublicationTransfer(local,remote);
    const journal = appendChange(emptyJournal(),{kind:'book',bookId:'a'.repeat(64),value:{title:'Book',author:'Author',filename:'book.epub'}},opFor(1),[]);
    await expect(transfer.beforePublish(emptyJournal(),journal)).rejects.toThrow('Invalid publication size');
    expect(remote.create).not.toHaveBeenCalled();
  });
});

describe('exception B: books this device does not hold', () => {
  async function withHeld(options: { held: boolean }) {
    const fixture = await setup();
    const { id, local, remote } = fixture;
    const held = vi.fn(async (): Promise<ReadonlySet<string>> => new Set(options.held ? [id] : []));
    const journal = appendChange(emptyJournal(), { kind: 'book', bookId: id,
      value: { title: 'Book', author: 'Author', filename: 'book.epub' } }, op, []);
    const transfer = new PublicationTransfer(local, remote, held);
    return { ...fixture, held, journal, publish: (control?: CycleControl) => transfer.beforePublish(emptyJournal(), journal, control) };
  }

  it('publishes a book this device does not hold, without its object', async () => {
    const { local, remote, publish } = await withHeld({ held: false });
    local.read.mockRejectedValue(new Error('not on this device'));
    await expect(publish()).resolves.toEqual({ verifiedObjects: 0, scope: 'new-references-only', unreachable: 1 });
    expect(remote.create).not.toHaveBeenCalled();
  });
  it('uploads and verifies a held book', async () => {
    const { id, local, remote, publish } = await withHeld({ held: true });
    await expect(publish()).resolves.toEqual({ verifiedObjects: 1, scope: 'new-references-only' });
    expect(local.read).toHaveBeenCalledWith(id);
    expect(remote.create).toHaveBeenCalledTimes(1);
  });
  it('stops publication when the upload of a held book fails', async () => {
    const { remote, publish } = await withHeld({ held: true });
    vi.mocked(remote.create).mockRejectedValue(Object.assign(new Error('raw'), { code: 'offline' }));
    await expect(publish()).rejects.toMatchObject({ name: 'PreparationError', code: 'offline' });
  });
  it('stops publication when the held books cannot be read', async () => {
    const { remote, held, publish } = await withHeld({ held: true });
    held.mockRejectedValue(new Error('raw'));
    await expect(publish()).rejects.toMatchObject({ name: 'PreparationError', code: 'preparation-failed' });
    expect(remote.create).not.toHaveBeenCalled();
  });
  it('does not read the held books when nothing is newly live', async () => {
    const { held, journal, local, remote } = await withHeld({ held: true });
    await new PublicationTransfer(local, remote, held).beforePublish(journal, journal);
    expect(held).not.toHaveBeenCalled();
  });
  it('honours cancellation raised while the held books are read', async () => {
    const { remote, held, publish } = await withHeld({ held: true });
    const sentinel = new Error('foreground cancelled');
    await expect(publish({ checkpoint: () => { if (held.mock.calls.length) throw sentinel; } })).rejects.toBe(sentinel);
    expect(remote.create).not.toHaveBeenCalled();
  });
});
