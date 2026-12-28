/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import sharedFixture from '../../../src-tauri/src/journal_v2_fixture.json';
import { appendChange, bookMetadataOf, decodeJournal, emptyJournal, encodeJournal, entityKey, heads, mergeJournals, withBookDefaults, type Change, type Journal } from './journal';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const bookId = 'a'.repeat(64);
const highlightId = id(100);
const highlight = (note: string): Change => ({ kind:'highlight',bookId,highlightId,value:{
  id:highlightId,cfi:'epubcfi(/6/2)',section:0,offset:10,chapter:'Chapter',text:'Quote',note,createdAt:'2026-12-08',
}});
const original = appendChange(emptyJournal(),highlight('original'),id(1),[]);
describe('causal sync journal', () => {
  it('merges independent edits, is commutative and idempotent', () => {
    const a = appendChange(original,highlight('A'),id(2),[id(1)]);
    const b = appendChange(original,{kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}},id(3),[]);
    const merged = mergeJournals(a,b);
    expect(encodeJournal(merged)).toBe(encodeJournal(mergeJournals(b,a,a)));
    expect(heads(merged).size).toBe(2);
  });
  it('retains concurrent note edits instead of overwriting one', () => {
    const a = appendChange(original,highlight('A'),id(2),[id(1)]);
    const b = appendChange(original,highlight('B'),id(3),[id(1)]);
    const merged = mergeJournals(a,b);
    expect(heads(merged).get(entityKey(highlight('')))?.map(op => op.value)).toEqual([highlight('A').value,highlight('B').value]);
    const resolved = appendChange(merged,highlight('Both'),id(4),[id(2),id(3)]);
    expect(heads(resolved).get(entityKey(highlight('')))?.map(op => op.value)).toEqual([highlight('Both').value]);
  });
  it('retains a concurrent deletion and edit; replay cannot resurrect an observed deletion', () => {
    const removed = appendChange(original,{kind:'highlight',bookId,highlightId,value:null},id(2),[id(1)]);
    expect(heads(mergeJournals(original,removed)).get(entityKey(highlight('')))?.[0].value).toBeNull();
    const edited = appendChange(original,highlight('offline edit'),id(3),[id(1)]);
    expect(heads(mergeJournals(removed,edited)).get(entityKey(highlight('')))).toHaveLength(2);
  });
  it('keeps progress per device, without choosing by clock or farthest position', () => {
    const progress = (deviceId: string, cfi: string): Change => ({kind:'progress',bookId,deviceId,value:{cfi,wordsPerMinute:225,readAt:'2026-12-08T10:00:00Z'}});
    const a = appendChange(emptyJournal(),progress(id(50),'later-page'),id(1),[]);
    const b = appendChange(emptyJournal(),progress(id(51),'earlier-page'),id(2),[]);
    expect(heads(mergeJournals(a,b)).size).toBe(2);
  });
  it('rejects identity collisions, unknown parents, cycles, unknown fields and versions', () => {
    expect(() => mergeJournals(original,appendChange(emptyJournal(),highlight('different'),id(1),[]))).toThrow('identity');
    expect(() => appendChange(original,highlight('new'),id(2),[id(99)])).toThrow('Unknown');
    const op = original.operations[0];
    expect(() => decodeJournal(JSON.stringify({version:1,operations:[{...op,parents:[id(1)]}]}))).toThrow('Cyclic');
    expect(() => decodeJournal(JSON.stringify({version:1,operations:[{...op,unexpected:true}]}))).toThrow('Unknown');
    expect(() => decodeJournal('{"version":3,"operations":[]}')).toThrow('Unsupported');
    expect(decodeJournal(encodeJournal(original))).toEqual(original);
  });
});

const richBook = (over: Record<string, unknown> = {}): Change => ({ kind: 'book', bookId, value: {
  title: 'Il nome della rosa', author: 'Umberto Eco', filename: 'rosa.epub', subtitle: null, titleSort: 'Nome della rosa, Il',
  authors: [{ name: 'Umberto Eco', sort: 'Eco, Umberto' }], published: '1980', series: null, seriesIndex: null,
  publisher: 'Bompiani', language: 'it', isbn10: '0306406152', isbn13: '9780306406157', subjects: ['Giallo'], pages: 512,
  ...over,
} as never });
const v1doc = (operations: unknown[]) => JSON.stringify({ version: 1, operations });
const v1book = { id: id(1), parents: [], kind: 'book', bookId, value: { title: 'T', author: 'A B', filename: 'a.epub' } };
const v1progress = { id: id(2), parents: [], kind: 'progress', bookId, deviceId: id(50), value: { cfi: null, wordsPerMinute: 225, readAt: '2026-12-08T10:00:00Z' } };

/** Upgrade defaults are published with stable operation ids: changing these bytes breaks identity. */
const GOLDEN_UPGRADE = "{\"operations\":[{\"bookId\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"id\":\"00000000-0000-4000-8000-000000000001\",\"kind\":\"book\",\"parents\":[],\"value\":{\"author\":\"A B\",\"authors\":[{\"name\":\"A B\",\"sort\":\"A B\"}],\"filename\":\"a.epub\",\"isbn10\":null,\"isbn13\":null,\"language\":null,\"pages\":null,\"published\":null,\"publisher\":null,\"series\":null,\"seriesIndex\":null,\"subjects\":[],\"subtitle\":null,\"title\":\"T\",\"titleSort\":\"T\"}},{\"bookId\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"deviceId\":\"00000000-0000-4000-8000-000000000050\",\"id\":\"00000000-0000-4000-8000-000000000002\",\"kind\":\"progress\",\"parents\":[],\"value\":{\"cfi\":null,\"fraction\":null,\"readAt\":\"2026-12-08T10:00:00Z\",\"wordsPerMinute\":225}}],\"version\":2}";

describe('journal format version 2', () => {
  it('upgrades a v1 document deterministically, keeping ids and parents', () => {
    const upgraded = decodeJournal(v1doc([v1book, v1progress]));
    expect(upgraded.version).toBe(2);
    expect(upgraded.operations.map((op) => op.id)).toEqual([id(1), id(2)]);
    expect(upgraded.operations[0].value).toEqual(withBookDefaults({ title: 'T', author: 'A B', filename: 'a.epub' }));
    expect(upgraded.operations[1].value).toMatchObject({ cfi: null, wordsPerMinute: 225, fraction: null });
    expect(encodeJournal(decodeJournal(v1doc([v1progress, v1book])))).toBe(encodeJournal(upgraded));
    expect(JSON.parse(encodeJournal(upgraded)).version).toBe(2);
  });
  it('refuses a v1 value with extra or missing fields and any unknown version', () => {
    expect(() => decodeJournal(v1doc([{ ...v1book, value: { ...v1book.value, series: 'x' } }]))).toThrow('Unknown sync operation fields');
    expect(() => decodeJournal(v1doc([{ ...v1book, value: { title: 'T', author: 'A' } }]))).toThrow();
    expect(() => decodeJournal('{"version":3,"operations":[]}')).toThrow('Unsupported');
  });
  it('requires every v2 field in a v2 document rather than defaulting a missing one', () => {
    const complete = JSON.parse(encodeJournal(appendChange(emptyJournal(), richBook(), id(1), [])));
    expect(decodeJournal(JSON.stringify(complete)).operations).toHaveLength(1);
    delete complete.operations[0].value.pages;
    expect(() => decodeJournal(JSON.stringify(complete))).toThrow('Invalid sync operation');
  });
  it('round-trips an enriched book and projects it to the four-field catalog record', () => {
    const journal = appendChange(emptyJournal(), richBook(), id(1), []);
    const again = decodeJournal(encodeJournal(journal));
    expect(again).toEqual(journal);
    const value = again.operations[0].value as never;
    expect(bookMetadataOf(bookId, value)).toEqual({ id: bookId, title: 'Il nome della rosa', author: 'Umberto Eco', filename: 'rosa.epub' });
  });
  it('enforces the per-field bounds', () => {
    const bad: Record<string, unknown>[] = [
      { authors: Array.from({ length: 33 }, () => ({ name: 'a', sort: 'a' })) },
      { authors: [{ name: 'a' }] },
      { subjects: Array.from({ length: 33 }, () => 'x') },
      { subjects: ['x'.repeat(1025)] },
      { publisher: 'è'.repeat(513) },
      { published: '1980-1' },
      { isbn10: '123' },
      { isbn13: '978030640615X' },
      { seriesIndex: -1 },
      { pages: 1.5 },
    ];
    for (const over of bad) expect(() => appendChange(emptyJournal(), richBook(over), id(1), []), JSON.stringify(over)).toThrow();
    expect(() => appendChange(emptyJournal(), richBook({ publisher: 'è'.repeat(512) }), id(1), [])).not.toThrow();
  });
  it('bounds the filename in UTF-8 bytes and accepts a legacy-length title', () => {
    expect(() => appendChange(emptyJournal(), richBook({ filename: 'è'.repeat(510) + '.epub' }), id(1), [])).toThrow();
    expect(() => appendChange(emptyJournal(), richBook({ filename: 'è'.repeat(509) + '.epub' }), id(1), [])).not.toThrow();
    // Deliberate legacy exception: v1 titles of up to 4096 code units keep upgrading.
    expect(() => appendChange(emptyJournal(), richBook({ title: 'x'.repeat(4096) }), id(1), [])).not.toThrow();
    expect(() => appendChange(emptyJournal(), richBook({ title: 'x'.repeat(4097) }), id(1), [])).toThrow();
  });
  it('requires published to be a real calendar value', () => {
    for (const ok of ['2020', '2020-02', '2020-02-29', '2020-12-31']) {
      expect(() => appendChange(emptyJournal(), richBook({ published: ok }), id(1), []), ok).not.toThrow();
    }
    for (const bad of ['2020-13-45', '2020-00', '2020-13', '2021-02-29', '2020-04-31', '2020-01-00', '2020-1-01']) {
      expect(() => appendChange(emptyJournal(), richBook({ published: bad }), id(1), []), bad).toThrow();
    }
  });
  it('refuses an author with an empty name or sort key', () => {
    expect(() => appendChange(emptyJournal(), richBook({ authors: [{ name: '', sort: 'x' }] }), id(1), [])).toThrow();
    expect(() => appendChange(emptyJournal(), richBook({ authors: [{ name: 'x', sort: '' }] }), id(1), [])).toThrow();
  });
  it('pins the exact bytes of an upgraded v1 document', () => {
    const upgraded = encodeJournal(decodeJournal(v1doc([v1book, v1progress])));
    expect(upgraded).toBe(GOLDEN_UPGRADE);
  });
  it('accepts progress fractions of at most three decimals between 0 and 1', () => {
    const progress = (fraction: unknown) => ({ kind: 'progress', bookId, deviceId: id(50), value: { cfi: null, wordsPerMinute: 225, readAt: '2026-12-08T10:00:00Z', fraction } }) as unknown as Change;
    for (const ok of [0, 0.425, 1, null]) expect(() => appendChange(emptyJournal(), progress(ok), id(1), [])).not.toThrow();
    for (const bad of [-0.1, 1.001, 0.4251, '0.5']) expect(() => appendChange(emptyJournal(), progress(bad), id(1), [])).toThrow();
  });
  it('keeps a finished entity per book, with a tombstone for "not finished"', () => {
    const finished = (value: { finishedAt: string } | null): Change => ({ kind: 'finished', bookId, value });
    expect(entityKey(finished(null))).toBe(bookId + '/finished');
    const done = appendChange(emptyJournal(), finished({ finishedAt: '2026-12-18T10:00:00Z' }), id(1), []);
    const undone = appendChange(done, finished(null), id(2), [id(1)]);
    expect(heads(undone).get(bookId + '/finished')?.map((op) => op.value)).toEqual([null]);
    expect(decodeJournal(encodeJournal(undone))).toEqual(undone);
    expect(() => appendChange(emptyJournal(), finished({ finishedAt: 'never' }), id(3), [])).toThrow();
    expect(() => appendChange(done, highlight('x'), id(4), [id(1)])).toThrow('Unknown observed sync version');
  });
});

describe('journal v2 books without sources', () => {
  // Older writers recorded a `sources` list in every book value. It is ignored on read and never written.
  const SOURCES = [{ path: 'Calibre/Eco/rosa.epub', revision: 'rev1', size: 1234 }];
  const bookOp = (opId: number, parents: number[], value: Record<string, unknown>) =>
    ({ id: id(opId), parents: parents.map(id), kind: 'book', bookId, value });
  const v2doc = (...operations: unknown[]) => JSON.stringify({ version: 2, operations });
  const full = (over: Record<string, unknown> = {}) =>
    (richBook(over) as Extract<Change, { kind: 'book' }>).value as Record<string, unknown>;
  const merged = (journal: Journal) => {
    const book = heads(mergeJournals(journal)).get(bookId + '/book')!;
    expect(book).toHaveLength(1);
    return book[0];
  };
  const root = appendChange(emptyJournal(), richBook(), id(1), []);
  const edit = (journal: Journal, opId: number, parent: number, over: Record<string, unknown> = {}) =>
    appendChange(journal, richBook(over), id(opId), [id(parent)]);

  it('never writes sources, even when a caller passes them', () => {
    const journal = appendChange(emptyJournal(), richBook({ sources: SOURCES }), id(1), []);
    expect(encodeJournal(journal)).not.toContain('sources');
    expect(encodeJournal(root)).not.toContain('sources');
    expect(journal.operations[0].value).toEqual(root.operations[0].value);
  });
  it('reads a book value with and without sources as the same book', () => {
    const without = decodeJournal(v2doc(bookOp(1, [], full())));
    const withList = decodeJournal(v2doc(bookOp(1, [], { ...full(), sources: SOURCES })));
    expect(withList).toEqual(without);
    expect(encodeJournal(withList)).toBe(encodeJournal(without));
    expect(encodeJournal(without)).not.toContain('sources');
  });
  it('ignores the content of a sources member instead of validating it', () => {
    for (const sources of [[], [{ path: '../x.epub', revision: '', size: -1 }], 'junk', null]) {
      const read = decodeJournal(v2doc(bookOp(1, [], { ...full(), sources })));
      expect(read.operations[0].value).toEqual(full());
    }
  });
  it('still requires every other member of a book value', () => {
    const { pages: _pages, ...missing } = full();
    expect(() => decodeJournal(v2doc(bookOp(1, [], { ...missing, sources: SOURCES })))).toThrow();
    expect(() => decodeJournal(v2doc(bookOp(1, [], { ...full(), extra: 1 })))).toThrow();
  });
  it('merges heads that read the same once sources are ignored, in either input order', () => {
    const withList = (opId: number, list: unknown[]) =>
      decodeJournal(v2doc(bookOp(1, [], full()), bookOp(opId, [1], { ...full(), sources: list })));
    const a = withList(2, SOURCES);
    const b = withList(3, []);
    const once = mergeJournals(a, b);
    const head = merged(once);
    expect(head.parents).toEqual([id(2), id(3)]);
    expect(merged(mergeJournals(b, a)).id).toBe(head.id);
    expect(encodeJournal(mergeJournals(b, a))).toBe(encodeJournal(once));
    expect(encodeJournal(mergeJournals(once, a, b))).toBe(encodeJournal(once));
    expect(decodeJournal(encodeJournal(once))).toEqual(once);
  });
  it('merges the same book imported under different file names into one, in either input order', () => {
    const phone = appendChange(emptyJournal(), richBook({ filename: 'rosa (1).epub' }), id(2), []);
    const desktop = appendChange(emptyJournal(), richBook({ filename: 'Eco - rosa.epub' }), id(3), []);
    const once = mergeJournals(phone, desktop);
    expect(merged(once).parents).toEqual([id(2), id(3)]);
    expect(merged(once).value).toMatchObject({ filename: 'Eco - rosa.epub' });
    expect(encodeJournal(mergeJournals(desktop, phone))).toBe(encodeJournal(once));
    expect(encodeJournal(mergeJournals(once, desktop, phone))).toBe(encodeJournal(once));
  });
  it('merges a described copy with a bare one into the described book, in either input order', () => {
    const bare: Change = { kind: 'book', bookId, value: { title: 'Il nome della rosa', author: 'Umberto Eco', filename: 'a.epub' } };
    const described = withBookDefaults((richBook() as Extract<Change, { kind: 'book' }>).value!);
    const phone = appendChange(emptyJournal(), { ...bare, value: { ...bare.value!, title: described.title, author: described.author } }, id(2), []);
    const once = mergeJournals(phone, root);
    expect(merged(once).value).toEqual(described);
    expect(encodeJournal(mergeJournals(root, phone))).toBe(encodeJournal(once));
  });
  it('merges copies two parser versions described differently, to one value in either input order', () => {
    const a = edit(root, 2, 1, { subjects: ['A'] });
    const b = edit(root, 3, 1, { subjects: ['B'] });
    expect(encodeJournal(mergeJournals(b, a))).toBe(encodeJournal(mergeJournals(a, b)));
    expect(merged(mergeJournals(a, b)).parents).toEqual([id(2), id(3)]);
  });
  it('leaves heads that differ in the title or the author as a conflict', () => {
    const a = edit(root, 2, 1, { title: 'Renamed' });
    const b = edit(root, 3, 1, { title: 'Other' });
    expect(heads(mergeJournals(a, b)).get(bookId + '/book')).toHaveLength(2);
  });
  it.each([{ published: '1999' }, { series: 'Saga' }, { seriesIndex: 7 }])('leaves an edit of %o and another version as a conflict', edited => {
    const a = edit(root, 2, 1, edited);
    const b = edit(root, 3, 1, { subjects: ['B'] });
    expect(heads(mergeJournals(a, b)).get(bookId + '/book')).toHaveLength(2);
  });
  it('joins a bare copy to one of two edited versions, in any input order', () => {
    const a = edit(root, 2, 1, { series: 'Saga' });
    const b = edit(root, 3, 1, { series: 'Ciclo' });
    const bare = appendChange(emptyJournal(), { kind: 'book', bookId, value: { title: 'Il nome della rosa', author: 'Umberto Eco', filename: 'a.epub' } }, id(4), []);
    const all = mergeJournals(a, b, bare);
    expect(heads(all).get(bookId + '/book')).toHaveLength(2);
    expect(encodeJournal(mergeJournals(bare, b, a))).toBe(encodeJournal(all));
  });
  it('leaves heads as a conflict instead of throwing when a merge would pass the operation limit', () => {
    const a = edit(root, 2, 1, { subjects: ['A'] });
    const b = edit(root, 3, 1, { subjects: ['A'] });
    const filler: Journal = { version: 2, operations: Array.from({ length: 20000 - 3 }, (_, n) => ({
      kind: 'highlight' as const, bookId, highlightId: id(1000 + n), id: id(1000 + n), parents: [], value: null,
    })) };
    const full20k = mergeJournals(a, b, filler);
    expect(full20k.operations).toHaveLength(20000);
    expect(heads(full20k).get(bookId + '/book')).toHaveLength(2);
  });
  it('collapses concurrent identical edits of any field, but not identical tombstones', () => {
    const renamed = (opId: number) => edit(root, opId, 1, { title: 'Renamed' });
    expect(merged(mergeJournals(renamed(2), renamed(3))).value).toMatchObject({ title: 'Renamed' });
    const gone = (opId: number) => appendChange(root, { kind: 'book', bookId, value: null }, id(opId), [id(1)]);
    expect(heads(mergeJournals(gone(4), gone(5))).get(bookId + '/book')).toHaveLength(2);
  });
  it('leaves an upgraded v1 journal untouched', () => {
    const upgraded = decodeJournal(v1doc([v1book, v1progress]));
    expect(upgraded.operations).toHaveLength(2);
    expect(encodeJournal(upgraded)).toBe(GOLDEN_UPGRADE);
  });
});

describe('journal v2 shared fixture', () => {
  it('is byte-identical to what encodeJournal writes, so the native parser tests the real format', () => {
    const changes: [Change, string][] = [
      [richBook(), id(1)],
      [{ kind: 'highlight', bookId, highlightId: id(100), value: { id: id(100), cfi: 'epubcfi(/6/2)', section: 0, offset: 10, chapter: 'Chapter', text: 'Quote', note: 'n', createdAt: '2026-12-08' } }, id(2)],
      [{ kind: 'progress', bookId, deviceId: id(50), value: { cfi: 'epubcfi(/6/4)', wordsPerMinute: 225, readAt: '2026-12-08T10:00:00Z', fraction: 0.425 } }, id(3)],
      [{ kind: 'finished', bookId, value: { finishedAt: '2026-12-18T10:00:00Z' } }, id(4)],
    ];
    let journal = emptyJournal();
    for (const [change, opId] of changes) journal = appendChange(journal, change, opId, []);
    expect(sharedFixture.bookId).toBe(bookId);
    // Either shape of the fixture (with or without sources) reads as this journal and re-encodes without sources.
    expect(decodeJournal(sharedFixture.encoded)).toEqual(journal);
    expect(encodeJournal(decodeJournal(sharedFixture.encoded))).toBe(encodeJournal(journal));
    expect(encodeJournal(journal)).not.toContain('sources');
  });
});
