/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Immutable publication objects. The protocol invariant is that a book is published only after its
 * object is verified as available. With a `held` port there is one standing exception, B (no
 * reachable copy): a book whose content this device does not hold is published without its object,
 * so it never blocks highlights, progress or other books.
 */
import type { BookMetadata, BookRecord } from '../model';
import { validateEpub } from '../epub-validation';
import type { CycleControl, PreparationOutcome } from './engine';
import { heads, type Journal } from './journal';

export const MAX_PUBLICATION_BYTES = 50 * 1024 * 1024;

const PREPARATION_FAILURE_MESSAGE = 'Publication preparation failed; the journal was not published.';

/** Sanitized, classified preparation failure: the journal must not be published.
 *  `verifiedObjects` counts only the newly referenced objects fully verified before
 *  the failure, so an owner can report incomplete content progress without leaking
 *  object identifiers or provider text. A native transport code is preserved when
 *  the underlying failure already carried one; otherwise `preparation-failed` is
 *  reported. */
export class PreparationError extends Error {
  readonly scope = 'new-references-only' as const;
  constructor(readonly verifiedObjects: number, readonly code: string = 'preparation-failed') {
    super(PREPARATION_FAILURE_MESSAGE);
    this.name = 'PreparationError';
  }
}

/** Runs one bounded object operation. Cancellation is thrown by
 *  `control.checkpoint`, never by the operation itself, so a sentinel is never
 *  caught here. Any other failure becomes a classified, sanitized error that
 *  keeps a known transport code but drops the raw message. The native boundary
 *  owns code validation; this path preserves only a code it already receives. */
async function prepareOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof PreparationError) throw error;
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    throw new PreparationError(0, typeof code === 'string' ? code : undefined);
  }
}

export function publicationObjectName(id: string): string {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid publication fingerprint');
  return 'minima-book-v1-' + id + '.epub';
}

export interface LocalPublicationSource {
  read(id: string): Promise<ArrayBuffer | Blob>;
}
export interface PublicationObjects {
  read(id: string): Promise<ArrayBuffer | null>;
  /** Must be create-only; false means an object already exists at this identity. */
  create(id: string, bytes: ArrayBuffer): Promise<boolean>;
}

export async function verifyPublication(id: string, bytes: ArrayBuffer): Promise<void> {
  const name = publicationObjectName(id);
  if (!bytes.byteLength || bytes.byteLength > MAX_PUBLICATION_BYTES) throw new Error('Invalid publication size');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (actual !== id) throw new Error('Publication fingerprint mismatch');
  // Same conservative DRM and ZIP preflight as the local reader.
  await validateEpub(new File([bytes], name, {type:'application/epub+zip'}));
}

/** Every live book identity: one with a head that is not a tombstone. */
function liveBookIds(journal: Journal): Set<string> {
  const books = new Set<string>();
  for (const versions of heads(journal).values()) {
    for (const operation of versions) {
      if (operation.kind === 'book' && operation.value !== null) books.add(operation.bookId);
    }
  }
  return books;
}

/** Preparation evidence plus the newly live books published without an object, counted only when non-zero. */
export interface PublicationOutcome extends PreparationOutcome {
  /** Exception B. */
  unreachable?: number;
}

/**
 * Immutable content transfer. Does not write to the reader database or resolve metadata conflicts.
 */
export class PublicationTransfer {
  /**
   * `held` answers which book ids have their content on this device (it rejects on a storage
   * failure). Without it every newly live book is uploaded.
   */
  constructor(
    private local: LocalPublicationSource,
    private remote: PublicationObjects,
    private held?: () => Promise<ReadonlySet<string>>,
  ) {}

  /** Verify and create one immutable object, checking the injected control before
   *  and after every awaited transfer and verification step. Local staged bytes keep
   *  the existing identity/size/rights validation errors; a remote competing object
   *  or a failed transfer is classified as a sanitized preparation failure. */
  async ensureRemote(id: string, control?: CycleControl): Promise<void> {
    publicationObjectName(id);
    control?.checkpoint();
    const data = await prepareOperation(() => this.local.read(id));
    control?.checkpoint();
    const bytes = data instanceof Blob ? await prepareOperation(() => data.arrayBuffer()) : data;
    control?.checkpoint();
    await verifyPublication(id, bytes);
    control?.checkpoint();
    const created = await prepareOperation(() => this.remote.create(id, bytes));
    control?.checkpoint();
    if (created) return;
    // A competing upload or earlier interrupted attempt may have created the object.
    // Never overwrite, even if its content is corrupt.
    control?.checkpoint();
    const existing = await prepareOperation(() => this.remote.read(id));
    control?.checkpoint();
    if (existing === null) throw new PreparationError(0);
    await prepareOperation(() => verifyPublication(id, existing));
    control?.checkpoint();
  }

  /** Only newly live book identities need preparation before publishing a journal.
   * Existing remote references are assumed to obey the protocol invariant; a later
   * download still verifies their bytes. Tombstones never delete remote objects.
   * The returned count covers only the references this call verified, so a
   * no-reference run is vacuous rather than proof that all content is available.
   * With a `held` port, exception B applies, and a failed upload or held-content read stops
   * publication. */
  async beforePublish(remote: Journal, merged: Journal, control?: CycleControl): Promise<PublicationOutcome> {
    const known = liveBookIds(remote);
    const added = [...liveBookIds(merged)].filter(id => !known.has(id));
    const outcome: PublicationOutcome = { verifiedObjects: 0, scope: 'new-references-only' };
    const { held } = this;
    const heldIds = held && added.length ? await prepareOperation(held) : undefined;
    control?.checkpoint();
    for (const id of added) {
      if (heldIds && !heldIds.has(id)) {
        outcome.unreachable = (outcome.unreachable ?? 0) + 1;
        continue;
      }
      try {
        await this.ensureRemote(id, control);
      } catch (error) {
        // Re-throw the caller's cancellation sentinel or an existing validation
        // error unchanged; only a classified preparation failure gains the
        // aggregate count of references verified before this one.
        if (!(error instanceof PreparationError)) throw error;
        throw new PreparationError(outcome.verifiedObjects, error.code);
      }
      outcome.verifiedObjects += 1;
    }
    return outcome;
  }

  async download(book: BookMetadata): Promise<BookRecord> {
    publicationObjectName(book.id);
    const bytes = await this.remote.read(book.id);
    if (bytes === null) throw new Error('Remote publication missing');
    await verifyPublication(book.id, bytes);
    // Materialization is a separate transaction; don't call the normal local import
    // path here, since it would generate a new local operation for a remote book.
    return {...book, data:bytes};
  }
}
