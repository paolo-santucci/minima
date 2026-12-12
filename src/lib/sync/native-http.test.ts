/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { decodeBinary, encodeBinary } from './native-http';

describe('native binary IPC codec', () => {
  it('round trips arbitrary binary data across chunk boundaries', () => {
    const bytes = Uint8Array.from({length: 50001}, (_, i) => i % 256);
    expect(new Uint8Array(decodeBinary(encodeBinary(bytes.buffer)))).toEqual(bytes);
    expect(encodeBinary(new Uint8Array([0,255,128]).buffer)).toBe('AP+A');
  });

  it('supports empty provider responses and rejects empty uploads or malformed data', () => {
    expect(decodeBinary('').byteLength).toBe(0);
    expect(() => encodeBinary(new ArrayBuffer(0))).toThrow();
    expect(() => decodeBinary('!===')).toThrow();
    expect(() => decodeBinary('A')).toThrow();
  });
});
