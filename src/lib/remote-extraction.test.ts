// SPDX-License-Identifier: MPL-2.0
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildEpub,
  forgeEntry,
  jpeg,
  locate,
  png,
  serve,
  webp,
  type ScriptedServer,
} from './remote-extraction-fixtures';
import {
  extractRemoteBook,
  MAX_EPUB_BYTES,
  MAX_THUMBNAIL_BYTES,
  type ExtractionOptions,
  type ExtractionOutcome,
} from './remote-extraction';
import { MAX_CENTRAL_DIRECTORY_BYTES, ZIP_TAIL_BYTES } from './zip-index';

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const NATIVE_RANGE_LIMIT = 5 * 1024 * 1024;

function options(extra: Partial<ExtractionOptions> = {}): ExtractionOptions {
  return { rangeReads: undefined, signal: new AbortController().signal, ...extra };
}

function run(zip: Uint8Array, server: ScriptedServer, extra: Partial<ExtractionOptions> = {}, size = zip.length) {
  return extractRemoteBook({ path: 'Books/a.epub', revision: 'r1', size }, server, options(extra));
}

function ready(outcome: ExtractionOutcome) {
  if (outcome.status !== 'ready') throw new Error('expected ready, got ' + JSON.stringify(outcome));
  return outcome;
}

/** The (offset, length) pairs a member costs: its 30-byte local header probe, then its compressed data. */
function memberReads(zip: Uint8Array, name: string) {
  const at = locate(zip, name);
  return [
    { kind: 'range', offset: at.header, length: 30 },
    { kind: 'range', offset: at.data, length: at.length },
  ];
}

/** No request may exceed the native cap, leave the file or ask for nothing. */
function expectSaneRequests(server: ScriptedServer, size: number) {
  for (const call of server.ranges()) {
    expect(call.length).toBeGreaterThan(0);
    expect(call.length).toBeLessThanOrEqual(NATIVE_RANGE_LIMIT);
    expect(call.offset + call.length).toBeLessThanOrEqual(size);
  }
}

describe('ranged extraction', () => {
  it('reads the tail, then each member by its local header, and nothing else', async () => {
    const zip = buildEpub({ cover: png(100), navPages: 3, authors: ['Ada Lovelace', 'Alan Turing'] });
    const server = serve(zip);

    const outcome = ready(await run(zip, server));

    // The whole small archive is inside the 64 KiB tail, which also holds the central directory.
    expect(server.calls).toEqual([
      { kind: 'range', offset: 0, length: zip.length },
      ...memberReads(zip, 'META-INF/container.xml'),
      ...memberReads(zip, 'OEBPS/content.opf'),
      ...memberReads(zip, 'OEBPS/nav.xhtml'),
      ...memberReads(zip, 'OEBPS/images/cover.bin'),
    ]);
    expect(outcome.metadata).toMatchObject({
      title: 'A Book',
      author: 'Ada Lovelace, Alan Turing',
      language: 'en',
      pages: 3,
    });
    expect(outcome.thumbnail).toEqual({ mime: 'image/png', bytes: png(100) });
  });

  it('reads the central directory separately when it does not fit in the 64 KiB tail', async () => {
    const zip = buildEpub({ filler: 1200 });
    const directory = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const size = directory.getUint32(zip.length - 22 + 12, true);
    const offset = directory.getUint32(zip.length - 22 + 16, true);
    expect(size).toBeGreaterThan(ZIP_TAIL_BYTES);
    expect(size).toBeLessThan(MAX_CENTRAL_DIRECTORY_BYTES);
    const server = serve(zip);

    ready(await run(zip, server));

    expect(server.calls.slice(0, 2)).toEqual([
      { kind: 'range', offset: zip.length - ZIP_TAIL_BYTES, length: ZIP_TAIL_BYTES },
      { kind: 'range', offset, length: size },
    ]);
    expect(server.calls[2]).toEqual(memberReads(zip, 'META-INF/container.xml')[0]);
    expect(server.calls.some((call) => call.kind === 'download')).toBe(false);
    expectSaneRequests(server, zip.length);
  });

  it('uses the declared page count and never reads the navigation document then', async () => {
    const zip = buildEpub({ declaredPages: 321, navPages: 9 });
    const server = serve(zip);
    expect(ready(await run(zip, server)).metadata.pages).toBe(321);
    expect(server.calls).toHaveLength(1 + 2 + 2);
  });

  it('keeps the book when the navigation document is malformed, with no page count', async () => {
    const zip = buildEpub({ navPages: 1, navText: '<nav><ol>' });
    expect(ready(await run(zip, serve(zip))).metadata.pages).toBeNull();
  });

  it('serves the same book when every file is read by ranges or by one download', async () => {
    const zip = buildEpub({ cover: jpeg(10), navPages: 2 });
    const ranged = ready(await run(zip, serve(zip)));
    const whole = ready(await run(zip, serve(zip), { rangeReads: false }));
    expect(whole).toEqual(ranged);
  });
});

describe('metadata shaping', () => {
  it('produces exactly the fourteen keys the native recording accepts', async () => {
    const zip = buildEpub({ seriesIndex: '2' });
    const { metadata } = ready(await run(zip, serve(zip)));
    expect(Object.keys(metadata).sort()).toEqual(
      ['title', 'author', 'subtitle', 'titleSort', 'authors', 'published', 'series', 'seriesIndex', 'publisher', 'language', 'isbn10', 'isbn13', 'subjects', 'pages'].sort(),
    );
    expect(metadata).toMatchObject({ series: 'Saga', seriesIndex: 2, titleSort: 'A Book', authors: [{ name: 'An Author', sort: 'Author, An' }] });
  });

  it('clips to the native bounds instead of failing the book', async () => {
    const authors = Array.from({ length: 40 }, (_, i) => 'Author Number ' + i);
    const zip = buildEpub({ authors, seriesIndex: '2000000' });
    const { metadata } = ready(await run(zip, serve(zip)));
    expect(metadata.authors).toHaveLength(32);
    expect(new TextEncoder().encode(metadata.author).length).toBeLessThanOrEqual(4096);
    expect(metadata.seriesIndex).toBeNull();
  });

  it('names a book without a title after its file', async () => {
    const zip = buildEpub({ title: null });
    const { metadata } = ready(await run(zip, serve(zip)));
    expect(metadata).toMatchObject({ title: 'a', titleSort: 'a' });
  });
});

describe('thumbnails', () => {
  it.each([
    ['image/png', png(50)],
    ['image/jpeg', jpeg(50)],
    ['image/webp', webp(50)],
  ])('attaches a recognised %s cover as it is', async (mime, cover) => {
    const zip = buildEpub({ cover });
    const outcome = ready(await run(zip, serve(zip)));
    expect(outcome.thumbnail).toEqual({ mime, bytes: cover });
  });

  it('attaches a cover of exactly 256 KiB and omits one byte more, without requesting it', async () => {
    const exact = buildEpub({ cover: png(MAX_THUMBNAIL_BYTES - 8) });
    expect(ready(await run(exact, serve(exact))).thumbnail?.bytes).toHaveLength(MAX_THUMBNAIL_BYTES);

    const large = buildEpub({ cover: png(MAX_THUMBNAIL_BYTES - 7) });
    const server = serve(large);
    expect(ready(await run(large, server)).thumbnail).toBeUndefined();
    const at = locate(large, 'OEBPS/images/cover.bin');
    expect(server.ranges().some((call) => call.offset === at.data || call.offset === at.header)).toBe(false);
  });

  it('omits a cover that is not a recognised image, and a book without a cover has none', async () => {
    const gif = buildEpub({ cover: strToU8('GIF89a-not-allowed') });
    expect(ready(await run(gif, serve(gif))).thumbnail).toBeUndefined();
    const none = buildEpub({});
    expect(ready(await run(none, serve(none))).thumbnail).toBeUndefined();
  });

  it('does not keep the downloaded archive alive through the thumbnail', async () => {
    const zip = buildEpub({ cover: png(20) });
    const outcome = ready(await run(zip, serve(zip), { rangeReads: false }));
    expect(outcome.thumbnail?.bytes.buffer.byteLength).toBe(outcome.thumbnail?.bytes.length);
  });
});

describe('fallback to the transient full download', () => {
  it('goes straight to one download when ranges are known not to work', async () => {
    const zip = buildEpub({ cover: png(10) });
    const server = serve(zip);
    ready(await run(zip, server, { rangeReads: false }));
    expect(server.calls).toEqual([{ kind: 'download', maxBytes: MAX_EPUB_BYTES }]);
  });

  it('downloads once when the first ranged answer is a whole body', async () => {
    const zip = buildEpub({});
    const server = serve(zip, { range: () => ({ ok: true, value: { status: 'whole-body' } }) });
    ready(await run(zip, server));
    expect(server.calls).toEqual([
      { kind: 'range', offset: 0, length: zip.length },
      { kind: 'download', maxBytes: MAX_EPUB_BYTES },
    ]);
  });

  it('downloads once when a range is refused as unsupported, even midway', async () => {
    const zip = buildEpub({});
    const server = serve(zip, { range: (index) => (index === 3 ? { ok: false, code: 'range-unsupported' } : undefined) });
    ready(await run(zip, server));
    expect(server.calls.filter((call) => call.kind === 'download')).toHaveLength(1);
    expect(server.ranges()).toHaveLength(4);
  });

  it('falls back once the 8 MiB budget would be exceeded by a mandatory read', async () => {
    const zip = buildEpub({});
    const server = serve(zip);
    ready(await run(zip, server, { rangeBudgetBytes: zip.length }));
    expect(server.calls).toEqual([
      { kind: 'range', offset: 0, length: zip.length },
      { kind: 'download', maxBytes: MAX_EPUB_BYTES },
    ]);
  });

  it('skips an optional member over the budget instead of downloading the book for it', async () => {
    const zip = buildEpub({ cover: png(500), navPages: 2 });
    const spent = zip.length + 30 + locate(zip, 'META-INF/container.xml').length + 30 + locate(zip, 'OEBPS/content.opf').length;
    const server = serve(zip);
    const outcome = ready(await run(zip, server, { rangeBudgetBytes: spent }));
    expect(outcome.thumbnail).toBeUndefined();
    expect(outcome.metadata.pages).toBeNull();
    expect(server.calls.some((call) => call.kind === 'download')).toBe(false);
  });

  it('drops a download whose size differs from the listed size', async () => {
    const zip = buildEpub({});
    const server = serve(zip, { download: () => ({ ok: true, value: { size: zip.length + 1, bytes: new Uint8Array(zip.length + 1) } }) });
    expect(await run(zip, server, { rangeReads: false })).toEqual({ status: 'changed' });
  });

  it('treats a ranged answer for another total size as a changed file', async () => {
    const zip = buildEpub({});
    expect(await run(zip, serve(zip, { listedSize: zip.length + 5 }), {}, zip.length)).toEqual({ status: 'changed' });
  });
});

describe('what is never read', () => {
  it.each(['META-INF/encryption.xml', 'META-INF/rights.xml'])('fails closed on %s after the index alone', async (marker) => {
    const zip = buildEpub({ extra: { [marker]: strToU8('<x/>') } });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'protected' });
    expect(server.calls).toHaveLength(1);
  });

  it('also refuses a protected book on the download path', async () => {
    const zip = buildEpub({ extra: { 'META-INF/rights.xml': strToU8('<x/>') } });
    expect(await run(zip, serve(zip), { rangeReads: false })).toEqual({ status: 'unsupported', reason: 'protected' });
  });

  it.each(['../evil.txt', '/abs.txt', 'a\\b.txt'])('refuses the unsafe member name %s from the index alone', async (name) => {
    const zip = buildEpub({ extra: { [name]: strToU8('x') } });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'invalid-archive' });
    expect(server.calls).toHaveLength(1);
  });

  it('refuses an entry that declares more than the safety limit before reading it', async () => {
    const zip = forgeEntry(buildEpub({}), 'OEBPS/content.opf', { uncompressedSize: 33 * 1024 * 1024 });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'invalid-archive' });
    expect(server.calls).toHaveLength(1);
  });

  it('never requests a package that declares itself a decompression bomb', async () => {
    const zip = forgeEntry(buildEpub({}), 'OEBPS/content.opf', { uncompressedSize: 10 * 1024 * 1024 });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'entry-too-large' });
    // The tail and the container only: nothing of the package was requested.
    expect(server.calls).toEqual([{ kind: 'range', offset: 0, length: zip.length }, ...memberReads(zip, 'META-INF/container.xml')]);
  });

  it('never requests an entry whose compressed size is absurd', async () => {
    const zip = forgeEntry(buildEpub({}), 'OEBPS/content.opf', { compressedSize: 0xffffffff });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'entry-too-large' });
    expectSaneRequests(server, zip.length);
  });

  it('never requests a local header outside the file', async () => {
    const built = buildEpub({});
    const zip = forgeEntry(built, 'META-INF/container.xml', { localOffset: built.length + 100 });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'out-of-bounds' });
    expect(server.calls).toHaveLength(1);
  });

  it('refuses a local header that is not one', async () => {
    const built = buildEpub({});
    const zip = forgeEntry(built, 'META-INF/container.xml', { localOffset: 10 });
    expect(await run(zip, serve(zip))).toEqual({ status: 'unsupported', reason: 'invalid-archive' });
  });

  it('reads nothing of a file that is not a ZIP', async () => {
    const text = strToU8('x'.repeat(5000));
    const server = serve(text);
    expect(await run(text, server)).toEqual({ status: 'unsupported', reason: 'not-a-zip' });
    expect(server.calls).toHaveLength(1);
  });

  it('refuses an archive that is not an EPUB', async () => {
    const plain = zipSync({ 'a.txt': strToU8('hello') });
    expect(await run(plain, serve(plain))).toEqual({ status: 'unsupported', reason: 'invalid-archive' });
  });

  it('refuses a package that names a missing or unparsable package document', async () => {
    const missing = buildEpub({ extra: { 'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="X/none.opf"/></rootfiles></container>') } });
    expect(await run(missing, serve(missing))).toEqual({ status: 'unsupported', reason: 'invalid-package' });
    const broken = buildEpub({ extra: { 'OEBPS/content.opf': strToU8('<package><metadata>') } });
    expect(await run(broken, serve(broken))).toEqual({ status: 'unsupported', reason: 'invalid-package' });
  });

  it('refuses a file over 50 MiB or empty without any request', async () => {
    for (const size of [0, MAX_EPUB_BYTES + 1, -1, 1.5]) {
      const server = serve(new Uint8Array(0));
      expect(await run(new Uint8Array(0), server, {}, size)).toEqual({ status: 'unsupported', reason: 'size' });
      expect(server.calls).toEqual([]);
    }
  });
});

describe('truncated and short answers', () => {
  it('is unsupported when the end of the archive is missing', async () => {
    const zip = buildEpub({}).slice(0, -10);
    expect(await run(zip, serve(zip))).toEqual({ status: 'unsupported', reason: 'not-a-zip' });
  });

  it('is a failure, not a guess, when the provider returns fewer bytes than asked', async () => {
    const zip = buildEpub({});
    const server = serve(zip.subarray(0, 200), { listedSize: zip.length });
    expect(await run(zip, server)).toEqual({ status: 'failed', reason: 'short-read' });
  });
});

describe('port refusals', () => {
  const refusals: [string, ExtractionOutcome][] = [
    ['revision-changed', { status: 'changed' }],
    ['remote-file-gone', { status: 'gone' }],
    ['reauthorization-required', { status: 'stop', reason: 'reauthorization' }],
    // Another transfer holds or pre-empted the slot: this file waits, the run goes on (FR-20).
    ['contention', { status: 'deferred' }],
    ['cancelled', { status: 'deferred' }],
    ['stale-session', { status: 'stop', reason: 'session-ended' }],
    ['invalid-request', { status: 'failed', reason: 'rejected' }],
    ['invalid-remote-path', { status: 'failed', reason: 'rejected' }],
    ['provider-request-failed', { status: 'failed', reason: 'transport' }],
    // The run cannot go on: nothing may be rewritten as a per-file failure.
    ...['offline', 'timed-out', 'port-unavailable', 'secure-storage-unavailable', 'secure-storage-denied', 'secure-storage-error', 'storage-error'].map(
      (code): [string, ExtractionOutcome] => [code, { status: 'stop', reason: 'unavailable' }],
    ),
    ...['unapproved', 'inactive', 'destination-mismatch', 'credential-absent', 'caller-authorization-rejected', 'invalid-credential'].map(
      (code): [string, ExtractionOutcome] => [code, { status: 'stop', reason: 'session-ended' }],
    ),
  ];

  it.each(refusals)('maps %s on a ranged read to its outcome and stops reading', async (code, expected) => {
    const zip = buildEpub({});
    const server = serve(zip, { range: () => ({ ok: false, code }) });
    expect(await run(zip, server)).toEqual(expected);
    expect(server.calls).toHaveLength(1);
  });

  it.each(refusals)('maps %s on the download to its outcome', async (code, expected) => {
    const zip = buildEpub({});
    const server = serve(zip, { download: () => ({ ok: false, code }) });
    expect(await run(zip, server, { rangeReads: false })).toEqual(expected);
    expect(server.calls).toHaveLength(1);
  });

  it('maps a refusal of an optional member too, so the book is retried whole', async () => {
    const zip = buildEpub({ cover: png(10) });
    const server = serve(zip, { range: (index) => (index === 5 ? { ok: false, code: 'remote-file-gone' } : undefined) });
    expect(await run(zip, server)).toEqual({ status: 'gone' });
  });

  it('does not treat range-unsupported on the download as a reason to download again', async () => {
    const zip = buildEpub({});
    const server = serve(zip, { download: () => ({ ok: false, code: 'range-unsupported' }) });
    expect(await run(zip, server, { rangeReads: false })).toEqual({ status: 'failed', reason: 'transport' });
    expect(server.calls).toHaveLength(1);
  });

  it('lets an unexpected rejection of a port propagate', async () => {
    const zip = buildEpub({});
    const server = serve(zip);
    server.readRange = () => Promise.reject(new Error('boom'));
    await expect(run(zip, server)).rejects.toThrow('boom');
  });
});

describe('abort', () => {
  it('reads nothing once the signal has fired', async () => {
    const zip = buildEpub({});
    const server = serve(zip);
    const controller = new AbortController();
    controller.abort();
    expect(await run(zip, server, { signal: controller.signal })).toEqual({ status: 'stop', reason: 'aborted' });
    expect(server.calls).toEqual([]);
  });

  it.each(['contention', 'cancelled'])('is aborted, not deferred, when a download ends %s after the signal fired', async (code) => {
    const zip = buildEpub({});
    const controller = new AbortController();
    const server = serve(zip, { download: () => { controller.abort(); return { ok: false, code }; } });
    expect(await run(zip, server, { rangeReads: false, signal: controller.signal })).toEqual({ status: 'stop', reason: 'aborted' });
  });

  it('stops before the next request when it fires between steps', async () => {
    const zip = buildEpub({});
    const controller = new AbortController();
    const server = serve(zip, { range: (index) => { if (index === 1) controller.abort(); return undefined; } });
    expect(await run(zip, server, { signal: controller.signal })).toEqual({ status: 'stop', reason: 'aborted' });
    expect(server.ranges()).toHaveLength(2);
  });

  it('does not start a download after the signal fired', async () => {
    const zip = buildEpub({});
    const controller = new AbortController();
    const server = serve(zip, { range: () => { controller.abort(); return { ok: true, value: { status: 'whole-body' } }; } });
    expect(await run(zip, server, { signal: controller.signal })).toEqual({ status: 'stop', reason: 'aborted' });
    expect(server.calls.some((call) => call.kind === 'download')).toBe(false);
  });
});

describe('an optional member never hides a server that cannot do ranges', () => {
  // Request order of a book with one optional member: tail, container (2), package (2), then the member (header first).
  const causes: [string, (index: number) => { ok: true; value: { status: 'whole-body' } } | { ok: false; code: string } | undefined][] = [
    ['a whole body', (i) => (i === 5 ? { ok: true, value: { status: 'whole-body' } } : undefined)],
    ['range-unsupported', (i) => (i === 5 ? { ok: false, code: 'range-unsupported' } : undefined)],
  ];

  it.each(causes)('restarts from one download when the cover request meets %s', async (_name, script) => {
    const zip = buildEpub({ cover: png(40) });
    const server = serve(zip, { range: script });
    const outcome = ready(await run(zip, server));
    expect(server.calls.filter((call) => call.kind === 'download')).toHaveLength(1);
    expect(outcome.thumbnail?.mime).toBe('image/png');
  });

  it.each(causes)('restarts from one download when the navigation request meets %s', async (_name, script) => {
    const zip = buildEpub({ navPages: 4 });
    const server = serve(zip, { range: script });
    const outcome = ready(await run(zip, server));
    expect(server.calls.filter((call) => call.kind === 'download')).toHaveLength(1);
    expect(outcome.metadata.pages).toBe(4);
  });
});

describe('bounds of the package and metadata', () => {
  it('reads the package document up to 1 MiB and refuses a larger declaration without a request', async () => {
    const zip = forgeEntry(buildEpub({}), 'OEBPS/content.opf', { uncompressedSize: 1024 * 1024 + 1 });
    const server = serve(zip);
    expect(await run(zip, server)).toEqual({ status: 'unsupported', reason: 'entry-too-large' });
    expect(server.calls).toHaveLength(3);
  });

  it('clips every string for a file name of 5000 bytes and no title', async () => {
    const zip = buildEpub({ title: null });
    const name = 'é'.repeat(2500);
    const outcome = ready(await extractRemoteBook({ path: 'Books/' + name + '.epub', revision: 'r', size: zip.length }, serve(zip), options()));
    const bytes = (text: string | null) => new TextEncoder().encode(text ?? '').length;
    expect(bytes(outcome.metadata.title)).toBeLessThanOrEqual(4096);
    expect(bytes(outcome.metadata.titleSort)).toBeLessThanOrEqual(4096);
    expect(bytes(outcome.metadata.title)).toBeGreaterThan(4000);
  });

  it('tells a protected book from an unsafe one by order of appearance, and refuses both', async () => {
    const protectedFirst = buildEpub({ extra: { 'META-INF/encryption.xml': strToU8('<x/>'), '../evil.txt': strToU8('x') } });
    expect(await run(protectedFirst, serve(protectedFirst))).toEqual({ status: 'unsupported', reason: 'protected' });
    const unsafeFirst = buildEpub({ extra: { '../evil.txt': strToU8('x'), 'META-INF/encryption.xml': strToU8('<x/>') } });
    expect(await run(unsafeFirst, serve(unsafeFirst))).toEqual({ status: 'unsupported', reason: 'invalid-archive' });
  });
});

describe('a thumbnail port', () => {
  const made = (bytes: Uint8Array, mime: string) => ({ mime, encoded: encode(bytes) });

  function withPort(zip: Uint8Array, makeThumbnail: ScriptedServer['makeThumbnail']) {
    const server = serve(zip);
    server.makeThumbnail = makeThumbnail;
    return server;
  }

  it('attaches what the port makes, given the cover and its mime, and reads covers over 256 KiB for it', async () => {
    const cover = png(600 * 1024);
    const zip = buildEpub({ cover });
    const seen: [number, string][] = [];
    const server = withPort(zip, async (bytes, mime) => {
      seen.push([bytes.length, mime]);
      return made(jpeg(100), 'image/jpeg');
    });
    const outcome = ready(await run(zip, server));
    expect(seen).toEqual([[cover.length, 'image/png']]);
    expect(outcome.thumbnail).toEqual({ mime: 'image/jpeg', bytes: jpeg(100) });
  });

  it.each([
    ['null', async () => null],
    ['a rejection', async () => { throw new Error('canvas failed'); }],
    ['a result over 256 KiB', async () => made(jpeg(MAX_THUMBNAIL_BYTES), 'image/jpeg')],
    ['a result that is not base64', async () => ({ mime: 'image/png', encoded: '!!!' })],
    ['a result that is not the image it claims', async () => made(png(10), 'image/jpeg')],
    ['a result that is not a recognised image', async () => made(strToU8('GIF89a'), 'image/gif')],
  ])('omits the thumbnail, without failing the book, for %s', async (_name, port) => {
    const zip = buildEpub({ cover: png(40) });
    const outcome = ready(await run(zip, withPort(zip, port)));
    expect(outcome.thumbnail).toBeUndefined();
    expect(outcome.metadata.title).toBe('A Book');
  });

  it('does not call the port for bytes that are not a recognised image', async () => {
    const zip = buildEpub({ cover: strToU8('not an image') });
    let calls = 0;
    ready(await run(zip, withPort(zip, async () => { calls += 1; return null; })));
    expect(calls).toBe(0);
  });

  it('omits the thumbnail instead of downloading the book when the cover is over the range budget', async () => {
    const zip = buildEpub({ cover: png(600 * 1024) });
    const spent = zip.length + 30 + locate(zip, 'META-INF/container.xml').length + 30 + locate(zip, 'OEBPS/content.opf').length;
    const server = withPort(zip, async () => made(jpeg(10), 'image/jpeg'));
    const outcome = ready(await run(zip, server, { rangeBudgetBytes: spent + 1000 }));
    expect(outcome.thumbnail).toBeUndefined();
    expect(server.calls.some((call) => call.kind === 'download')).toBe(false);
  });

  it('does not read a cover over 5 MiB at all', async () => {
    const zip = buildEpub({ cover: png(5 * 1024 * 1024) });
    const server = withPort(zip, async () => made(jpeg(10), 'image/jpeg'));
    const outcome = ready(await run(zip, server));
    expect(outcome.thumbnail).toBeUndefined();
    expectSaneRequests(server, zip.length);
    const at = locate(zip, 'OEBPS/images/cover.bin');
    expect(server.ranges().some((call) => call.offset === at.data)).toBe(false);
  });
});
