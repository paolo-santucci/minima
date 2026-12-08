/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { BookMetadata } from './model';
import { metadataOf, type NativeLibrary } from './library-repository';

async function encode(data: Blob | ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  // Divisible by three, so independently encoded pieces can be concatenated.
  const chunkSize = 24 * 1024;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize))));
  }
  return parts.join('');
}
export function nativeLibrary(): NativeLibrary | undefined {
  if (!isTauri()) return undefined;
  return {
    list: () => invoke<BookMetadata[]>('list_library'),
    read: id => invoke<ArrayBuffer>('read_publication', { id }),
    importIfMissing: async book => {
      await invoke<void>('import_publication', { book: metadataOf(book), encoded: await encode(book.data) });
    },
  };
}
