// SPDX-License-Identifier: MPL-2.0
import { deflateSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ largestChunk: 0 }));
vi.mock('fflate', async (importOriginal) => {
  const original = await importOriginal<typeof import('fflate')>();
  class Watched extends original.Inflate {
    constructor(callback: (chunk: Uint8Array, final: boolean) => void) {
      super((chunk, final) => {
        seen.largestChunk = Math.max(seen.largestChunk, chunk.length);
        callback(chunk, final);
      });
    }
  }
  return { ...original, Inflate: Watched };
});

import { readEntry, type ZipEntry } from './zip-index';

describe('inflating a decompression bomb', () => {
  it('stops at the first oversize chunk instead of expanding the whole stream first', () => {
    const bomb = deflateSync(new Uint8Array(32 * 1024 * 1024));
    const entry: ZipEntry = {
      filename: 'a.xml', method: 8, compressedSize: bomb.length, uncompressedSize: 100, encrypted: false, localOffset: 0,
    };
    expect(() => readEntry(entry, bomb, 1 << 20)).toThrow('beyond its declared size');
    // One 1 KiB slice of a deflate stream cannot expand past about 1 MiB; the whole stream is 32 MiB.
    expect(seen.largestChunk).toBeLessThan(2 * 1024 * 1024);
  });
});
