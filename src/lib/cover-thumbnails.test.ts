// SPDX-License-Identifier: MPL-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoverShelf, MAX_THUMBNAIL_BYTES, decodeThumbnail, encodeThumbnail, thumbnailSize, listedThumbnail, type CoverStore,
} from './cover-thumbnails';

const ID = 'a'.repeat(64);
const jpeg = (size = 8) => new Blob([new Uint8Array([0xff, 0xd8, 0xff, ...new Array(size - 3).fill(1)])], { type: 'image/jpeg' });

function memoryStore(): CoverStore & { saved: Map<string, Blob>; reads: number } {
  const saved = new Map<string, Blob>();
  const store = {
    saved, reads: 0,
    async read(id: string) { store.reads++; return saved.get(id); },
    async write(id: string, image: Blob) { saved.set(id, image); },
  };
  return store;
}

let urls = 0;
const revoked: string[] = [];
function stubUrls() {
  urls = 0; revoked.length = 0;
  vi.stubGlobal('URL', { createObjectURL: () => `blob:cover-${++urls}`, revokeObjectURL: (url: string) => { revoked.push(url); } });
}
afterEach(() => vi.unstubAllGlobals());

describe('thumbnail size', () => {
  it('fits a cover inside 240 × 360 and keeps its proportions', () => {
    expect(thumbnailSize(1200, 1800)).toEqual({ width: 240, height: 360 });
    expect(thumbnailSize(1600, 1200)).toEqual({ width: 240, height: 180 });
    expect(thumbnailSize(500, 2000)).toEqual({ width: 90, height: 360 });
  });
  it('never enlarges a small cover and never reaches zero', () => {
    expect(thumbnailSize(100, 150)).toEqual({ width: 100, height: 150 });
    expect(thumbnailSize(4000, 1)).toEqual({ width: 240, height: 1 });
    expect(thumbnailSize(0, 0)).toBeNull();
    expect(thumbnailSize(Number.NaN, 10)).toBeNull();
  });
});

describe('thumbnail wire form', () => {
  it('round-trips bytes and type through base64', async () => {
    const wire = await encodeThumbnail(jpeg(20));
    expect(wire.mime).toBe('image/jpeg');
    const back = decodeThumbnail(wire);
    expect(back?.type).toBe('image/jpeg');
    expect(new Uint8Array(await back!.arrayBuffer())).toEqual(new Uint8Array(await jpeg(20).arrayBuffer()));
  });
  it('rejects anything that is not a small image of an allowed type', () => {
    expect(decodeThumbnail(null)).toBeNull();
    expect(decodeThumbnail({ mime: 'image/gif', encoded: 'R0lG' })).toBeNull();
    expect(decodeThumbnail({ mime: 'image/jpeg', encoded: '' })).toBeNull();
    expect(decodeThumbnail({ mime: 'image/jpeg', encoded: '%%%' })).toBeNull();
    expect(decodeThumbnail({ mime: 'image/jpeg', encoded: 'A'.repeat(MAX_THUMBNAIL_BYTES * 2) })).toBeNull();
  });
});

describe('cover shelf', () => {
  it('makes a thumbnail once, from the cover of the opened book', async () => {
    stubUrls();
    const store = memoryStore();
    const shrink = vi.fn(async () => jpeg());
    const cover = vi.fn(async () => new Blob(['cover'], { type: 'image/png' }));
    const shelf = new CoverShelf(store, shrink);
    expect(await shelf.remember(ID, cover)).toBe(true);
    expect(await shelf.remember(ID, cover)).toBe(false);
    expect(cover).toHaveBeenCalledTimes(1);
    expect(shrink).toHaveBeenCalledTimes(1);
    expect(store.saved.get(ID)?.type).toBe('image/jpeg');
  });
  it('treats a missing cover or any failure as "no thumbnail", never as an error', async () => {
    const store = memoryStore();
    const shelf = new CoverShelf(store, async () => { throw new Error('decode'); });
    expect(await shelf.remember(ID, async () => null)).toBe(false);
    expect(await shelf.remember(ID, async () => { throw new Error('destroyed'); })).toBe(false);
    expect(await shelf.remember(ID, async () => new Blob(['x']))).toBe(false);
    const big = new CoverShelf(store, async () => jpeg(MAX_THUMBNAIL_BYTES + 1));
    expect(await big.remember(ID, async () => new Blob(['x']))).toBe(false);
    const broken = new CoverShelf({ read: async () => { throw new Error('io'); }, write: async () => {} }, async () => jpeg());
    expect(await broken.remember(ID, async () => new Blob(['x']))).toBe(false);
    expect(await broken.url(ID)).toBeNull();
    expect(store.saved.size).toBe(0);
  });
  it('hands out one object URL per book, replaces it after a new thumbnail, and revokes all on dispose', async () => {
    stubUrls();
    const store = memoryStore();
    const shelf = new CoverShelf(store, async () => jpeg());
    expect(await shelf.url(ID)).toBeNull();
    store.saved.set(ID, jpeg());
    // A miss is remembered until a thumbnail is made on this device.
    expect(await shelf.url(ID)).toBeNull();
    store.saved.delete(ID);
    await shelf.remember(ID, async () => new Blob(['x']));
    const first = await shelf.url(ID);
    expect(first).toBe('blob:cover-1');
    expect(await shelf.url(ID)).toBe(first);
    shelf.dispose();
    expect(revoked).toEqual(['blob:cover-1']);
  });
});

describe('listedThumbnail', () => {
  const cover = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it('shrinks the cover found in a listed file and answers the wire form', async () => {
    const shrink = vi.fn(async (source: Blob) => (source.type === 'image/png' ? jpeg() : null));
    await expect(listedThumbnail(shrink)(cover, 'image/png')).resolves.toEqual(await encodeThumbnail(jpeg()));
  });

  it('answers null when there is no usable thumbnail', async () => {
    await expect(listedThumbnail(async () => null)(cover, 'image/png')).resolves.toBeNull();
    await expect(listedThumbnail(async () => jpeg(MAX_THUMBNAIL_BYTES + 1))(cover, 'image/png')).resolves.toBeNull();
    await expect(listedThumbnail(async () => new Blob(['x'], { type: 'image/gif' }))(cover, 'image/png')).resolves.toBeNull();
  });
});
