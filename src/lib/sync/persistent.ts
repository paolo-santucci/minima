/* SPDX-License-Identifier: MPL-2.0 */
import { planBookConflict, type BookConflictPlan, type BookConflictSelection } from './book-conflict';
import type { CatalogDownloadSelection } from './catalog-availability';
import { emptyState, type BookMetadata, type ReadingState } from '../model';
import type { CycleControl, JournalRepository } from './engine';
import {
  planPublicationProjection,
  projectBook,
  type BookProjection,
  type PublicationProjectionBody,
  type PublicationProjectionPlan,
} from './book-materialization';
import type { Expected, Guard, Outcome, PublicationResult } from './materialization-contract';
import { remoteCatalog, type RemoteCatalogEntry } from './remote-catalog';
import { finishedOf, storedFraction } from '../reading-marks';
import { verifyPublication } from './publications';
import { projectHighlights, type HighlightProjection } from './materialization';
import { appendChange, bookMetadataOf, decodeJournal, emptyJournal, encodeJournal, entityKey, heads, mergeJournals, normalizeChange, withBookDefaults, type BookValue, type Change, type Journal, type Operation } from './journal';

export interface PendingSnapshot {
  sequence: number;
  kind: 'book' | 'state';
  bookId: string;
  payload: string;
  capturedAt: string;
}
export interface StorageSnapshot {
  revision: number;
  document: string | null;
  pending: PendingSnapshot | null;
}
/** Revision, expected-row guard shared by persistent combined publication calls. */
export type PublicationGuard = Pick<Guard, 'bookId' | 'revision' | 'expected'>;
/** Guarded combined-publication write at the storage boundary. */
export interface PublicationStorageRequest extends PublicationGuard {
  projection: PublicationProjectionBody;
  /** Next local document carrying only the plan's observed-version updates. */
  document: string;
}
/** Deferred reasons a persistent storage guard can report without writing. */
export type PublicationDeferredReason =
  | 'stale-revision'
  | 'local-divergence'
  | 'pending-capture'
  | 'contention';
/** Closed result of one guarded storage attempt; failures commit nothing. */
export type PublicationCommitResult =
  | { kind: 'applied'; revision: number }
  | { kind: 'deferred'; reason: PublicationDeferredReason };
/** What a confirmation states, plus what {@link PersistentJournalRepository.clearHighlights}
 * submits. Valid only for the revision and state it was planned against. */
export interface HighlightClearPlan {
  readonly bookId: string;
  readonly highlights: number;
  readonly notes: number;
  readonly revision: number;
  /** Local state the counts were taken from; null when this device has none for the book. */
  readonly expected: ReadingState | null;
  /** Stored local document plus exactly the listed tombstones, observed by this device. */
  readonly document: string;
  readonly tombstones: readonly string[];
}
/** `clear_book_highlights` request: empty the highlights of `expected` and store
 * `document` in one transaction, under the mutation lease `leaseId`. */
export type HighlightClearRequest = Pick<HighlightClearPlan, 'bookId' | 'revision' | 'expected' | 'document' | 'tombstones'> & {
  readonly leaseId: string;
};
/** Closed reply; a deferred clear wrote nothing. */
export type HighlightClearReply =
  | { outcome: 'applied'; revision: number }
  | { outcome: 'deferred'; reason: 'stale-revision' | 'local-divergence' | 'contention' };
export interface SyncStorage {
  read(includePending: boolean): Promise<StorageSnapshot>;
  commit(revision: number, document: string, acknowledge?: number): Promise<boolean>;
  insertBook?(revision: number, document: string, next: BookMetadata, bytes: ArrayBuffer): Promise<boolean>;
  resolveBookConflict?(revision: number, document: string, expected: BookMetadata, next: BookMetadata, selectedId: string): Promise<boolean>;
  resolveRemoteBookConflict?(revision: number, document: string, bookId: string, candidateId: string, selectedId: string, choice: 'live' | 'deletion'): Promise<boolean>;
  applyBookMetadata?(revision: number, document: string, expected: BookMetadata, next: BookMetadata): Promise<boolean>;
  applyHighlights?(revision: number, document: string, expected: ReadingState | null, next: ReadingState): Promise<boolean>;
  /** Atomically compare and commit metadata, reading state and observations. */
  applyPublication?(request: PublicationStorageRequest): Promise<PublicationCommitResult>;
  clearHighlights?(request: HighlightClearRequest): Promise<HighlightClearReply>;
}
interface Document {
  version: 1;
  deviceId: string;
  journal: Journal;
  observed: Record<string,string>;
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fingerprint = /^[a-f0-9]{64}$/;
function encode(doc: Document): string {
  return JSON.stringify({...doc,journal: JSON.parse(encodeJournal(doc.journal))});
}
function decode(raw: string | null, createId: () => string): Document {
  if (raw === null) return {version:1,deviceId:createId(),journal:emptyJournal(),observed:{}};
  const doc = JSON.parse(raw) as Document;
  if (doc.version !== 1 || typeof doc.deviceId !== 'string' || !uuid.test(doc.deviceId) ||
      !doc.observed || typeof doc.observed !== 'object' || Array.isArray(doc.observed)) throw new Error('Invalid local sync document');
  doc.journal = decodeJournal(JSON.stringify(doc.journal));
  const ops = new Map(doc.journal.operations.map(op => [op.id,op]));
  for (const [key,id] of Object.entries(doc.observed)) {
    const op = ops.get(id);
    if (!op || entityKey(op) !== key) throw new Error('Invalid local observed version');
  }
  return doc;
}

/** Pure combined-publication planning over a stored snapshot.
 * Pending local captures defer; nothing is written or observed here. */
export function planPublicationSnapshot(
  snapshot: StorageSnapshot,
  bookId: string,
  expected: Expected,
  highlightHeads?: readonly { highlightId: string; operationId: string }[],
  createId: () => string = () => crypto.randomUUID(),
): { revision: number; plan: PublicationProjectionPlan } | null {
  if (snapshot.pending) return null;
  const doc = decode(snapshot.document, createId);
  return {
    revision: snapshot.revision,
    plan: planPublicationProjection({
      journal: doc.journal,
      bookId,
      revision: snapshot.revision,
      expected,
      observed: doc.observed,
      highlightHeads,
    }),
  };
}

function deferredPublicationResult(
  plan: PublicationProjectionPlan,
  reason: PublicationDeferredReason,
): PublicationResult {
  const outcome: Outcome = { kind: 'deferred', reason };
  return {
    bookId: plan.bookId,
    outcome,
    entities: plan.result.entities.map(entity => ({ entityKey: entity.entityKey, outcome })),
  };
}

function equalPayload(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const x = a as Record<string,unknown>, y = b as Record<string,unknown>;
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every(key => x[key] === y[key]);
}

function changesFor(pending: PendingSnapshot, doc: Document): Change[] {
  const { bookId } = pending;
  if (!fingerprint.test(bookId)) throw new Error('Invalid pending book identity');
  if (pending.kind === 'book') {
    const book = JSON.parse(pending.payload) as BookMetadata;
    if (book.id !== bookId) throw new Error('Pending book identity mismatch');
    return [{kind:'book',bookId,value:{title:book.title,author:book.author,filename:book.filename}}];
  }
  if (pending.kind !== 'state') throw new Error('Unknown pending snapshot kind');
  const state = JSON.parse(pending.payload) as ReadingState;
  if (state.id !== bookId || !Array.isArray(state.highlights)) throw new Error('Pending state identity mismatch');
  const ids = new Set(state.highlights.map(h => h.id));
  if (ids.size !== state.highlights.length) throw new Error('Duplicate local highlight');
  const changes: Change[] = state.highlights.map(h => ({kind:'highlight',bookId,highlightId:h.id,value:h}));
  const prefix = bookId + '/highlight/';
  for (const key of Object.keys(doc.observed)) {
    if (key.startsWith(prefix) && !ids.has(key.slice(prefix.length))) {
      changes.push({kind:'highlight',bookId,highlightId:key.slice(prefix.length),value:null});
    }
  }
  if (state.cfi !== null || doc.observed[bookId+'/progress/'+doc.deviceId]) {
    changes.push({kind:'progress',bookId,deviceId:doc.deviceId,value:{
      cfi:state.cfi,wordsPerMinute:state.wordsPerMinute,readAt:pending.capturedAt,
      // A malformed stored fraction is published as unknown rather than stalling capture.
      fraction:storedFraction(state.fraction) ?? null,
    }});
  }
  return changes;
}
function applyPending(doc: Document, pending: PendingSnapshot, createId: () => string): Document {
  const observed = {...doc.observed};
  const previous = new Map(doc.journal.operations.map(op => [op.id,op]));
  const operations: Operation[] = [];
  for (const captured of changesFor(pending,doc)) {
    const key = entityKey(captured);
    const parent = observed[key];
    const old = previous.get(parent);
    // The outbox stages only title, author and filename. A captured book keeps the catalog
    // enrichment of the version it was observed against, so an unchanged book is recognized
    // as such (no echo, no duplicate edit) and a local edit never erases remote metadata.
    // Until the outbox carries the enrichment, an edited title keeps its previous sort key,
    // but an edited author re-derives `authors` by the withBookDefaults rule, because a stale
    // array would name the previous author.
    const change: Change = captured.kind === 'book' && captured.value && old?.kind === 'book' && old.value
      ? {...captured,value:{...old.value,...captured.value,
          ...(captured.value.author !== old.value.author && {authors:withBookDefaults(captured.value).authors})}}
      : captured;
    if (old && change.kind === 'progress' && old.kind === 'progress' && old.value && change.value &&
        old.value.cfi === change.value.cfi && old.value.wordsPerMinute === change.value.wordsPerMinute &&
        // Fraction alone (layout jitter) adds no operation, except the first time it becomes known.
        (old.value.fraction != null || change.value.fraction == null)) continue;
    if (old && equalPayload(old.value,change.value)) continue;
    const id = createId();
    operations.push({...normalizeChange(change),id,parents:parent ? [parent] : []} as Operation);
    observed[key] = id;
  }
  return {...doc,observed,journal:mergeJournals(doc.journal,{version:2,operations})};
}

/** Local snapshot revisions and outbox acknowledgements commit in a single transaction.
 * Remote heads are never implicitly treated as versions observed by the reader. */
export class PersistentJournalRepository implements JournalRepository {
  constructor(private storage: SyncStorage, private createId: () => string = () => crypto.randomUUID()) {}

  async load(): Promise<Journal> {
    return decode((await this.storage.read(false)).document,this.createId).journal;
  }

  /** Device identity of the local sync document, which resume review marks as
   * the keep-local session. Read-only: an absent document yields an unpersisted
   * identity, which matches no journal progress. */
  async loadDeviceId(): Promise<string> {
    return decode((await this.storage.read(false)).document,this.createId).deviceId;
  }

  /** One revision of the journal with its complete observed-version map (book,
   * highlight and progress keys), which materialization planning compares
   * against. Read-only; `pending` reports uncaptured local work. */
  async loadObserved(): Promise<{
    revision: number; journal: Journal; observed: Readonly<Record<string,string>>; pending: boolean;
  }> {
    const snapshot = await this.storage.read(true);
    const {journal,observed} = decode(snapshot.document,this.createId);
    return {revision:snapshot.revision,journal,observed,pending:Boolean(snapshot.pending)};
  }

  async merge(incoming: Journal): Promise<Journal> {
    for (let attempt=0;attempt<8;attempt++) {
      const snapshot = await this.storage.read(false);
      const doc = decode(snapshot.document,this.createId);
      const next = {...doc,journal:mergeJournals(doc.journal,incoming)};
      const content = encode(next);
      if (content === snapshot.document || await this.storage.commit(snapshot.revision,content)) return next.journal;
    }
    throw new Error('Local sync contention; changes retained');
  }

  /** Author the book's `finished` entity; capture never does. Finishing supersedes every
   * current head. Unfinishing needs `basis`, the head ids the caller displayed, and
   * returns `stale` without writing when they changed, so an unseen concurrent finish
   * survives. `unchanged` writes nothing. Each revision conflict rechecks a fresh
   * document; after eight the call throws with nothing written. */
  async setFinished(bookId: string, finished: boolean, basis: readonly string[] | null, at: string):
    Promise<'applied' | 'unchanged' | 'stale'> {
    for (let attempt=0;attempt<8;attempt++) {
      const snapshot = await this.storage.read(false);
      const doc = decode(snapshot.document,this.createId);
      const current = finishedOf(doc.journal,bookId);
      if (!finished && (basis === null || [...basis].sort().join() !== current.heads.join())) return 'stale';
      if (finished === current.finished) return 'unchanged';
      const change: Change = {kind:'finished',bookId,value:finished ? {finishedAt:at} : null};
      const journal = appendChange(doc.journal,change,this.createId(),[...current.heads]);
      if (await this.storage.commit(snapshot.revision,encode({...doc,journal}))) return 'applied';
    }
    throw new Error('Local sync contention; finished mark not changed');
  }

  /** Record a book's new remote source on exactly the reviewed heads, in one
   * revision-checked journal append that stages no outbox entry. `unchanged` when every
   * head already records the change's sources. `stale` when the heads differ from
   * `parents`, the book is unknown or the revision moved: nothing is written and the
   * caller reviews again. The observed version advances only if this device had seen the
   * single parent. Throws on a change that records no source. */
  async appendBookSource(change: Extract<Change, { kind: 'book' }>, parents: string[]):
    Promise<'appended' | 'stale' | 'unchanged'> {
    const sources = change.value?.sources;
    if (!sources?.length) throw new Error('Book change records no source');
    const snapshot = await this.storage.read(false);
    const doc = decode(snapshot.document,this.createId);
    const key = entityKey(change);
    const current = heads(doc.journal).get(key) ?? [];
    if (!current.length) return 'stale';
    const recorded = current.every(head => head.kind === 'book' && sources.every(source =>
      head.value?.sources?.some(s => s.path === source.path && s.revision === source.revision)));
    if (recorded) return 'unchanged';
    if (current.map(op => op.id).sort().join() !== [...parents].sort().join()) return 'stale';
    const id = this.createId();
    const journal = appendChange(doc.journal,change,id,parents);
    const observed = parents.length === 1 && doc.observed[key] === parents[0]
      ? {...doc.observed,[key]:id}
      : doc.observed;
    return await this.storage.commit(snapshot.revision,encode({...doc,journal,observed})) ? 'appended' : 'stale';
  }

  /** Count and tombstone every highlight of the book this device knows of: the union by
   * id of the local ones and the live journal heads. Each key with a live head gets one
   * tombstone parented on all its heads; highlights never captured have none and vanish
   * with the payload, and highlights not yet received survive. Null when nothing is
   * known. Writes nothing, except to first store an absent or v1 journal as v2, which
   * the native clear requires. */
  async planHighlightClear(bookId: string, state: ReadingState | null): Promise<HighlightClearPlan | null> {
    if (!fingerprint.test(bookId)) throw new Error('Invalid publication fingerprint');
    if (state && state.id !== bookId) throw new Error('Reading state identity mismatch');
    let snapshot = await this.storage.read(false);
    if (snapshot.document === null || (JSON.parse(snapshot.document) as Document).journal.version !== 2) {
      await this.merge(emptyJournal());
      snapshot = await this.storage.read(false);
    }
    const doc = decode(snapshot.document,this.createId);
    const local = new Map(state?.highlights.map(h => [h.id,h]));
    const known = new Set(local.keys());
    const noted = new Set([...local.values()].filter(h => h.note).map(h => h.id));
    const observed = {...doc.observed};
    const tombstones: Operation[] = [];
    for (const [key,candidates] of heads(doc.journal)) {
      const [first] = candidates;
      if (first.kind !== 'highlight' || first.bookId !== bookId) continue;
      const live = candidates.flatMap(op => op.kind === 'highlight' && op.value ? [op.value] : []);
      if (!live.length) continue;
      known.add(first.highlightId);
      if (live.some(h => h.note)) noted.add(first.highlightId);
      const id = this.createId();
      tombstones.push({kind:'highlight',bookId,highlightId:first.highlightId,value:null,id,
        parents:candidates.map(op => op.id).sort()});
      observed[key] = id;
    }
    if (!known.size) return null;
    const journal = mergeJournals(doc.journal,{version:2,operations:tombstones});
    return {bookId,highlights:known.size,notes:noted.size,revision:snapshot.revision,expected:state,
      document:encode({...doc,journal,observed}),tombstones:tombstones.map(op => op.id)};
  }

  /** Submit a plan to the guarded native clear. False means nothing was written (the
   * revision or state moved, contention, or no such storage): plan and confirm again. */
  async clearHighlights(plan: HighlightClearPlan, leaseId: string): Promise<boolean> {
    if (!this.storage.clearHighlights) return false;
    const {bookId,revision,expected,document,tombstones} = plan;
    const reply = await this.storage.clearHighlights({leaseId,bookId,revision,expected,document,tombstones});
    if (reply.outcome === 'deferred') return false;
    if (reply.revision !== revision + 1) throw new Error('Invalid highlight clear revision');
    return true;
  }

  /** Read a single merged journal revision for catalog presentation. Pending
   * local snapshots defer the listing; no provider request or write occurs.
   * Entries are advisory, not authority to replace or download a book.
   */
  async listRemoteCatalog(): Promise<{revision:number; entries:RemoteCatalogEntry[]} | null> {
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    return {revision:snapshot.revision,entries:remoteCatalog(doc.journal,doc.observed)};
  }

  /** Read-only conflict resolution plan, bound to the reviewed catalog revision.
   * Pending edits and changed heads require another explicit review. No journal,
   * observation or local publication is modified by this method. */
  async planBookConflictResolution(selection: BookConflictSelection): Promise<BookConflictPlan | null> {
    const snapshot = await this.storage.read(true);
    if (snapshot.pending || snapshot.revision !== selection.revision) return null;
    const doc = decode(snapshot.document,this.createId);
    return planBookConflict(doc.journal,selection);
  }

  /** Resolve a reviewed live conflict only for an existing, previously observed
   * catalog row. Stale reviews, local divergence, tombstones and storage
   * contention defer; no bytes are deleted or downloaded. */
  async resolveBookConflict(selection: BookConflictSelection, local: BookMetadata): Promise<BookProjection | null> {
    if (!this.storage.resolveBookConflict || local.id !== selection.bookId) return null;
    const snapshot = await this.storage.read(true);
    if (snapshot.pending || snapshot.revision !== selection.revision) return null;
    const doc = decode(snapshot.document,this.createId);
    const plan = planBookConflict(doc.journal,selection);
    if (!plan || plan.change.value === null) return null;
    const journal = appendChange(doc.journal,plan.change,this.createId(),plan.parents);
    const projection = projectBook(journal,local.id,local,doc.observed);
    if (projection.kind !== 'update') return null;
    const document = encode({...doc,journal,observed:{...doc.observed,[local.id+'/book']:projection.observedOperation}});
    return await this.storage.resolveBookConflict(snapshot.revision,document,local,projection.book,selection.selectedId) ? projection : null;
  }

  /** Resolve a reviewed conflict for an unobserved remote-only book.
   * Deletion requires explicit tombstone intent; live remains the default.
   * Keep observations unchanged: resolution is not a download. The caller must
   * exclude active readers and legacy copies; native storage atomically checks
   * revision, empty outbox, catalog absence and the exact causal append.
   * False requires fresh review; no automatic retry is permitted. */
  async resolveRemoteBookConflict(selection: BookConflictSelection, choice: 'live' | 'deletion' = 'live'): Promise<boolean> {
    if (!this.storage.resolveRemoteBookConflict || !fingerprint.test(selection.bookId)) return false;
    const snapshot = await this.storage.read(true);
    if (snapshot.pending || snapshot.revision !== selection.revision) return false;
    const doc = decode(snapshot.document,this.createId);
    if (doc.observed[selection.bookId+'/book'] !== undefined) return false;
    const plan = planBookConflict(doc.journal,selection);
    if (!plan || (plan.change.value === null) !== (choice === 'deletion')) return false;
    const candidateId = this.createId();
    const journal = appendChange(doc.journal,plan.change,candidateId,plan.parents);
    return this.storage.resolveRemoteBookConflict(snapshot.revision,encode({...doc,journal}),
      selection.bookId,candidateId,selection.selectedId,choice);
  }

  /** Read-only plan for a selected publication. Pending local snapshots defer
   * planning; a future apply transaction must compare the revision, original
   * catalog row and outbox again. No observed operation is acknowledged here. */
  async planBook(bookId: string, local: BookMetadata | null): Promise<{revision:number; projection:BookProjection} | null> {
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    return {revision:snapshot.revision,projection:projectBook(doc.journal,bookId,local,doc.observed)};
  }

  /** Read-only combined publication plan for metadata and every annotation.
   * Pending local captures defer; no rows, observations or echoes are written.
   * Apply only with the same revision and expected canonical rows; a rejected
   * attempt requires a fresh read and plan rather than automatic retry. */
  async planPublication(
    bookId: string,
    expected: Expected,
    highlightHeads?: readonly { highlightId: string; operationId: string }[],
  ): Promise<{ revision: number; plan: PublicationProjectionPlan } | null> {
    const snapshot = await this.storage.read(true);
    return planPublicationSnapshot(snapshot, bookId, expected, highlightHeads, this.createId);
  }

  /** Apply only an existing catalog entry; downloads need a separate verified
   * byte insertion path. Null indicates contention or unavailable storage.
   * Deferred/unchanged projections never write observations. */
  async applyBookMetadata(local: BookMetadata): Promise<BookProjection | null> {
    if (!this.storage.applyBookMetadata) return null;
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    const projection = projectBook(doc.journal,local.id,local,doc.observed);
    if (projection.kind !== 'update') return projection;
    const document = encode({...doc,observed:{...doc.observed,[local.id+'/book']:projection.observedOperation}});
    return await this.storage.applyBookMetadata(snapshot.revision,document,local,projection.book) ? projection : null;
  }

  /** Apply one reviewed combined publication plan atomically through the
   * storage port. The storage compares revision, pending capture and every
   * expected canonical row semantically before committing metadata, reading
   * state and observed versions once and suppressing only its own echoes.
   * Blocked or unchanged plans never write; a deferred result writes nothing
   * and requires a fresh read and plan, never an automatic retry. */
  async applyPublication(
    guard: PublicationGuard,
    plan: PublicationProjectionPlan,
  ): Promise<PublicationResult | null> {
    if (!this.storage.applyPublication) return null;
    if (!fingerprint.test(guard.bookId) || !Number.isSafeInteger(guard.revision) || guard.revision < 0) {
      throw new Error('Invalid publication guard');
    }
    if (guard.bookId !== plan.bookId) throw new Error('Publication plan identity mismatch');
    if (plan.projection === null) return plan.result;
    const plannedOutcome = plan.result.outcome;
    if (plannedOutcome.kind !== 'applied' || plannedOutcome.revision !== guard.revision + 1) {
      return deferredPublicationResult(plan, 'stale-revision');
    }
    const snapshot = await this.storage.read(true);
    if (snapshot.revision !== guard.revision) return deferredPublicationResult(plan, 'stale-revision');
    if (snapshot.pending) return deferredPublicationResult(plan, 'pending-capture');
    if (snapshot.document === null) return deferredPublicationResult(plan, 'local-divergence');
    const doc = decode(snapshot.document, this.createId);
    const document = encode({
      ...doc,
      observed: { ...doc.observed, ...plan.observedUpdates },
    });
    const result = await this.storage.applyPublication({
      bookId: guard.bookId,
      revision: guard.revision,
      expected: guard.expected,
      projection: plan.projection,
      document,
    });
    if (result.kind === 'applied') {
      if (result.revision !== plannedOutcome.revision) {
        throw new Error('Invalid publication revision');
      }
      return plan.result;
    }
    return deferredPublicationResult(plan, result.reason);
  }

  /** Explicitly selected download only. Verify format, rights and identity
   * before attempting a native transaction using the original journal revision.
   * The storage guard must reject a concurrent import or newly staged edits.
   * Null indicates contention; no observation is committed on failure. */
  async downloadBook(bookId: string, read: (id: string) => Promise<ArrayBuffer | null>,
    selection?: CatalogDownloadSelection): Promise<BookProjection | null> {
    if (!this.storage.insertBook) return null;
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    const projection = projectBook(doc.journal,bookId,null,doc.observed);
    if (selection && (selection.bookId !== bookId || selection.revision !== snapshot.revision
      || projection.kind !== 'download' || selection.operationId !== projection.observedOperation)) return null;
    if (projection.kind !== 'download') return projection;
    const bytes = await read(bookId);
    if (bytes === null) throw new Error('Remote publication missing');
    await verifyPublication(bookId,bytes);
    const document = encode({...doc,observed:{...doc.observed,[bookId+'/book']:projection.observedOperation}});
    return await this.storage.insertBook(snapshot.revision,document,projection.book,bytes) ? projection : null;
  }

  /** Author the first operation of a book the journal has never seen and install
   * its bytes in one native transaction. The caller verifies the bytes and holds
   * the mutation lease. False means nothing was written: a capture is pending,
   * the journal already knows the book, the stored document still holds a v1
   * journal (native compares it with the proposed one, so it must be rewritten
   * first), the flow was dismissed, or native rejected a concurrent change. */
  async createBook(bookId: string, value: BookValue, bytes: ArrayBuffer,
    isCurrent: () => boolean = () => true): Promise<boolean> {
    if (!this.storage.insertBook) return false;
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return false;
    if (snapshot.document !== null && (JSON.parse(snapshot.document) as Document).journal.version !== 2) return false;
    const doc = decode(snapshot.document,this.createId);
    const key = bookId + '/book';
    if (doc.observed[key] !== undefined || doc.journal.operations.some(op => entityKey(op) === key)) return false;
    const id = this.createId();
    const journal = appendChange(doc.journal,{kind:'book',bookId,value},id,[]);
    const document = encode({...doc,journal,observed:{...doc.observed,[key]:id}});
    if (!isCurrent()) return false;
    return this.storage.insertBook(snapshot.revision,document,bookMetadataOf(bookId,value),bytes);
  }

  /** Read-only plan: pending local snapshots must be captured first. A future
   * native transaction must check the revision, original reader state and outbox
   * again before applying the plan; this method does not mark remote heads seen. */
  async planHighlights(state: ReadingState): Promise<{revision:number; projection:HighlightProjection} | null> {
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    return {revision:snapshot.revision,projection:projectHighlights(doc.journal,state,doc.observed)};
  }

  /** Apply only to a persisted state with no pending local edits. Null means
   * deferred; callers must reload state before retrying a rejected projection.
   * Do not invoke while the reader has unsaved in-memory edits. */
  async applyHighlights(state: ReadingState): Promise<HighlightProjection | null> {
    return this.applyProjection(state, state);
  }

  /** For a locally downloaded book with no reader row. Call only after checking
   * legacy migration and excluding an active reader session. Storage must
   * atomically verify the row is still absent; never replace a concurrent save. */
  async applyHighlightsForMissingState(bookId: string): Promise<HighlightProjection | null> {
    if (!fingerprint.test(bookId)) throw new Error('Invalid publication fingerprint');
    return this.applyProjection(emptyState(bookId), null);
  }

  private async applyProjection(state: ReadingState, expected: ReadingState | null): Promise<HighlightProjection | null> {
    if (!this.storage.applyHighlights) return null;
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    const projection = projectHighlights(doc.journal,state,doc.observed);
    if (!Object.keys(projection.observedUpdates).length) return projection;
    const next = encode({...doc,observed:{...doc.observed,...projection.observedUpdates}});
    return await this.storage.applyHighlights(snapshot.revision,next,expected,projection.state) ? projection : null;
  }

  /** Materialize at most maxSnapshots coalesced local snapshots. Call before sync.
   * Bounded work avoids blocking normal reading on a large initial library. An
   * optional control checkpointed around each per-snapshot read/commit lets a
   * foreground cancellation stop between them; the pending snapshot (and every
   * other staged snapshot) stays durable because nothing is acknowledged early. */
  async capture(maxSnapshots = 128, control?: CycleControl): Promise<{captured:number; pending:boolean}> {
    let captured = 0, conflicts = 0;
    while (captured < maxSnapshots) {
      control?.checkpoint();
      const snapshot = await this.storage.read(true);
      control?.checkpoint();
      if (!snapshot.pending) return {captured,pending:false};
      const next = applyPending(decode(snapshot.document,this.createId),snapshot.pending,this.createId);
      if (await this.storage.commit(snapshot.revision,encode(next),snapshot.pending.sequence)) {
        captured++; conflicts=0;
      } else if (++conflicts >= 8) throw new Error('Local sync contention; pending changes retained');
      control?.checkpoint();
    }
    return {captured,pending:Boolean((await this.storage.read(true)).pending)};
  }
}
