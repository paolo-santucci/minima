/* SPDX-License-Identifier: MPL-2.0 */
//
// The icons App Store Connect accepts have no alpha channel. The images here are
// built by hand, one row for each PNG filter; the workflow runs the script on
// the real icons.
import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

import { withoutAlpha } from './opaque-png.mjs';

function png({ width, height, colour = 6, rows }) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const numbers = Buffer.alloc(8);
    numbers.writeUInt32BE(data.length, 0);
    numbers.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([numbers.subarray(0, 4), body, numbers.subarray(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, colour], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('the colours stay and the alpha channel goes, whatever the filter of the row', () => {
  // Every row holds the pixels (10, 20, 30) and (13, 24, 35), all opaque.
  const image = png({
    width: 2,
    height: 5,
    rows: [
      [0, 10, 20, 30, 255, 13, 24, 35, 255], // none
      [1, 10, 20, 30, 255, 3, 4, 5, 0], // minus the left pixel
      [2, 0, 0, 0, 0, 0, 0, 0, 0], // minus the pixel above
      [3, 5, 10, 15, 128, 2, 2, 3, 0], // minus their mean
      [4, 0, 0, 0, 0, 0, 0, 0, 0], // minus Paeth's choice
    ].flat(),
  });
  const result = withoutAlpha(image);
  assert.equal(result[25], 2, 'the colour type is RGB');
  const size = result.readUInt32BE(33);
  const pixels = inflateSync(result.subarray(41, 41 + size));
  assert.deepEqual([...pixels], Array(5).fill([0, 10, 20, 30, 13, 24, 35]).flat());
});

test('a transparent pixel is refused, not painted', () => {
  assert.throws(() => withoutAlpha(png({ width: 1, height: 1, rows: [0, 1, 2, 3, 253] })), /transparent/);
  assert.doesNotThrow(() => withoutAlpha(png({ width: 1, height: 1, rows: [0, 1, 2, 3, 254] })), 'rounding');
});

test('another kind of image is refused', () => {
  assert.throws(() => withoutAlpha(png({ width: 1, height: 1, colour: 2, rows: [0, 1, 2, 3] })), /not an 8-bit RGBA/);
});
