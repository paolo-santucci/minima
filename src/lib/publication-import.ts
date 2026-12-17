/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, BookRecord } from './model';

/** Codes the native `import_local_publication` command can refuse with. */
export const NATIVE_IMPORT_CODES = [
  'too-large', 'invalid-encoding', 'invalid-metadata', 'identity-mismatch',
  'malformed', 'protected', 'unsafe-path', 'limits', 'not-epub', 'removed',
] as const;
export type NativeImportCode = (typeof NATIVE_IMPORT_CODES)[number];

export type ImportRefusal = NativeImportCode | 'unreadable-epub';

export type ImportOutcome =
  | { kind: 'imported'; book: BookMetadata }
  | { kind: 'duplicate'; book: BookMetadata }
  | { kind: 'cancelled' }
  | { kind: 'refused'; reason: ImportRefusal }
  | { kind: 'unavailable'; reason: 'file-unreadable' | 'storage-unavailable' };

/** A refusal reported by native preflight; carries a code only, never file content or paths. */
export class PublicationImportFailure extends Error {
  constructor(readonly code: NativeImportCode) {
    super('Publication import refused: ' + code);
    this.name = 'PublicationImportFailure';
  }
}

export interface ImportPorts {
  /** Parses the file; rejection means `unreadable-epub`. The caller owns `destroy()`. */
  open(file: File): Promise<{ title: string; author: string; destroy(): void }>;
  /** `NotReadableError` or `NotFoundError` means `file-unreadable`. */
  read(file: File): Promise<ArrayBuffer>;
  fingerprint(bytes: ArrayBuffer): Promise<string>;
  /** `LibraryService.importLocal`. */
  store(record: BookRecord): Promise<'imported' | 'duplicate'>;
}

const UNREADABLE_FILE_ERRORS = new Set(['NotReadableError', 'NotFoundError']);

function isUnreadableFile(error: unknown): boolean {
  return error instanceof Error && UNREADABLE_FILE_ERRORS.has(error.name);
}

/**
 * Imports one user-selected file. `null` is the cancel path. Resolves to a
 * typed outcome for every expected refusal; rejects only for unexpected
 * failures (including the sanitized native `storage-error`), which are never
 * retried. The parsed publication is destroyed here, on every path.
 */
export async function importSelection(
  selection: File | null,
  ports: ImportPorts,
): Promise<ImportOutcome> {
  if (selection === null) return { kind: 'cancelled' };

  let publication: Awaited<ReturnType<ImportPorts['open']>>;
  try {
    publication = await ports.open(selection);
  } catch {
    return { kind: 'refused', reason: 'unreadable-epub' };
  }

  try {
    const data = await ports.read(selection).catch((error: unknown) => {
      if (isUnreadableFile(error)) return null;
      throw error;
    });
    if (data === null) return { kind: 'unavailable', reason: 'file-unreadable' };

    const book: BookMetadata = {
      id: await ports.fingerprint(data),
      title: publication.title,
      author: publication.author,
      filename: selection.name,
    };
    const status = await ports.store({ ...book, data });
    return { kind: status, book };
  } catch (error) {
    if (error instanceof PublicationImportFailure) {
      return { kind: 'refused', reason: error.code };
    }
    throw error;
  } finally {
    publication.destroy();
  }
}
