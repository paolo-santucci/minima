// SPDX-License-Identifier: MPL-2.0
/**
 * Reads an EPUB's ZIP index from byte ranges instead of the whole file
 * (spec LIB-009): the end-of-central-directory record, the central directory,
 * and single entries. Pure over byte arrays; the caller performs the ranged
 * reads. Every number comes from an untrusted file, so each is bounded and a
 * violation throws before more bytes are requested. ZIP64 is not supported:
 * an EPUB is limited to 50 MiB.
 */
import { Inflate } from 'fflate';
import { validateEntries } from './epub-validation';

export const ZIP_TAIL_BYTES = 64 * 1024;
export const MAX_CENTRAL_DIRECTORY_BYTES = 2 * 1024 * 1024;
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN = 22;
const CENTRAL_FIXED = 46;
const LOCAL_FIXED = 30;
const MAX_ENTRIES = 5000;
/** Compressed bytes pushed to the inflater at once: bounds how much one push can expand. */
const INFLATE_SLICE_BYTES = 1024;

export interface CentralDirectoryLocation {
  offset: number;
  size: number;
  entries: number;
}

export interface ZipEntry {
  filename: string;
  /** 0 stored, 8 deflate; any other method is unsupported. */
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  encrypted: boolean;
  /** Offset of the entry's local header from the start of the file. */
  localOffset: number;
}

/**
 * Finds the central directory from the last bytes of the file.
 *
 * @param tail the final bytes (up to {@link ZIP_TAIL_BYTES}) of the file
 * @param fileSize the whole file size, from the provider's metadata
 * @throws Error when no valid end record exists or the directory is out of bounds
 */
export function locateCentralDirectory(tail: Uint8Array, fileSize: number): CentralDirectoryLocation {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  // Scan backwards: the record may be followed by a comment of up to 65,535 bytes, and the
  // comment length must account for exactly the remaining bytes, so a signature inside a
  // comment is not mistaken for the record.
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (view.getUint32(i, true) !== EOCD_SIGNATURE) continue;
    if (i + EOCD_MIN + view.getUint16(i + 20, true) !== tail.length) continue;
    const entries = view.getUint16(i + 10, true);
    const size = view.getUint32(i + 12, true);
    const offset = view.getUint32(i + 16, true);
    if (entries === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new Error('ZIP64 is not supported');
    if (entries > MAX_ENTRIES) throw new Error('Too many ZIP entries');
    if (size > MAX_CENTRAL_DIRECTORY_BYTES) throw new Error('ZIP central directory is too large');
    if (offset + size > fileSize) throw new Error('ZIP central directory is out of bounds');
    return { offset, size, entries };
  }
  throw new Error('Not a ZIP file');
}

/**
 * Parses the central directory and applies the EPUB preflight that the index
 * allows (entry count, declared sizes, path rules, protection markers).
 *
 * @throws Error on malformed data or a failed preflight; the message is for logs, not the UI
 */
export function parseCentralDirectory(bytes: Uint8Array, expectedEntries: number): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < expectedEntries; n++) {
    if (at + CENTRAL_FIXED > bytes.length || view.getUint32(at, true) !== CENTRAL_SIGNATURE) throw new Error('Malformed ZIP central directory');
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const next = at + CENTRAL_FIXED + nameLength + extraLength + commentLength;
    if (next > bytes.length) throw new Error('Malformed ZIP central directory');
    const entry: ZipEntry = {
      filename: decoder.decode(bytes.subarray(at + CENTRAL_FIXED, at + CENTRAL_FIXED + nameLength)),
      method: view.getUint16(at + 10, true),
      encrypted: (view.getUint16(at + 8, true) & 1) === 1,
      compressedSize: view.getUint32(at + 20, true),
      uncompressedSize: view.getUint32(at + 24, true),
      localOffset: view.getUint32(at + 42, true),
    };
    if (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize) throw new Error('Malformed ZIP stored entry');
    entries.push(entry);
    at = next;
  }
  validateEntries(entries);
  return entries;
}

/** The first bytes of a local header; its name and extra lengths are only known once it is read. */
export const LOCAL_HEADER_PROBE_BYTES = LOCAL_FIXED;

/**
 * Where an entry's compressed bytes lie, from the first {@link LOCAL_HEADER_PROBE_BYTES}
 * bytes of its local header.
 *
 * @throws Error when the header is not a local header
 */
export function entryDataRange(entry: ZipEntry, header: Uint8Array): { offset: number; length: number } {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (header.length < LOCAL_FIXED || view.getUint32(0, true) !== LOCAL_SIGNATURE) throw new Error('Malformed ZIP local header');
  const offset = entry.localOffset + LOCAL_FIXED + view.getUint16(26, true) + view.getUint16(28, true);
  return { offset, length: entry.compressedSize };
}

/**
 * Returns an entry's content, refusing anything larger than maxBytes.
 *
 * @param data exactly the compressed bytes located by {@link entryDataRange}
 * @throws Error for an unsupported method, an oversized entry or a size mismatch
 */
export function readEntry(entry: ZipEntry, data: Uint8Array, maxBytes: number): Uint8Array {
  if (entry.uncompressedSize > maxBytes) throw new Error('ZIP entry exceeds the size bound');
  if (data.length !== entry.compressedSize) throw new Error('ZIP entry data has the wrong length');
  if (entry.method === 0) {
    // A stored entry is its own bytes: the two sizes can only differ in a forged header.
    if (entry.compressedSize !== entry.uncompressedSize) throw new Error('Malformed ZIP stored entry');
    return data;
  }
  if (entry.method !== 8) throw new Error('Unsupported ZIP compression method');
  // Stream the inflation and stop at the first byte past the declared size, so a bomb never
  // grows beyond what the header promised (and the header is already bounded by maxBytes).
  const out = new Uint8Array(entry.uncompressedSize);
  let written = 0;
  const inflater = new Inflate((chunk) => {
    if (written + chunk.length > out.length) throw new Error('ZIP entry inflates beyond its declared size');
    out.set(chunk, written);
    written += chunk.length;
  });
  // Feed small slices: one push of a whole bomb would expand into memory before the size check
  // above could run, so each slice's output (bounded by the deflate ratio) is checked in turn.
  let at = 0;
  do {
    const end = Math.min(at + INFLATE_SLICE_BYTES, data.length);
    inflater.push(data.subarray(at, end), end === data.length);
    at = end;
  } while (at < data.length);
  if (written !== out.length) throw new Error('ZIP entry size does not match its header');
  return out;
}
