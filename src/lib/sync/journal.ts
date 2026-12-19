/* SPDX-License-Identifier: MPL-2.0 */
/*
 * Known behaviour (BUG-003, accepted): concurrent book heads that differ only in `sources` are
 * merged by an operation whose id derives from the heads it merges. Two devices that merge in
 * different orders (incrementally versus all at once) write different merge operations; both
 * converge to the same sources once journals are exchanged, but extra merge operations can
 * accumulate until a compaction exists. Heads that differ in anything else are never merged.
 */
import type { BookMetadata, Highlight } from '../model';
import { isSafeRemotePath } from '../safe-path';

/** Catalog metadata a v2 book value carries beyond title, author and filename (spec section 6.1). */
export interface BookEnrichment {
  subtitle: string | null;
  titleSort: string;
  authors: { name: string; sort: string }[];
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
  published: string | null;
  series: string | null;
  seriesIndex: number | null;
  publisher: string | null;
  language: string | null;
  isbn10: string | null;
  isbn13: string | null;
  subjects: string[];
  pages: number | null;
  /** Remote paths and revisions whose bytes hash to this book (LIB-002 linking). */
  sources: { path: string; revision: string; size: number }[];
}

/**
 * A book value as callers supply it: the enrichment is optional because the outbox
 * stages only title, author and filename today. {@link appendChange} fills the rest
 * with the neutral defaults of {@link withBookDefaults}, and a stored v2 operation
 * always carries every field.
 */
export type BookValue = Omit<BookMetadata, 'id'> & Partial<BookEnrichment>;
/** Progress value; `fraction` (0 to 1, three decimals) is null for progress recorded before v2. */
export interface ProgressValue { cfi: string | null; wordsPerMinute: number; readAt: string; fraction?: number | null }

export type Change =
  | { kind: 'book'; bookId: string; value: BookValue | null }
  | { kind: 'highlight'; bookId: string; highlightId: string; value: Highlight | null }
  | { kind: 'progress'; bookId: string; deviceId: string; value: ProgressValue | null }
  /** A tombstone (null value) means "not finished". */
  | { kind: 'finished'; bookId: string; value: { finishedAt: string } | null };
export type Operation = Change & { id: string; parents: string[] };
export interface Journal { version: 2; operations: Operation[] }

export const emptyJournal = (): Journal => ({ version: 2, operations: [] });
const fingerprint = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_OPERATIONS = 20000;
export const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;
/** v2 fields are bounded in UTF-8 bytes (spec 6.1), not UTF-16 code units. */
const bytes = (value: unknown, limit: number): value is string => typeof value === 'string' && new TextEncoder().encode(value).length <= limit;
const nullable = <T>(value: unknown, check: (v: unknown) => v is T): boolean => value === null || check(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

/**
 * The four-field catalog record a journal book value projects to. The native
 * materialization contract rejects unknown fields, so enrichment never crosses it
 * until that contract grows; every planner projects through this one function.
 */
export function bookMetadataOf(bookId: string, value: BookValue): BookMetadata {
  return { id: bookId, title: value.title, author: value.author, filename: value.filename };
}

export function entityKey(change: Change): string {
  switch (change.kind) {
    case 'book': return change.bookId + '/book';
    case 'highlight': return change.bookId + '/highlight/' + change.highlightId;
    case 'progress': return change.bookId + '/progress/' + change.deviceId;
    case 'finished': return change.bookId + '/finished';
  }
}

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` naming a real calendar month or day (leap years included). */
function calendarValue(s: unknown): s is string {
  const match = typeof s === 'string' ? /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(s) : null;
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), match[2] === undefined ? 1 : Number(match[2]), match[3] === undefined ? 1 : Number(match[3])];
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}
const ISBN10 = /^\d{9}[\dX]$/;
const ISBN13 = /^\d{13}$/;
function validBook(v: Record<string, unknown>): boolean {
  const { authors, subjects, sources } = v;
  const small = (s: unknown): s is string => bytes(s, 1024);
  // Deliberate legacy exception: title, author, titleSort, subtitle and the authors' name and
  // sort keep the v1 bound of 4096 UTF-16 code units so existing v1 titles keep upgrading.
  // Every field that is new in v2 is bounded in UTF-8 bytes, 1024 at most (spec 6.1).
  const strings = text(v.title,4096) && text(v.author,4096) && text(v.titleSort,4096) && nullable(v.subtitle, (s): s is string => text(s,4096)) &&
    bytes(v.filename,1024) && /\.epub$/i.test(v.filename);
  const people = Array.isArray(authors) && authors.length <= 32 &&
    authors.every(a => object(a) && exactKeys(a,['name','sort']) && text(a.name,4096) && a.name !== '' && text(a.sort,4096) && a.sort !== '');
  const optional = nullable(v.published, calendarValue) &&
    nullable(v.series, small) && nullable(v.publisher, small) && nullable(v.language, small) &&
    nullable(v.isbn10, (s): s is string => typeof s === 'string' && ISBN10.test(s)) &&
    nullable(v.isbn13, (s): s is string => typeof s === 'string' && ISBN13.test(s)) &&
    nullable(v.seriesIndex, (n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1e6) &&
    nullable(v.pages, (n): n is number => integer(n) && n <= 1e7);
  const lists = Array.isArray(subjects) && subjects.length <= 32 && subjects.every(small) &&
    Array.isArray(sources) && sources.length <= 16 &&
    sources.every(s => object(s) && exactKeys(s,['path','revision','size']) && typeof s.path === 'string' &&
      isSafeRemotePath(s.path) && small(s.path) && small(s.revision) && s.revision !== '' && integer(s.size));
  return strings && people && optional && lists;
}

function validValue(op: Record<string, unknown>): boolean {
  const v = op.value;
  if (op.kind === 'highlight' && !isUuid(op.highlightId)) return false;
  if (op.kind === 'progress' && !isUuid(op.deviceId)) return false;
  if (!['book','highlight','progress','finished'].includes(String(op.kind))) return false;
  if (v === null) return true;
  if (!object(v)) return false;
  switch (op.kind) {
    case 'book':
      return validBook(v);
    case 'highlight':
      return v.id === op.highlightId && text(v.cfi,8192) && integer(v.section) && integer(v.offset) &&
        text(v.chapter,4096) && text(v.text,200000) && text(v.note,200000) && text(v.createdAt,64);
    case 'progress':
      return (v.cfi === null || text(v.cfi,8192)) && integer(v.wordsPerMinute) &&
        v.wordsPerMinute >= 60 && v.wordsPerMinute <= 800 && text(v.readAt,64) && Number.isFinite(Date.parse(v.readAt)) &&
        (v.fraction === null || (typeof v.fraction === 'number' && v.fraction >= 0 && v.fraction <= 1 && Math.round(v.fraction * 1000) / 1000 === v.fraction));
    case 'finished':
      return text(v.finishedAt,64) && Number.isFinite(Date.parse(v.finishedAt));
    default: return false;
  }
}

const BOOK_KEYS = ['title','author','filename','subtitle','titleSort','authors','published','series','seriesIndex',
  'publisher','language','isbn10','isbn13','subjects','pages','sources'];

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
}
function validateOperation(value: unknown): Operation {
  if (!object(value) || !isUuid(value.id) || typeof value.bookId !== 'string' || !fingerprint.test(value.bookId) ||
      !Array.isArray(value.parents) || value.parents.length > 128 ||
      !value.parents.every(isUuid) || new Set(value.parents).size !== value.parents.length || !validValue(value)) {
    throw new Error('Invalid sync operation');
  }
  const keys = ['id','parents','kind','bookId','value'];
  if (value.kind === 'highlight') keys.push('highlightId');
  if (value.kind === 'progress') keys.push('deviceId');
  const payloadKeys = value.kind === 'book' ? BOOK_KEYS :
    value.kind === 'highlight' ? ['id','cfi','section','chapter','offset','text','note','createdAt'] :
    value.kind === 'finished' ? ['finishedAt'] :
    ['cfi','wordsPerMinute','readAt','fraction'];
  if (!exactKeys(value,keys) || (object(value.value) && !exactKeys(value.value,payloadKeys))) {
    throw new Error('Unknown sync operation fields');
  }
  const op = value as unknown as Operation;
  return { ...op, parents: [...op.parents].sort() };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function checkGraph(operations: Operation[]): void {
  const byId = new Map(operations.map(op => [op.id, op]));
  const degrees = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const op of operations) {
    degrees.set(op.id,op.parents.length);
    for (const id of op.parents) {
      const parent = byId.get(id);
      if (!parent || entityKey(parent) !== entityKey(op)) throw new Error('Missing or unrelated sync parent');
      const list = children.get(id) ?? [];
      list.push(op.id);
      children.set(id,list);
    }
  }
  const roots = operations.filter(op => !op.parents.length).map(op => op.id);
  for (let i=0; i<roots.length; i++) {
    for (const child of children.get(roots[i]) ?? []) {
      const degree = degrees.get(child)! - 1;
      degrees.set(child,degree);
      if (degree === 0) roots.push(child);
    }
  }
  if (roots.length !== operations.length) throw new Error('Cyclic sync history');
}

export function mergeJournals(...journals: Journal[]): Journal {
  const byId = new Map<string,Operation>();
  for (const journal of journals) {
    if (journal.version !== 2 || !Array.isArray(journal.operations) || journal.operations.length > MAX_OPERATIONS)
      throw new Error('Unsupported or oversized sync journal');
    for (const raw of journal.operations) {
      const op = validateOperation(normalizeOperation(raw));
      const existing = byId.get(op.id);
      if (existing && canonical(existing) !== canonical(op)) throw new Error('Conflicting sync operation identity');
      byId.set(op.id, op);
      if (byId.size > MAX_OPERATIONS) throw new Error('Sync journal operation limit exceeded');
    }
  }
  const operations = [...byId.values()].sort((a,b) => a.id.localeCompare(b.id));
  checkGraph(operations);
  return { version: 2, operations: withSourceMerges(operations) };
}
export function encodeJournal(journal: Journal): string {
  const result = canonical(mergeJournals(journal));
  if (new TextEncoder().encode(result).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
  return result;
}
/**
 * Fills the v2 book fields a caller did not supply with neutral values: the title is
 * its own sort key, the joined author string becomes the one author (no splitting
 * is attempted), everything else is empty. Deterministic, so every device that
 * upgrades the same v1 operation produces identical bytes.
 */
export function withBookDefaults(value: BookValue): Required<BookValue> {
  return {
    subtitle: null, titleSort: value.title, authors: value.author === '' ? [] : [{ name: value.author, sort: value.author }],
    published: null, series: null, seriesIndex: null, publisher: null, language: null, isbn10: null, isbn13: null,
    subjects: [], pages: null, sources: [], ...value,
  };
}

/** Completes a change before it enters the journal: book defaults and a null progress fraction. */
export function normalizeChange(change: Change): Change {
  if (change.kind === 'book' && change.value) return { ...change, value: withBookDefaults(change.value) };
  if (change.kind === 'progress' && change.value) return { ...change, value: { ...change.value, fraction: change.value.fraction ?? null } };
  return change;
}

/** Normalizes a possibly sparse in-memory operation; anything that is not an operation passes through to validation. */
function normalizeOperation(raw: unknown): unknown {
  if (!object(raw) || !object(raw.value) || (raw.kind !== 'book' && raw.kind !== 'progress')) return raw;
  const { value } = normalizeChange(raw as unknown as Change) as { value: unknown };
  return { ...raw, value };
}

/**
 * Upgrades one v1 operation. A v1 value must have exactly the v1 keys: this is the
 * only place an older shape is accepted, and it fails closed on anything else.
 */
function upgradeV1Operation(value: unknown): unknown {
  if (!object(value) || !object(value.value)) return value;
  const v1Keys = value.kind === 'book' ? ['title','author','filename'] : value.kind === 'progress' ? ['cfi','wordsPerMinute','readAt'] : null;
  if (v1Keys === null) return value;
  if (!exactKeys(value.value, v1Keys)) throw new Error('Unknown sync operation fields');
  return normalizeChange(value as unknown as Change) as unknown;
}

/**
 * Decodes a journal document. A v1 document is upgraded in memory to v2 (one way): its
 * book and progress values are completed with defaults and its operations keep their
 * ids and parents. Any other version fails closed.
 */
export function decodeJournal(source: string): Journal {
  if (new TextEncoder().encode(source).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
  const parsed: unknown = JSON.parse(source);
  if (!object(parsed) || !exactKeys(parsed,['version','operations']) || !Array.isArray(parsed.operations))
    throw new Error('Unsupported sync journal format');
  if (parsed.version === 2) {
    // A v2 document must already carry every field: normalization in the merge would hide a missing one.
    if (parsed.operations.length <= MAX_OPERATIONS) parsed.operations.forEach(validateOperation);
    return mergeJournals(parsed as unknown as Journal);
  }
  if (parsed.version !== 1) throw new Error('Unsupported sync journal format');
  if (parsed.operations.length > MAX_OPERATIONS) throw new Error('Unsupported or oversized sync journal');
  return mergeJournals({ version: 2, operations: parsed.operations.map(upgradeV1Operation) as Operation[] });
}

export function heads(journal: Journal): Map<string,Operation[]> {
  const superseded = new Set(journal.operations.flatMap(op => op.parents));
  const result = new Map<string,Operation[]>();
  for (const op of journal.operations) {
    if (superseded.has(op.id)) continue;
    const key = entityKey(op);
    const list = result.get(key) ?? [];
    list.push(op);
    result.set(key,list);
  }
  return result;
}

export type SourceLink = BookEnrichment['sources'][number];
const MAX_SOURCES = 16;
const sourceKey = (s: SourceLink) => s.path + '\0' + s.revision;

/**
 * Deterministic form of a source list: one entry per path and revision (the largest recorded
 * size wins a tie, independent of input order), ordered by path then revision, truncated to
 * the 16 the format allows. Only a union merge of concurrent heads can reach the truncation;
 * a link never does (see {@link withLinkedSource}).
 */
function boundedSources(sources: SourceLink[]): SourceLink[] {
  const byKey = new Map<string, SourceLink>();
  for (const s of sources) {
    const known = byKey.get(sourceKey(s));
    if (!known || s.size > known.size) byKey.set(sourceKey(s), s);
  }
  const ordered = [...byKey.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : a.revision < b.revision ? -1 : a.revision > b.revision ? 1 : 0);
  return ordered.slice(0, MAX_SOURCES);
}

/** Outcome of recording a remote copy on a book value; the caller reports the two refusals. */
export type LinkedSourceResult =
  | { kind: 'linked'; value: BookValue }
  | { kind: 'invalid-link' }
  | { kind: 'sources-full' };

/**
 * Records one remote copy in `sources` (LIB-002 linking) after the same checks an operation
 * must pass (safe path, non-empty revision, 1024-byte bounds, non-negative integer size).
 * Pure. A path and revision that is already recorded leaves the value unchanged. A link that
 * would exceed the 16-source cap is refused as `sources-full` instead of evicting an entry, so
 * a truncation is never mistaken for a deliberate removal by the union merge. The caller owns
 * appending the change (parents, journal CAS).
 */
export function withLinkedSource(value: BookValue, link: SourceLink): LinkedSourceResult {
  const valid = isSafeRemotePath(link.path) && bytes(link.path, 1024) && bytes(link.revision, 1024) &&
    link.revision !== '' && integer(link.size);
  if (!valid) return { kind: 'invalid-link' };
  const current = value.sources ?? [];
  if (current.some(s => sourceKey(s) === sourceKey(link))) return { kind: 'linked', value };
  if (current.length >= MAX_SOURCES) return { kind: 'sources-full' };
  return { kind: 'linked', value: { ...value, sources: boundedSources([...current, { path: link.path, revision: link.revision, size: link.size }]) } };
}

/** A synchronous 128-bit mix (cyrb128 family) of a string; not cryptographic, only a stable name. */
function hash128(input: string): string {
  let [h1, h2, h3, h4] = [1779033703, 3144134277, 1013904242, 2773480762];
  for (let i = 0; i < input.length; i++) {
    const k = input.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067); h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213); h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067); h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213); h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

/** UUID-shaped (version nibble 8, "custom") id derived from the merged heads, so every device that merges the same heads writes the same operation. */
function mergeOperationId(parents: string[]): string {
  const h = hash128(parents.join(','));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type LiveBook = Operation & { kind: 'book'; value: BookValue & Required<Pick<BookValue, 'sources'>> };
const liveBook = (op: Operation | undefined): op is LiveBook => op?.kind === 'book' && op.value !== null;

/**
 * Union merge of `sources` across concurrent book heads (spec 6.1). A source survives when some
 * head introduced it (no parent of that head carried it) or when no head observed it in an
 * ancestor and then dropped it; so a removal wins only against heads that merely inherited the
 * source it saw. Pure in the head set and the graph, hence order-independent.
 */
function mergeHeadSources(heads: LiveBook[], byId: Map<string, Operation>): SourceLink[] {
  const has = (op: Operation | undefined, key: string) =>
    liveBook(op) && op.value.sources.some(s => sourceKey(s) === key);
  const observedAncestor = (op: Operation, key: string): boolean => {
    const seen = new Set<string>();
    const pending = [...op.parents];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const ancestor = byId.get(id)!;
      if (has(ancestor, key)) return true;
      pending.push(...ancestor.parents);
    }
    return false;
  };
  const all = new Map<string, SourceLink>();
  // The same path and revision with different sizes: the maximum wins, independent of head order.
  for (const head of heads) for (const s of head.value.sources) {
    const known = all.get(sourceKey(s));
    if (!known || s.size > known.size) all.set(sourceKey(s), s);
  }
  const kept: SourceLink[] = [];
  for (const [key, source] of all) {
    const introduced = heads.some(h => has(h, key) && !h.parents.some(p => has(byId.get(p), key)));
    const dropped = heads.some(h => !has(h, key) && observedAncestor(h, key));
    if (introduced || !dropped) kept.push(source);
  }
  return boundedSources(kept);
}

/**
 * Appends one merge operation for every book entity whose concurrent heads differ only in
 * `sources` (or are earlier merge results), so they never surface as a book conflict.
 * The operation id is derived from the sorted head ids and the value from the graph alone, hence
 * two devices that merge the same heads write byte-identical operations; a merge over a union that
 * already merged is a no-op (a single head remains). Heads that differ in anything else stay
 * for the user to resolve.
 */
function withSourceMerges(operations: Operation[]): Operation[] {
  const byId = new Map(operations.map(op => [op.id, op]));
  const merges: Operation[] = [];
  for (const group of heads({ version: 2, operations }).values()) {
    // Heads that agree on every field but sources form a partition; the others stay for the user.
    const partitions = new Map<string, LiveBook[]>();
    for (const op of group.filter(liveBook)) {
      const rest = canonical({ ...op.value, sources: null });
      partitions.set(rest, [...(partitions.get(rest) ?? []), op]);
    }
    for (const partition of partitions.values()) {
      if (partition.length < 2) continue;
      // Identical heads are a conflict unless they are merge results themselves (two devices that
      // merged different head sets and then exchanged journals); the id proves the derivation.
      const sourcesDiffer = new Set(partition.map(op => canonical(op.value.sources))).size > 1;
      if (!sourcesDiffer && !partition.every(op => op.id === mergeOperationId(op.parents))) continue;
      const parents = partition.map(op => op.id).sort();
      merges.push({ kind: 'book', bookId: partition[0].bookId, id: mergeOperationId(parents), parents,
        value: { ...partition[0].value, sources: mergeHeadSources(partition, byId) } });
    }
  }
  if (merges.length === 0) return operations;
  // At the operation limit the heads stay a conflict rather than making every merge throw.
  if (operations.length + merges.length > MAX_OPERATIONS) return operations;
  return [...operations, ...merges].sort((a, b) => a.id.localeCompare(b.id));
}

/** A local edit replaces only the version(s) the user has explicitly seen.
 *  Pass all conflicting heads only after the user deliberately resolves them. */
export function appendChange(journal: Journal, change: Change, id: string, observedParents: string[]): Journal {
  const known = new Map(journal.operations.map(op => [op.id,op]));
  if (observedParents.some(parent => !known.has(parent) || entityKey(known.get(parent)!) !== entityKey(change)))
    throw new Error('Unknown observed sync version');
  return mergeJournals(journal,{version:2,operations:[{ ...normalizeChange(change), id, parents: observedParents } as Operation]});
}
