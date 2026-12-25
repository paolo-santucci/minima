// SPDX-License-Identifier: MPL-2.0
/** Bytes as standard base64, for the native commands that take a file inside a JSON message. */
export function toBase64(bytes: Uint8Array): string {
  // Divisible by three, so independently encoded pieces can be concatenated.
  const chunkSize = 24 * 1024;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize))));
  }
  return parts.join('');
}
