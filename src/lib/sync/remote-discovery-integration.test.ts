/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Two devices over one fake sync folder, composed from the real cycle, coordinator, journal
 * repository, publication transfer, fallback, shelf loader and cloud download (spec section 7).
 * Only the boundaries are fake: the WebDAV transport, the journal storage, and the native remote
 * library, whose listing, presence and confirmation rules are mirrored here (Rust owns their tests).
 */
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';

import type { LibraryEntry } from '../model';
import type { ShelfEntry } from '../shelf';
import { shelfLoader } from '../shelf-loader';
import { CloudDownloads, type CloudNotice } from './cloud-download';
import { SyncCoordinator } from './coordinator';
import { downloadDiscovered, type DiscoveredBookReview } from './discovered-download';
import { discoveringCycle, type DiscoveringCycleResult } from './discovery-cycle';
import { ReaderSessionGate, type NativeBookLeasePort } from './inactive-highlights';
import { appendChange, decodeJournal, emptyJournal, heads, type BookValue, type Journal } from './journal';
import { PersistentJournalRepository, type SyncStorage } from './persistent';
import { WebDavPublicationObjects, type BinaryTransport } from './publication-providers';
import { PublicationTransfer, publicationObjectName } from './publications';
import type {
  DiscoveryReport,
  DownloadedFile,
  RemoteFileKey,
  RemoteLibraryPort,
  RemoteReply,
  RemoteShelfPort,
  ShelfRow,
} from './remote-library';
import type { SelectedBookTransferConfirmation, SelectedTransferResult } from './selected-book';
import { publicationPolicy } from './source-presence';
import { createUnknownBook } from './unknown-book';
import { WebDavJournalProvider } from './webdav';
import type { HttpTransport } from './http';
import type { SyncErrorCode } from './provider-session';

const JOURNAL = 'minima-journal-v2.json';
const OBJECT = /^minima-book-v1-[a-f0-9]{64}\.epub$/;
/** p95 of the native shelf reads for 2,000 books over 30 runs, from the TASK-12 Rust measurement. */
const NATIVE_SHELF_P95_MS = 111;

const ok = <T,>(value: T): RemoteReply<T> => ({ ok: true, value });
const refused = <T,>(code: SyncErrorCode): RemoteReply<T> => ({ ok: false, code });

function epub(tag: string): Uint8Array {
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container>' + tag + '</container>'),
  }, { mtime: new Date('2020-01-01T00:00:00Z') });
}
const copyOf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;
async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', copyOf(bytes));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

interface Stored { bytes: Uint8Array; etag: string }
interface Write { method: string; name: string; createOnly: boolean }

/** One WebDAV folder: user files and minima objects side by side, every request recorded. */
class Folder {
  readonly files = new Map<string, Stored>();
  readonly writes: Write[] = [];
  /** Names of whole minima objects moved in either direction. */
  readonly objectTransfers: string[] = [];
  private version = 0;
  constructor(readonly url: string) {}

  put(name: string, bytes: Uint8Array): RemoteFileKey {
    const etag = '"' + ++this.version + '"';
    this.files.set(name, { bytes, etag });
    return { path: name, revision: etag };
  }
  userFiles(): [string, Stored][] {
    return [...this.files].filter(([name]) => !name.startsWith('minima-'));
  }
  objectWrites(): string[] {
    return this.writes.filter(write => OBJECT.test(write.name)).map(write => write.name);
  }
  journal(): Journal {
    const stored = this.files.get(JOURNAL);
    return stored ? decodeJournal(new TextDecoder().decode(stored.bytes)) : emptyJournal();
  }

  private write(method: string, url: string, headers: Record<string, string>, bytes: Uint8Array): number {
    const name = url.slice(this.url.length);
    this.writes.push({ method, name, createOnly: headers['If-None-Match'] === '*' });
    const existing = this.files.get(name);
    if (headers['If-None-Match'] === '*' && existing) return 412;
    if (headers['If-Match'] && headers['If-Match'] !== existing?.etag) return 412;
    this.put(name, bytes);
    return 201;
  }

  readonly http: HttpTransport = {
    request: async ({ method, url, headers, body }) => {
      if (method !== 'GET') {
        return { status: this.write(method, url, headers, strToU8(body ?? '')), headers: {} as Record<string, string>, body: '' };
      }
      const stored = this.files.get(url.slice(this.url.length));
      const none: Record<string, string> = {};
      return stored
        ? { status: 200, headers: { etag: stored.etag }, body: new TextDecoder().decode(stored.bytes) }
        : { status: 404, headers: none, body: '' };
    },
  };

  readonly binary: BinaryTransport = {
    request: async ({ method, url, headers, body }) => {
      const name = url.slice(this.url.length);
      this.objectTransfers.push(name);
      if (method !== 'GET') {
        return { status: this.write(method, url, headers, new Uint8Array(body!.slice(0))), body: new ArrayBuffer(0) };
      }
      const stored = this.files.get(name);
      return stored ? { status: 200, body: copyOf(stored.bytes) } : { status: 404, body: new ArrayBuffer(0) };
    },
  };
}

/** How the next listings end; anything but `complete` leaves the listing incomplete. */
type Listing = 'complete' | 'partial' | 'bound-reached' | 'cancelled' | 'offline' | 'provider-request-failed';

/** One device: its journal storage, its books, and the native rows of the connected folder. */
class Device {
  readonly books = new Map<string, { bytes: Uint8Array; title: string; author: string; filename: string }>();
  readonly notices: CloudNotice[] = [];
  readonly sourceReads: string[] = [];
  listing: Listing = 'complete';
  private rows = new Map<string, ShelfRow>();
  private listed = false;
  private complete = false;
  private readonly confirmed = new Set<string>();
  private readonly attested = new Map<string, string>();
  private stored: { revision: number; document: string | null } = { revision: 0, document: null };
  folder: Folder;

  constructor(folder: Folder) { this.folder = folder; }

  private readonly storage: SyncStorage = {
    read: async () => ({ ...this.stored, pending: null }),
    commit: async (revision, document) => {
      if (revision !== this.stored.revision) return false;
      this.stored = { revision: revision + 1, document };
      return true;
    },
    insertBook: async (revision, document, next, bytes) => {
      if (!(await this.storage.commit(revision, document))) return false;
      this.books.set(next.id, { ...next, bytes: new Uint8Array(bytes.slice(0)) });
      return true;
    },
  };
  readonly journal = new PersistentJournalRepository(this.storage);

  /** A folder or grant change: native retires the rows and drops the confirmations. */
  connect(folder: Folder) {
    this.folder = folder;
    this.rows = new Map();
    this.listed = false;
    this.complete = false;
    this.confirmed.clear();
  }

  private discover(): RemoteReply<DiscoveryReport> {
    const mode = this.listing;
    this.listed = true;
    this.complete = mode === 'complete';
    if (mode !== 'complete' && mode !== 'partial' && mode !== 'bound-reached') return refused(mode);
    const found = new Map(this.folder.userFiles().map(([path, { etag, bytes }]) => {
      const known = this.rows.get(path);
      const row: ShelfRow = known?.revision === etag
        ? known
        : { path, revision: etag, size: bytes.length, status: 'ready', thumbnail: false };
      return [path, row] as const;
    }));
    // Only a complete sweep retires rows.
    this.rows = mode === 'complete' ? found : new Map([...this.rows, ...found]);
    return ok({ status: mode, added: 0, changed: 0, removed: 0, pendingExtraction: 0 });
  }

  private async fetch(file: RemoteFileKey): Promise<RemoteReply<DownloadedFile>> {
    this.sourceReads.push(file.path);
    const stored = this.folder.files.get(file.path);
    if (!stored) return refused('remote-file-gone');
    if (stored.etag !== file.revision) return refused('revision-changed');
    const hash = await sha256(stored.bytes);
    this.attested.set(file.path, hash);
    return ok({ size: stored.bytes.length, sha256: hash, bytes: stored.bytes.slice() });
  }

  readonly remote: RemoteLibraryPort = {
    discover: async () => this.discover(),
    download: file => this.fetch(file),
    downloadObject: async bookId => {
      const bytes = await new WebDavPublicationObjects(this.folder.binary, this.folder.url).read(bookId);
      if (!bytes) return ok({ status: 'missing' });
      const view = new Uint8Array(bytes);
      return ok({ status: 'downloaded', file: { size: view.length, sha256: await sha256(view), bytes: view } });
    },
    link: async (file, hash) => {
      const row = this.rows.get(file.path);
      if (!row || this.attested.get(file.path) !== hash) return ok('hash-mismatch');
      row.fingerprint = hash;
      return ok('linked');
    },
    recordObject: async bookId => { this.confirmed.add(bookId); return ok(null); },
    record: async () => ok(null),
    list: async () => ok([]),
    readRange: async () => refused('range-unsupported'),
    cancelDownload: async () => ok('not-running'),
    cancelDiscovery: async () => ok('not-running'),
  };

  readonly shelfPort: Pick<RemoteShelfPort, 'shelf' | 'matchSources'> = {
    shelf: async after => {
      if (!this.listed) return ok({ scope: 'not-current', rows: [], unread: 0, listingComplete: false });
      const all = [...this.rows.values()];
      const start = after ? all.findIndex(row => row.path === after.path) + 1 : 0;
      const rows = all.slice(start, start + 500);
      const last = rows.at(-1);
      const next = start + 500 < all.length && last ? { path: last.path, revision: last.revision } : undefined;
      return ok({ scope: 'current', rows, unread: 0, listingComplete: this.complete, ...(next ? { next } : {}) });
    },
    matchSources: async books => {
      const linked = new Map<string, ShelfRow[]>();
      for (const row of this.rows.values()) {
        if (row.fingerprint) linked.set(row.fingerprint, [...linked.get(row.fingerprint) ?? [], row]);
      }
      return ok(books.map(({ bookId, sources }) => {
        const matched = sources.flatMap(source => {
          const row = this.rows.get(source.path);
          return row?.revision === source.revision ? [row] : [];
        });
        const rows = [...new Set([...matched, ...linked.get(bookId) ?? []])]
          .map(({ path, revision }) => ({ path, revision }));
        const presence = rows.length ? 'listed' : this.complete ? 'absent' : 'unknown';
        return { bookId, presence, rows, objectConfirmed: this.confirmed.has(bookId) };
      }));
    },
  };

  private async library(): Promise<LibraryEntry[]> {
    return [...this.books].map(([id, { title, author, filename }]) => ({
      id, title, author, filename,
      titleSort: title, authors: null, published: null, series: null, seriesIndex: null, language: null,
    }));
  }

  readonly shelf = shelfLoader({ list: () => this.library(), journal: this.journal, remoteShelf: () => this.shelfPort });

  /** One "Synchronize now", composed as the application composes it. */
  async sync(): Promise<DiscoveringCycleResult> {
    const { url } = this.folder;
    const policy = publicationPolicy({ shelf: this.shelfPort, remote: this.remote, library: { list: () => this.library() } });
    const transfer = new PublicationTransfer(
      { read: async id => copyOf(this.books.get(id)!.bytes) },
      new WebDavPublicationObjects(this.folder.binary, url),
      policy,
    );
    const result = await discoveringCycle({
      provider: { kind: 'webdav', session: 1, destination: url },
      remote: this.remote,
      coordinator: new SyncCoordinator(this.journal, new WebDavJournalProvider(this.folder.http, url), transfer),
      fallback: { journal: () => this.journal.load(), policy, transfer },
    }).run({ checkpoint: () => {}, onCapture: () => {} });
    expect(result.status).toBe('reconciled');
    return result;
  }

  private async review(bookId: string, confirmation: () => SelectedBookTransferConfirmation): Promise<DiscoveredBookReview> {
    const { journal, pending } = await this.journal.loadObserved();
    if (pending) return { kind: 'capture-pending' };
    const versions = heads(journal).get(bookId + '/book') ?? [];
    const [head] = versions;
    if (!head || head.kind !== 'book') return { kind: 'unknown' };
    if (versions.length > 1) return { kind: 'conflicted' };
    if (!head.value) return { kind: 'removed' };
    return { kind: 'known', value: head.value, heads: [head.id], install: this.books.has(bookId) ? null : confirmation() };
  }

  private installed(bookId: string, value: BookValue, bytes: ArrayBuffer): SelectedTransferResult {
    const { title, author, filename } = value;
    this.books.set(bookId, { title, author, filename, bytes: new Uint8Array(bytes.slice(0)) });
    return { status: 'outcome', outcome: { kind: 'applied', revision: this.stored.revision } };
  }

  private async journalled(bookId: string): Promise<BookValue> {
    const [head] = heads(await this.journal.load()).get(bookId + '/book') ?? [];
    if (head?.kind !== 'book' || !head.value) throw new Error('Book is not in the journal');
    return head.value;
  }

  /** Taps the card and resolves with the id of the opened book once the download has ended. */
  async tap(entry: ShelfEntry): Promise<string | undefined> {
    if (entry.origin === 'local') throw new Error('Not a cloud card');
    const leases: NativeBookLeasePort = {
      acquireBookLease: async () => ({ kind: 'acquired', leaseId: crypto.randomUUID() }),
      releaseBookLease: async () => ({ released: true }),
    };
    const gate = new ReaderSessionGate();
    let opened: string | undefined;
    const downloads = new CloudDownloads({
      admit: async () => ({
        session: { kind: 'webdav', session: 1, destination: this.folder.url },
        release: async () => {},
      }),
      remote: () => this.remote,
      openDiscovered: (_session, file, flow, expected, options) => downloadDiscovered({
        flow,
        remote: { ...this.remote, download: (f, max) => this.remote.download(f, max, options) },
        // The guarded install reads only the book id of its confirmation here.
        review: id => this.review(id, () => ({ selection: { bookId: id }, flow }) as SelectedBookTransferConfirmation),
        install: async (bytes, { selection }) =>
          this.installed(selection.bookId, await this.journalled(selection.bookId), bytes),
        create: book => createUnknownBook({ gate, leases, journal: this.journal }, book),
      }, file, expected),
      installObject: async (bookId, bytes) => this.installed(bookId, await this.journalled(bookId), bytes),
      appendSource: (change, parents) => {
        if (change.kind !== 'book') throw new Error('Not a book change');
        return this.journal.appendBookSource(change, parents);
      },
      canOpen: () => true,
      openBook: id => { opened = id; },
      reloadShelf: async () => { await this.shelf(); },
      notify: notice => { this.notices.push(notice); },
    });
    const ended = new Promise<void>(resolve => {
      downloads.tap(entry);
      downloads.subscribe(() => {
        if (downloads.state(entry.key).kind !== 'downloading') resolve();
      });
    });
    await ended;
    await downloads.dispose();
    return opened;
  }

  /** A book already imported from the folder's file, without going through a download. */
  async hold(bytes: Uint8Array, source: RemoteFileKey): Promise<string> {
    const id = await sha256(bytes);
    const value: BookValue = {
      title: source.path, author: '', filename: source.path, sources: [{ ...source, size: bytes.length }],
    };
    expect(await this.journal.createBook(id, value, copyOf(bytes))).toBe(true);
    return id;
  }

  async highlight(bookId: string, text: string): Promise<void> {
    const highlightId = crypto.randomUUID();
    await this.journal.merge(appendChange(await this.journal.load(), {
      kind: 'highlight', bookId, highlightId,
      value: { id: highlightId, cfi: 'epubcfi(/6/2)', section: 0, chapter: 'One', offset: 0, text, note: '', createdAt: '2026-12-20T00:00:00Z' },
    }, crypto.randomUUID(), []));
  }
}

const highlightTexts = (journal: Journal) =>
  journal.operations.flatMap(op => (op.kind === 'highlight' && op.value ? [op.value.text] : []));
const bookVersions = (journal: Journal) =>
  [...heads(journal).values()].flatMap(group => (group[0].kind === 'book' ? [group] : []));
function sourcesOf(journal: Journal, bookId: string) {
  const versions = heads(journal).get(bookId + '/book') ?? [];
  expect(versions).toHaveLength(1);
  const [head] = versions;
  return head.kind === 'book' ? head.value?.sources ?? [] : [];
}
async function card(device: Device, origin: ShelfEntry['origin']): Promise<ShelfEntry> {
  const entries = (await device.shelf()).filter(entry => entry.origin === origin);
  expect(entries).toHaveLength(1);
  return entries[0];
}

/** Every folder a test uses, checked afterwards against FR-35 and NFR-10. */
const folders: Folder[] = [];
function folder(name = 'books'): Folder {
  const created = new Folder('https://dav.example.test/' + name + '/');
  folders.push(created);
  return created;
}
afterEach(() => {
  for (const { writes } of folders.splice(0)) {
    for (const write of writes) {
      expect(write.method).toBe('PUT');
      expect(write.name === JOURNAL || OBJECT.test(write.name)).toBe(true);
      if (OBJECT.test(write.name)) expect(write.createOnly).toBe(true);
    }
  }
});

/** A holds the book it opened from the folder, both have published, and B knows it from the journal. */
async function published() {
  const shared = folder();
  const bytes = epub('dune');
  const source = shared.put('Dune.epub', bytes);
  const a = new Device(shared);
  const b = new Device(shared);
  await a.sync();
  const id = await a.tap(await card(a, 'found'));
  expect(id).toBe(await sha256(bytes));
  await a.sync();
  await b.sync();
  return { shared, a, b, id: id!, bytes, source };
}

describe('two devices over one folder', () => {
  it('B opens a found file without writing an object, and A downloads it from the source', async () => {
    const shared = folder();
    const source = shared.put('Dune.epub', epub('dune'));
    const a = new Device(shared);
    const b = new Device(shared);

    await b.sync();
    const id = (await b.tap(await card(b, 'found')))!;
    await b.sync();
    expect(shared.objectWrites()).toEqual([]);

    await a.sync();
    const entry = await card(a, 'journal');
    expect(entry).toMatchObject({ bookId: id, rows: [source] });
    await expect(a.tap(entry)).resolves.toBe(id);
    await a.sync();
    await b.sync();

    expect(a.sourceReads).toEqual(['Dune.epub']);
    expect(shared.objectTransfers).toEqual([]);
    for (const journal of [a, b].map(device => device.journal.load())) {
      expect(bookVersions(await journal)).toHaveLength(1);
      expect(sourcesOf(await journal, id)).toEqual([{ ...source, size: expect.any(Number) }]);
    }
    for (const device of [a, b]) {
      expect((await device.shelf()).map(shelved => shelved.origin)).toEqual(['local']);
      expect(device.notices).toEqual([]);
    }
  });

  it('records the same source on both devices before either publishes without a conflict', async () => {
    const shared = folder();
    const source = shared.put('Dune.epub', epub('dune'));
    const a = new Device(shared);
    const b = new Device(shared);
    // Both list the folder and open the file while the journal is still empty.
    await a.sync();
    await b.sync();
    const id = (await a.tap(await card(a, 'found')))!;
    await expect(b.tap(await card(b, 'found'))).resolves.toBe(id);

    await a.sync();
    await b.sync();
    await a.sync();

    for (const journal of [shared.journal(), await a.journal.load(), await b.journal.load()]) {
      expect(bookVersions(journal)).toHaveLength(1);
      expect(sourcesOf(journal, id)).toEqual([{ ...source, size: expect.any(Number) }]);
    }
    expect(shared.objectTransfers).toEqual([]);
  });

  it.each(['delete', 'move', 'rename', 'rewrite'] as const)(
    'after a %s the holder uploads once and the other device downloads the copy',
    async change => {
      const { shared, a, b, id, bytes, source } = await published();
      await a.highlight(id, 'spice');
      shared.files.delete(source.path);
      if (change === 'move') shared.put('Fiction/Dune.epub', bytes);
      if (change === 'rename') shared.put('Dune (1965).epub', bytes);
      if (change === 'rewrite') shared.put(source.path, epub('dune, rewritten'));
      const userFiles = shared.userFiles();

      const synced = await a.sync();
      // A moved or renamed file is new to the listing and not linked here, so the source is gone.
      expect(synced.discovery).toMatchObject({ fallback: { uploaded: 1, failed: 0, remaining: 0 } });
      expect(shared.objectWrites()).toEqual([publicationObjectName(id)]);
      await b.sync();

      const entry = await card(b, 'journal');
      expect(entry).toMatchObject({ bookId: id, rows: [] });
      // A moved, renamed or rewritten file is a second card; the book is never removed.
      expect((await b.shelf()).filter(shelved => shelved.origin === 'found'))
        .toHaveLength(change === 'delete' ? 0 : 1);
      await expect(b.tap(entry)).resolves.toBe(id);
      expect(highlightTexts(await b.journal.load())).toEqual(['spice']);

      const transfers = shared.objectTransfers.length;
      await a.sync();
      expect(shared.objectTransfers).toHaveLength(transfers);
      expect(shared.userFiles()).toEqual(userFiles);
    },
  );

  it('transfers nothing on the next sync of the device that downloaded the copy', async () => {
    const { shared, a, b, source } = await published();
    shared.files.delete(source.path);
    await a.sync();
    await b.sync();
    await b.tap(await card(b, 'journal'));
    const before = shared.objectTransfers.length;

    await b.sync();
    expect(shared.objectTransfers).toHaveLength(before);
  });

  it.each(['partial', 'bound-reached', 'cancelled', 'offline', 'provider-request-failed'] as const)(
    'publishes highlights and uploads nothing when the listing ends %s',
    async listing => {
      const { shared, a, b, id, source } = await published();
      shared.files.delete(source.path);
      await a.highlight(id, 'spice');
      a.listing = listing;

      const synced = await a.sync();
      await b.sync();

      expect(synced.discovery).toMatchObject(listing === 'partial' || listing === 'bound-reached'
        ? { kind: 'listed', fallback: { skipped: 'listing-incomplete' } }
        : { kind: 'not-listed', code: listing });
      expect(shared.objectTransfers).toEqual([]);
      expect(highlightTexts(await b.journal.load())).toEqual(['spice']);
      expect((await b.shelf()).map(entry => entry.key)).toEqual([id]);
      expect((await a.shelf()).map(entry => entry.key)).toEqual([id]);
    },
  );
});

describe('folder and grant changes', () => {
  const HELD = 60;

  /** A holds 60 books backed by files of the first folder; both devices have the journal. */
  async function sixtyBooks() {
    const first = folder('first');
    const a = new Device(first);
    const b = new Device(first);
    const files = Array.from({ length: HELD }, (_, n) => {
      const bytes = epub('book ' + n);
      return { bytes, source: first.put('book-' + n + '.epub', bytes) };
    });
    await a.sync();
    for (const { bytes, source } of files) await a.hold(bytes, source);
    await a.sync();
    await b.sync();
    expect(first.objectTransfers).toEqual([]);
    return { first, a, b };
  }

  it('never blocks on unheld books, then uploads 50 held copies and the rest next time', async () => {
    const { a, b } = await sixtyBooks();
    const second = folder('second');
    a.connect(second);
    b.connect(second);

    await b.sync();
    expect(bookVersions(second.journal())).toHaveLength(HELD);
    expect(second.objectTransfers).toEqual([]);

    await expect(a.sync()).resolves.toMatchObject({ discovery: { fallback: { uploaded: 50, remaining: 10 } } });
    await expect(a.sync()).resolves.toMatchObject({ discovery: { fallback: { uploaded: 10, remaining: 0 } } });
    await expect(a.sync()).resolves.toMatchObject({ discovery: { fallback: { uploaded: 0, remaining: 0 } } });
    expect(new Set(second.objectWrites()).size).toBe(HELD);
    expect(second.objectTransfers).toHaveLength(HELD);
  });

  it('uploads 50 held copies then the rest when the holder is first in the new folder', async () => {
    const { a, b } = await sixtyBooks();
    const second = folder('second');
    a.connect(second);
    b.connect(second);

    // The publication spends the whole bound, and publishes the other books without a copy.
    await expect(a.sync()).resolves.toMatchObject({
      result: { preparation: { verifiedObjects: 50 } }, discovery: { fallback: { uploaded: 0, remaining: 10 } },
    });
    expect(second.objectWrites()).toHaveLength(50);
    expect(bookVersions(second.journal())).toHaveLength(HELD);
    await expect(a.sync()).resolves.toMatchObject({ discovery: { fallback: { uploaded: 10, remaining: 0 } } });
    await b.sync();
    await a.sync();

    expect(new Set(second.objectWrites()).size).toBe(HELD);
    expect(second.objectTransfers).toHaveLength(HELD);
  });

  it('uploads nothing after a reauthorization until a complete listing answers', async () => {
    const { shared, a, id } = await published();
    a.connect(shared);
    a.listing = 'offline';
    await a.highlight(id, 'spice');

    await a.sync();
    expect(highlightTexts(shared.journal())).toEqual(['spice']);
    a.listing = 'complete';
    await a.sync();

    expect(shared.objectTransfers).toEqual([]);
  });
});

describe('shelf performance', () => {
  it('builds 2,000 mixed books under 500 ms at p95 with the native reads', async () => {
    const shared = folder();
    const device = new Device(shared);
    const id = (n: number) => n.toString(16).padStart(64, '0');
    let journal = emptyJournal();
    for (let n = 0; n < 1400; n += 1) {
      const path = 'book-' + n + '.epub';
      // 700 local books, 700 known from the journal only, both backed by a listed file.
      const source = shared.put(path, new Uint8Array([1]));
      if (n < 700) device.books.set(id(n), { bytes: new Uint8Array(), title: path, author: 'A', filename: path });
      journal = { ...journal, operations: [...journal.operations, ...appendChange(emptyJournal(), {
        kind: 'book', bookId: id(n),
        value: { title: path, author: 'A', filename: path, sources: [{ ...source, size: 1 }] },
      }, crypto.randomUUID(), []).operations] };
    }
    for (let n = 0; n < 600; n += 1) shared.put('found-' + n + '.epub', new Uint8Array([1]));
    await device.journal.merge(journal);
    await device.remote.discover();

    const times: number[] = [];
    for (let run = 0; run < 30; run += 1) {
      const start = performance.now();
      const entries = await device.shelf();
      times.push(performance.now() - start);
      expect(entries).toHaveLength(2000);
    }
    times.sort((x, y) => x - y);
    const p95 = times[Math.ceil(times.length * 0.95) - 1];
    console.info('shelf p95 ms', p95.toFixed(1), 'median', times[15].toFixed(1));
    expect(p95 + NATIVE_SHELF_P95_MS).toBeLessThan(500);
  }, 30_000);
});
