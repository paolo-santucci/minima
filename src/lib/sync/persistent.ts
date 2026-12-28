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
import { appendChange, decodeJournal, describedBook, emptyJournal, encodeJournal, entityKey, heads, isDescribed, isEpoch, mergeJournals, normalizeChange, withBookDefaults, type BookDescription, type BookValue, type Change, type Journal, type Operation, type RemoteJournal } from './journal';
import { journalRemovedBooks } from './removed-books';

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
/** What this device can say about the books it holds. */
export interface BookDescriptions {
  held(): Promise<ReadonlySet<string>>;
  read(bookId: string): Promise<BookDescription>;
}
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
  replaceLibrary?(request: LibraryReplacement): Promise<LibraryReplacementReply>;
}
/** `replace_sync_library` request (LIB-019): this device keeps only `keep`, described by `document`.
 * `cloud` means the document came from the folder and wins over the kept rows. */
export interface LibraryReplacement {
  readonly revision: number;
  readonly document: string;
  readonly keep: readonly string[];
  readonly source: 'device' | 'cloud';
}
/** Closed reply; a deferred replacement wrote nothing. */
export type LibraryReplacementReply =
  | { outcome: 'applied'; revision: number }
  | { outcome: 'deferred'; reason: 'stale-revision' | 'pending-capture' | 'local-divergence' | 'reader-busy' | 'contention' };
/** The history this device will publish, and the replacement that makes it the local one. */
export interface ReplacementPlan {
  readonly journal: Journal;
  /** Books of the local journal that the replacement forgets. */
  readonly dropped: readonly string[];
  readonly request: LibraryReplacement;
}
interface Document {
  version: 1;
  deviceId: string;
  journal: Journal;
  observed: Record<string,string>;
  /** The history of a folder that was started over; absent before any restart. */
  epoch?: string;
  /** Books whose files were deleted from the folder `scope`, each with the heads it was removed at. */
  purged?: { scope: string; heads: Record<string,string> };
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
      !doc.observed || typeof doc.observed !== 'object' || Array.isArray(doc.observed) || (doc.epoch !== undefined && !isEpoch(doc.epoch))) throw new Error('Invalid local sync document');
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
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every(key => equalPayload(x[key],y[key]));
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
/** The description an edit of the metadata stages beside title, author and file name (LIB-021);
 * every other write stages none. */
function stagedDescription(pending: PendingSnapshot): BookDescription | null {
  return (JSON.parse(pending.payload) as {description?: BookDescription}).description ?? null;
}

/** A captured book keeps the enrichment of the version it was observed against, so an unchanged
 * book is recognized as such (no echo, no duplicate edit) and a local write never erases remote
 * metadata. An edited author re-derives `authors` by the withBookDefaults rule, because a stale
 * array would name the previous one; a staged description then says the rest. */
function capturedBook(value: BookValue, old: BookValue | null, description: BookDescription | null): BookValue {
  const kept: BookValue = {...old,...value,...(old && old.author !== value.author && {authors:withBookDefaults(value).authors})};
  return description ? describedBook(kept,description) : kept;
}

function applyPending(doc: Document, pending: PendingSnapshot, createId: () => string): Document {
  const observed = {...doc.observed};
  const previous = new Map(doc.journal.operations.map(op => [op.id,op]));
  const operations: Operation[] = [];
  for (const captured of changesFor(pending,doc)) {
    const key = entityKey(captured);
    const parent = observed[key];
    const old = previous.get(parent);
    const change: Change = captured.kind === 'book' && captured.value
      ? {...captured,value:capturedBook(captured.value,old?.kind === 'book' ? old.value : null,stagedDescription(pending))}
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

  async epoch(): Promise<string | null> {
    return decode((await this.storage.read(false)).document,this.createId).epoch ?? null;
  }

  /** Join another history while this device has none of its own. False writes nothing: the local
   * journal holds operations, and what happens to them is the reader's choice. */
  async adoptEpoch(epoch: string | null): Promise<boolean> {
    for (let attempt=0;attempt<8;attempt++) {
      const snapshot = await this.storage.read(false);
      const doc = decode(snapshot.document,this.createId);
      if (doc.journal.operations.length) return false;
      if (await this.storage.commit(snapshot.revision,encode({...doc,epoch:epoch ?? undefined}))) return true;
    }
    throw new Error('Local sync contention; changes retained');
  }

  /** Note that the files of a removed book are gone from the folder `scope` (LIB-018). A note
   * counts only for the removal it was made for: a book restored and removed again has files. */
  async recordPurged(scope: string, bookId: string): Promise<void> {
    for (let attempt=0;attempt<8;attempt++) {
      const snapshot = await this.storage.read(false);
      const doc = decode(snapshot.document,this.createId);
      const removed = journalRemovedBooks(doc.journal).get(bookId);
      if (!removed) return;
      const known = doc.purged?.scope === scope ? doc.purged.heads : {};
      const purged = {scope,heads:{...known,[bookId]:removed.heads.join()}};
      if (await this.storage.commit(snapshot.revision,encode({...doc,purged}))) return;
    }
    throw new Error('Local sync contention; changes retained');
  }

  /** The removed books whose files are gone from the folder `scope`. */
  async purgedBooks(scope: string): Promise<ReadonlySet<string>> {
    const {journal,purged} = decode((await this.storage.read(false)).document,this.createId);
    if (purged?.scope !== scope) return new Set();
    const removed = journalRemovedBooks(journal);
    return new Set(Object.keys(purged.heads).filter(id => removed.get(id)?.heads.join() === purged.heads[id]));
  }

  /** Plan a history of only the books this device holds, under `epoch` (LIB-019). Their
   * operations keep their ids and ancestry. A held book without a live version gets one: the
   * device is what the new history is made from. `also` keeps the history of books already
   * published under this epoch. Null while an edit awaits capture. Writes nothing. */
  async planFromDevice(held: readonly BookMetadata[], epoch: string | null, also: ReadonlySet<string> = new Set()): Promise<ReplacementPlan | null> {
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return null;
    const doc = decode(snapshot.document,this.createId);
    const keep = new Set(held.map(({id}) => id));
    const kept = (bookId: string) => keep.has(bookId) || also.has(bookId);
    let journal: Journal = {version:2,operations:doc.journal.operations.filter(op => kept(op.bookId))};
    const observed = Object.fromEntries(Object.entries(doc.observed).filter(([key]) => kept(key.slice(0,key.indexOf('/')))));
    const current = heads(journal);
    for (const {id:bookId,title,author,filename} of held) {
      const key = bookId+'/book';
      const versions = current.get(key) ?? [];
      if (observed[key] && versions.some(op => op.value !== null)) continue;
      const id = this.createId();
      journal = appendChange(journal,{kind:'book',bookId,value:{title,author,filename}},id,versions.map(op => op.id));
      observed[key] = id;
    }
    journal = mergeJournals(journal);
    const dropped = [...new Set(doc.journal.operations.map(op => op.bookId))].filter(id => !kept(id));
    const document = encode({version:1,deviceId:doc.deviceId,journal,observed,...(epoch !== null && {epoch})});
    return {journal,dropped,request:{revision:snapshot.revision,document,keep:[...keep],source:'device'}};
  }

  /** Plan to follow the folder's history instead of this device's: only held books that are live
   * there stay. Nothing they hold is observed but the book and this device's own position, so the
   * projection brings in every highlight. Writes nothing. */
  async planFromCloud({journal,epoch}: RemoteJournal, held: readonly BookMetadata[]): Promise<LibraryReplacement> {
    const snapshot = await this.storage.read(false);
    const {deviceId} = decode(snapshot.document,this.createId);
    const current = heads(journal);
    const observed: Record<string,string> = {};
    const keep = held.map(({id}) => id).filter(bookId => {
      const versions = current.get(bookId+'/book') ?? [];
      if (versions.length !== 1 || versions[0].value === null) return false;
      observed[bookId+'/book'] = versions[0].id;
      const position = current.get(bookId+'/progress/'+deviceId);
      if (position?.length === 1) observed[bookId+'/progress/'+deviceId] = position[0].id;
      return true;
    });
    const document = encode({version:1,deviceId,journal,observed,...(epoch !== null && {epoch})});
    return {revision:snapshot.revision,document,keep,source:'cloud'};
  }

  async replaceLibrary(request: LibraryReplacement): Promise<LibraryReplacementReply> {
    if (!this.storage.replaceLibrary) throw new Error('Library replacement unavailable');
    return this.storage.replaceLibrary(request);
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

  /** Tell the other devices what this one read from the EPUBs it holds: sort names, date and
   * series, by which they arrange a book they have not downloaded. The outbox stages only title,
   * author and file name. A book already described is left alone, so two devices never overwrite
   * each other. Returns how many books were described; a pending capture or a revision conflict
   * writes nothing and the next cycle starts over. */
  async describeBooks(source: BookDescriptions, control?: CycleControl): Promise<number> {
    const snapshot = await this.storage.read(true);
    if (snapshot.pending) return 0;
    const doc = decode(snapshot.document,this.createId);
    const plain = [...heads(doc.journal).values()].flatMap(versions => versions.length === 1 ? versions : [])
      .flatMap(head => head.kind === 'book' && head.value && !isDescribed(head.value) ? [{...head,value:head.value}] : []);
    if (!plain.length) return 0;
    const held = await source.held();
    const observed = {...doc.observed};
    const operations: Operation[] = [];
    for (const head of plain.filter(({bookId}) => held.has(bookId))) {
      control?.checkpoint();
      const value = describedBook(head.value,await source.read(head.bookId));
      if (!isDescribed(value)) continue;
      const id = this.createId();
      operations.push({kind:'book',bookId:head.bookId,value,id,parents:[head.id]});
      const key = entityKey(head);
      // A version this device has not applied yet stays unobserved.
      if (observed[key] === head.id) observed[key] = id;
    }
    if (!operations.length) return 0;
    control?.checkpoint();
    const journal = mergeJournals(doc.journal,{version:2,operations});
    return await this.storage.commit(snapshot.revision,encode({...doc,journal,observed})) ? operations.length : 0;
  }
}
