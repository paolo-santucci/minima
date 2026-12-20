/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Immutable publication objects. The protocol invariant is that a book is published only after its
 * object is verified as available. With a {@link PublicationPolicy} there are two standing exceptions:
 * - A (listed source): a held book whose source file is listed is published without a minima copy;
 * - B (no reachable copy): a book whose content this device does not hold is published without its
 *   object, so it never blocks highlights, progress or other books.
 * A held book is also published without its object, for this time only, when its source presence is
 * unknown or when its sources are absent and the synchronization has spent its copy bound.
 */
import type { BookMetadata, BookRecord } from '../model';
import { validateEpub } from '../epub-validation';
import type { CycleControl, PreparationOutcome } from './engine';
import { heads, type Journal } from './journal';
import type { RemoteFileKey } from './remote-library';
import type { PublicationPolicy } from './source-presence';

export const MAX_PUBLICATION_BYTES = 50 * 1024 * 1024;

/** The most source-backed books whose copy one synchronization uploads (spec EC-32, OQ-03). */
export const MAX_SOURCE_COPIES_PER_SYNC = 50;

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

/** The most sources one book may be classified by; conflicting heads can hold more together. */
const MAX_CLASSIFIED_SOURCES = 16;

/** Every live book identity with the sources recorded by any of its current heads. */
export function liveBookSources(journal: Journal): Map<string, RemoteFileKey[]> {
  const books = new Map<string, Map<string, RemoteFileKey>>();
  for (const versions of heads(journal).values()) {
    for (const operation of versions) {
      if (operation.kind !== 'book' || operation.value === null) continue;
      const sources = books.get(operation.bookId) ?? new Map<string, RemoteFileKey>();
      for (const { path, revision } of operation.value.sources ?? []) sources.set(path + '\0' + revision, { path, revision });
      books.set(operation.bookId, sources);
    }
  }
  return new Map(Array.from(books, ([id, sources]) => [id, [...sources.values()].slice(0, MAX_CLASSIFIED_SOURCES)]));
}

/** Preparation evidence plus the newly live books published without an object, counted only when non-zero. */
export interface PublicationOutcome extends PreparationOutcome {
  /** Exception A. */
  sourceBacked?: number;
  /** Exception B. */
  unreachable?: number;
  /** Held, but left without a copy this time: source presence unknown, or over the copy bound. */
  deferred?: number;
}

/**
 * Immutable content transfer. Does not write to the reader database or resolve metadata conflicts.
 * One instance serves one synchronization: its copy bound is never reset.
 */
export class PublicationTransfer {
  private readonly admittedCopies = new Set<string>();

  /** Without a policy every newly live book is uploaded. */
  constructor(private local: LocalPublicationSource, private remote: PublicationObjects, private policy?: PublicationPolicy) {}

  /**
   * Reserves this source-backed book's place within the copy bound, shared by the publication
   * policy and the source fallback. A book keeps its place, so a retried publication admits the
   * same books. Books without sources are not subject to the bound and never ask.
   */
  admitCopy(id: string): boolean {
    if (this.admittedCopies.has(id)) return true;
    if (this.admittedCopies.size >= MAX_SOURCE_COPIES_PER_SYNC) return false;
    this.admittedCopies.add(id);
    return true;
  }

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
   * With a policy, the module's exceptions apply and a verified upload is also
   * confirmed; a failed upload, confirmation or held-content read stops publication.
   * Source-backed books are admitted to the copy bound in id order. */
  async beforePublish(remote: Journal, merged: Journal, control?: CycleControl): Promise<PublicationOutcome> {
    const known = liveBookSources(remote);
    const added = [...liveBookSources(merged)].filter(([id]) => !known.has(id));
    const outcome: PublicationOutcome = { verifiedObjects: 0, scope: 'new-references-only' };
    const policy = this.policy;
    let held: ReadonlySet<string> | undefined;
    let matches: Awaited<ReturnType<PublicationPolicy['classify']>> | undefined;
    if (policy && added.length) {
      held = await prepareOperation(() => policy.held());
      control?.checkpoint();
      const sourced = added.filter(([id, sources]) => held?.has(id) && sources.length)
        .map(([bookId, sources]) => ({ bookId, sources }));
      if (sourced.length) matches = await prepareOperation(() => policy.classify(sourced));
      control?.checkpoint();
    }
    // Admitted by id, so which books fit does not depend on the order of the journal heads.
    const admitted = new Set(added
      .filter(([id, sources]) => sources.length && matches?.get(id)?.presence === 'absent')
      .map(([id]) => id)
      .sort()
      .filter(id => this.admitCopy(id)));
    for (const [id, sources] of added) {
      if (held && !held.has(id)) {
        outcome.unreachable = (outcome.unreachable ?? 0) + 1;
        continue;
      }
      // No sources means nothing else can back the book; a missing answer counts as unknown.
      const presence = policy && sources.length ? matches?.get(id)?.presence ?? 'unknown' : 'absent';
      if (presence === 'listed') {
        outcome.sourceBacked = (outcome.sourceBacked ?? 0) + 1;
        continue;
      }
      const overBound = policy !== undefined && sources.length > 0 && !admitted.has(id);
      if (presence === 'unknown' || overBound) {
        outcome.deferred = (outcome.deferred ?? 0) + 1;
        continue;
      }
      try {
        await this.ensureRemote(id, control);
        if (policy) {
          await prepareOperation(() => policy.confirm(id));
          control?.checkpoint();
        }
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
