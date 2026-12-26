// SPDX-License-Identifier: MPL-2.0
/**
 * Rewrites opaque RGBA icons as RGB, in place. App Store Connect refuses an app
 * whose large icon has an alpha channel, even an opaque one, and `tauri icon`
 * always writes one. Called by .github/workflows/store-release.yml.
 *
 *   node scripts/opaque-png.mjs <icon.png>...
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const RGB = 2;
const RGBA = 6;
/** The least alpha of an opaque pixel: resizing an opaque image rounds some to 254. */
const OPAQUE = 254;

function chunksOf(png) {
  const chunks = [];
  for (let at = SIGNATURE.length; at < png.length; ) {
    const length = png.readUInt32BE(at);
    chunks.push({ type: png.toString('latin1', at + 4, at + 8), data: png.subarray(at + 8, at + 8 + length) });
    at += length + 12;
  }
  return chunks;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function paeth(left, up, corner) {
  const [toLeft, toUp, toCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}

/** What each PNG filter type subtracted from a byte, given its neighbours. */
const PREDICTORS = [
  () => 0,
  (left) => left,
  (left, up) => up,
  (left, up) => (left + up) >> 1,
  paeth,
];

/** Undoes the filters: the pixels alone, without the filter byte of each row. */
function unfilter(rows, stride, height, pixelSize) {
  const pixels = Buffer.alloc(stride * height);
  const at = (x, y) => (x < 0 || y < 0 ? 0 : pixels[y * stride + x]);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const predict = PREDICTORS[rows[row]];
    for (let x = 0; x < stride; x++) {
      pixels[y * stride + x] =
        rows[row + 1 + x] + predict(at(x - pixelSize, y), at(x, y - 1), at(x - pixelSize, y - 1));
    }
  }
  return pixels;
}

/**
 * Returns the same image without its alpha channel.
 *
 * @throws when a pixel is transparent, because its colour would change, or when
 * the image is not the 8-bit RGBA that `tauri icon` writes.
 */
export function withoutAlpha(png) {
  const chunks = chunksOf(png);
  const header = Buffer.from(chunks[0].data);
  const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)];
  const [depth, colour, , , interlaced] = header.subarray(8);
  if (depth !== 8 || colour !== RGBA || interlaced) throw new Error('not an 8-bit RGBA image');

  const data = Buffer.concat(chunks.filter(({ type }) => type === 'IDAT').map((part) => part.data));
  const rgba = unfilter(inflateSync(data), width * 4, height, 4);

  const rows = Buffer.alloc((width * 3 + 1) * height); // Filter type 0 on every row.
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (rgba[pixel * 4 + 3] < OPAQUE) throw new Error('a pixel is transparent');
    const row = Math.floor(pixel / width);
    rgba.copy(rows, pixel * 3 + row + 1, pixel * 4, pixel * 4 + 3);
  }

  header[9] = RGB;
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  for (const file of process.argv.slice(2)) {
    try {
      writeFileSync(file, withoutAlpha(readFileSync(file)));
    } catch (cause) {
      throw new Error(`${file}: ${cause.message}`, { cause });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
