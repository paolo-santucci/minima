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

/** Why one file of a selection was not added. `failed` is an unexpected failure, such as the store's. */
export type ImportFailureCause =
  | Extract<ImportOutcome, { kind: 'refused' | 'unavailable' }>
  | { kind: 'failed'; error: unknown };
export interface ImportFailure { filename: string; cause: ImportFailureCause }

/** What became of a selection. `duplicates` counts the files the library already held. */
export interface ImportReport { added: number; duplicates: number; failures: ImportFailure[] }

type CoverSource = () => Promise<Blob | null>;

export interface ImportPorts {
  /** Parses the file; rejection means `unreadable-epub`. The caller owns `destroy()`. */
  open(file: File): Promise<{ title: string; author: string; cover: CoverSource; destroy(): void }>;
  /** `NotReadableError` or `NotFoundError` means `file-unreadable`. */
  read(file: File): Promise<ArrayBuffer>;
  fingerprint(bytes: ArrayBuffer): Promise<string>;
  /** `LibraryService.importLocal`. */
  store(record: BookRecord): Promise<'imported' | 'duplicate'>;
  /** Makes the library thumbnail of a stored book that has none. Never rejects: a book needs no cover. */
  keepCover(id: string, cover: CoverSource): Promise<void>;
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
    await ports.keepCover(book.id, publication.cover);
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

/** The outcome of one file, with an unexpected failure as a value, so it cannot stop the files after it. */
async function settledImport(file: File, ports: ImportPorts): Promise<ImportOutcome | { kind: 'failed'; error: unknown }> {
  try { return await importSelection(file, ports); }
  catch (error) { return { kind: 'failed', error }; }
}

/**
 * Imports the selected files one at a time, so only one book is ever in memory.
 * `progress` gets the 1-based position of the file about to be read. Never rejects.
 */
export async function importFiles(
  files: readonly File[],
  ports: ImportPorts,
  progress: (position: number, total: number) => void,
): Promise<ImportReport> {
  const report: ImportReport = { added: 0, duplicates: 0, failures: [] };
  for (const [index, file] of files.entries()) {
    progress(index + 1, files.length);
    const outcome = await settledImport(file, ports);
    switch (outcome.kind) {
      case 'imported': report.added += 1; break;
      case 'duplicate': report.duplicates += 1; break;
      case 'cancelled': break;
      default: report.failures.push({ filename: file.name, cause: outcome });
    }
  }
  return report;
}
