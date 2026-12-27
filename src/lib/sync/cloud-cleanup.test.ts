/* SPDX-License-Identifier: MPL-2.0 */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { BookMetadata, Highlight } from '../model';
import { cloudCleanup, type CleanupPorts, type CloudCleanup } from './cloud-cleanup';
import { SyncCoordinator } from './coordinator';
import { CloudRestartedError, type JournalProvider, type RemoteSnapshot } from './engine';
import { appendChange, decodeRemoteJournal, emptyJournal, encodeRemoteJournal, heads, type Journal } from './journal';
import { PersistentJournalRepository, type LibraryReplacement, type PendingSnapshot, type SyncStorage } from './persistent';
import { PublicationTransfer, type PublicationObjects } from './publications';
import { journalRemovedBooks } from './removed-books';

let serial = 0;
const createId = () => '00000000-0000-4000-8000-' + String(++serial).padStart(12, '0');
const control = { checkpoint: () => {}, onCapture: () => {} };

function publication(title: string): { book: BookMetadata; bytes: ArrayBuffer } {
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package><title>' + title + '</title></package>'),
  });
  const id = createHash('sha256').update(zip).digest('hex');
  return { book: { id, title, author: 'Author', filename: title + '.epub' }, bytes: Uint8Array.from(zip).buffer };
}
const EMMA = publication('Emma'), DUNE = publication('Dune'), ULYSSES = publication('Ulysses');
const NOTE: Highlight = { id: createId(), cfi: 'epubcfi(/6/2)', section: 0, chapter: 'One', offset: 0, text: 'Quote', note: '', createdAt: '2026-12-08' };

/** The folder: the journal object and the book files, as every device sees them. */
class Folder implements JournalProvider, PublicationObjects {
  snapshot: RemoteSnapshot | null = null;
  files = new Map<string, ArrayBuffer>();
  log: string[] = [];
  readonly read = (async (id?: string) => id === undefined ? this.snapshot && { ...this.snapshot } : this.files.get(id) ?? null) as
    JournalProvider['read'] & PublicationObjects['read'];
  async readLegacy() { return null; }
  async compareAndSwap(expected: string | null, content: string) {
    if ((this.snapshot?.revision ?? null) !== expected) return false;
    this.log.push('journal');
    this.snapshot = { content, revision: String(Number(expected) + 1) };
    return true;
  }
  async create(id: string, bytes: ArrayBuffer) {
    if (this.files.has(id)) return false;
    this.files.set(id, bytes);
    return true;
  }
  async delete(id: string) { this.log.push('delete ' + id); this.files.delete(id); }
  get history() { return decodeRemoteJournal(this.snapshot!.content); }
}

/** One device: its shelf and its sync document. */
class Device implements SyncStorage {
  document: string | null = null; revision = 0; pending: PendingSnapshot[] = [];
  shelf = new Map<string, { book: BookMetadata; bytes: ArrayBuffer }>();
  replaced: LibraryReplacement[] = [];
  repository = new PersistentJournalRepository(this, createId);
  constructor(private folder: Folder) {}
  async read(includePending: boolean) { return { revision: this.revision, document: this.document, pending: includePending ? this.pending[0] ?? null : null }; }
  async commit(revision: number, document: string, acknowledge?: number) {
    if (revision !== this.revision) return false;
    this.document = document; this.revision++;
    if (acknowledge !== undefined) this.pending.shift();
    return true;
  }
  async replaceLibrary(request: LibraryReplacement) {
    if (request.revision !== this.revision) return { outcome: 'deferred' as const, reason: 'stale-revision' as const };
    this.document = request.document;
    for (const id of [...this.shelf.keys()]) if (!request.keep.includes(id)) this.shelf.delete(id);
    this.replaced.push(request);
    return { outcome: 'applied' as const, revision: ++this.revision };
  }
  add(item: { book: BookMetadata; bytes: ArrayBuffer }) {
    this.shelf.set(item.book.id, item);
    this.pending.push({ sequence: this.pending.length + 1, kind: 'book', bookId: item.book.id, payload: JSON.stringify(item.book), capturedAt: '2026-12-26' });
  }
  async edit(change: (journal: Journal) => Journal) { await this.repository.merge(change(await this.repository.load())); }
  get library() {
    return { list: async () => [...this.shelf.values()].map(({ book }) => book), read: async (id: string) => this.shelf.get(id)!.bytes };
  }
  get synchronize() {
    return new SyncCoordinator(this.repository, this.folder,
      new PublicationTransfer(this.library, this.folder, async () => new Set(this.shelf.keys())));
  }
  ports(): CleanupPorts {
    return {
      local: this.repository, remote: this.folder, objects: this.folder, library: this.library, synchronize: this.synchronize,
      scope: 'webdav here', delete: id => this.folder.delete(id), createId,
    };
  }
  run(cleanup: CloudCleanup, ports = this.ports()) { return cloudCleanup(ports, cleanup).run(control); }
}

const remove = (id: string) => (journal: Journal) =>
  appendChange(journal, { kind: 'book', bookId: id, value: null }, createId(), heads(journal).get(id + '/book')!.map(op => op.id));
const annotate = (id: string) => (journal: Journal) =>
  appendChange(journal, { kind: 'highlight', bookId: id, highlightId: NOTE.id, value: NOTE }, createId(), []);

/** Two devices on one folder: the first holds Emma and Dune, the second Ulysses. */
async function shared() {
  const folder = new Folder(), first = new Device(folder), second = new Device(folder);
  first.add(EMMA); first.add(DUNE);
  second.add(ULYSSES);
  await first.synchronize.run(control);
  await second.synchronize.run(control);
  await first.synchronize.run(control);
  folder.log = [];
  return { folder, first, second };
}
const live = (journal: Journal) => [...heads(journal)].filter(([key, ops]) => key.endsWith('/book') && ops.some(op => op.value)).map(([key]) => key.slice(0, 64)).sort();
const ids = (...items: { book: BookMetadata }[]) => items.map(({ book }) => book.id).sort();

describe('deleting the files of removed books', () => {
  it('deletes only what is still removed after synchronizing, and notes it for this folder', async () => {
    const { folder, first, second } = await shared();
    await first.edit(remove(DUNE.book.id));
    await second.synchronize.run(control);
    await first.run({ kind: 'purge', bookIds: ids(DUNE, EMMA) });
    expect([...folder.files.keys()].sort()).toEqual(ids(EMMA, ULYSSES));
    expect(await first.repository.purgedBooks('webdav here')).toEqual(new Set([DUNE.book.id]));
    expect(await first.repository.purgedBooks('webdav elsewhere')).toEqual(new Set());
    expect([...journalRemovedBooks(folder.history.journal).keys()]).toEqual([DUNE.book.id]);
  });

  it('keeps the files of a book another device restored meanwhile', async () => {
    const { folder, first, second } = await shared();
    await first.edit(remove(DUNE.book.id));
    await first.synchronize.run(control);
    await second.synchronize.run(control);
    await second.edit(journal => appendChange(journal, { kind: 'book', bookId: DUNE.book.id, value: { title: 'Dune', author: 'Author', filename: 'Dune.epub' } },
      createId(), heads(journal).get(DUNE.book.id + '/book')!.map(op => op.id)));
    await second.synchronize.run(control);
    await first.run({ kind: 'purge', bookIds: [DUNE.book.id] });
    expect(folder.files.has(DUNE.book.id)).toBe(true);
  });

  it('forgets the note when the book is restored and removed again', async () => {
    const { first } = await shared();
    const id = DUNE.book.id;
    await first.edit(remove(id));
    await first.run({ kind: 'purge', bookIds: [id] });
    await first.edit(journal => appendChange(journal, { kind: 'book', bookId: id, value: { title: 'Dune', author: 'Author', filename: 'Dune.epub' } },
      createId(), heads(journal).get(id + '/book')!.map(op => op.id)));
    await first.edit(remove(id));
    expect(await first.repository.purgedBooks('webdav here')).toEqual(new Set());
  });
});

describe('starting the cloud over', () => {
  it('leaves in the folder only the books of this device, with their history', async () => {
    const { folder, first } = await shared();
    await first.edit(annotate(EMMA.book.id));
    await first.run({ kind: 'restart' });
    expect([...folder.files.keys()].sort()).toEqual(ids(EMMA, DUNE));
    expect(folder.history.epoch).not.toBeNull();
    expect(live(folder.history.journal)).toEqual(ids(EMMA, DUNE));
    expect(heads(folder.history.journal).get(EMMA.book.id + '/highlight/' + NOTE.id)).toHaveLength(1);
    expect(await first.repository.epoch()).toBe(folder.history.epoch);
    expect(first.replaced.at(-1)).toMatchObject({ source: 'device' });
    // The next ordinary run finds nothing to do.
    await expect(first.synchronize.run(control)).resolves.toMatchObject({ result: { uploaded: false } });
  });

  it('deletes before it writes the journal, so an interrupted restart can be repeated', async () => {
    const { folder, first } = await shared();
    const failing = { ...first.ports(), delete: async () => { throw new Error('offline'); } };
    await expect(first.run({ kind: 'restart' }, failing)).rejects.toThrow('offline');
    expect(folder.history.epoch).toBeNull();
    expect(first.replaced).toEqual([]);
    await first.run({ kind: 'restart' });
    expect(folder.log).toEqual(['delete ' + ULYSSES.book.id, 'journal']);
  });

  it('works on a damaged journal and a damaged file, and never touches a good file', async () => {
    const { folder, first } = await shared();
    folder.snapshot!.content = folder.snapshot!.content.slice(0, -5);
    folder.files.set(EMMA.book.id, new ArrayBuffer(3));
    await first.run({ kind: 'restart' });
    expect(folder.files.get(EMMA.book.id)).toEqual(EMMA.bytes);
    expect(folder.log).not.toContain('delete ' + DUNE.book.id);
    expect(live(folder.history.journal)).toEqual(ids(EMMA, DUNE));
  });

  it('cannot lose the only good file when the copy of this device is damaged', async () => {
    const { folder, first } = await shared();
    first.shelf.set(EMMA.book.id, { book: EMMA.book, bytes: new ArrayBuffer(3) });
    await first.run({ kind: 'restart' });
    expect(folder.files.get(EMMA.book.id)).toEqual(EMMA.bytes);
    folder.files.delete(EMMA.book.id);
    await expect(first.run({ kind: 'restart' })).rejects.toThrow();
  });

  it('takes a journal another device wrote in between into account', async () => {
    const { folder, first, second } = await shared();
    const swap = folder.compareAndSwap.bind(folder);
    vi.spyOn(folder, 'compareAndSwap').mockImplementationOnce(async (revision, content) => {
      const late = publication('Late');
      second.add(late);
      await second.synchronize.run(control);
      return swap(revision, content);
    });
    await first.run({ kind: 'restart' });
    expect([...folder.files.keys()].sort()).toEqual(ids(EMMA, DUNE));
  });

  it('recognizes its own journal when the answer to the write was lost', async () => {
    const { folder, first } = await shared();
    const swap = folder.compareAndSwap.bind(folder);
    vi.spyOn(folder, 'compareAndSwap').mockImplementationOnce(async (revision, content) => { await swap(revision, content); return false; });
    await first.run({ kind: 'restart' });
    expect(folder.log.filter(line => line === 'journal')).toHaveLength(1);
    expect(await first.repository.epoch()).toBe(folder.history.epoch);
  });

  it('keeps an edit made while the files were travelling', async () => {
    const { folder, first } = await shared();
    const swap = folder.compareAndSwap.bind(folder);
    vi.spyOn(folder, 'compareAndSwap').mockImplementationOnce(async (revision, content) => {
      const done = await swap(revision, content);
      await first.edit(annotate(DUNE.book.id));
      return done;
    });
    await first.run({ kind: 'restart' });
    await first.synchronize.run(control);
    expect(heads(folder.history.journal).has(DUNE.book.id + '/highlight/' + NOTE.id)).toBe(true);
  });

  it('publishes a held book whose removal had arrived but was not applied yet', async () => {
    const { folder, first, second } = await shared();
    await second.edit(remove(EMMA.book.id));
    await second.synchronize.run(control);
    await first.synchronize.run(control);
    await first.run({ kind: 'restart' });
    expect(live(folder.history.journal)).toEqual(ids(EMMA, DUNE));
  });
});

describe('a device left behind by a restart', () => {
  async function restarted() {
    const devices = await shared();
    await devices.first.run({ kind: 'restart' });
    return devices;
  }

  it('is stopped before it writes anything', async () => {
    const { folder, second } = await restarted();
    const before = { remote: folder.snapshot, local: second.document };
    await expect(second.synchronize.run(control)).rejects.toBeInstanceOf(CloudRestartedError);
    expect({ remote: folder.snapshot, local: second.document }).toEqual(before);
  });

  it('can follow the cloud: books the cloud lacks leave the device', async () => {
    const { folder, second } = await restarted();
    second.add(EMMA);
    await second.run({ kind: 'rejoin', keep: 'cloud' });
    expect([...second.shelf.keys()]).toEqual([EMMA.book.id]);
    expect(live(await second.repository.load())).toEqual(ids(EMMA, DUNE));
    expect(live(folder.history.journal)).toEqual(ids(EMMA, DUNE));
  });

  it('can add its own books, without bringing back what it does not hold', async () => {
    const { folder, second } = await restarted();
    await second.run({ kind: 'rejoin', keep: 'device' });
    expect(live(folder.history.journal)).toEqual(ids(EMMA, DUNE, ULYSSES));
    expect([...second.shelf.keys()]).toEqual([ULYSSES.book.id]);
    expect(folder.files.has(ULYSSES.book.id)).toBe(true);
  });

  it('joins without asking when it is empty', async () => {
    const { folder } = await restarted();
    const third = new Device(folder);
    await third.synchronize.run(control);
    expect(await third.repository.epoch()).toBe(folder.history.epoch);
    expect(live(await third.repository.load())).toEqual(ids(EMMA, DUNE));
  });
});

describe('the wire form of a history', () => {
  it('is unchanged without an epoch and refused by a reader that does not know one', () => {
    const epoch = createId();
    expect(encodeRemoteJournal({ journal: emptyJournal(), epoch: null })).toBe('{"operations":[],"version":2}');
    const source = encodeRemoteJournal({ journal: emptyJournal(), epoch });
    expect(decodeRemoteJournal(source)).toEqual({ journal: emptyJournal(), epoch });
    expect(() => decodeRemoteJournal(source.replace(epoch, 'x'))).toThrow();
    expect(() => decodeRemoteJournal('{"epoch":"' + epoch + '","operations":[],"version":1}')).toThrow();
  });
});
