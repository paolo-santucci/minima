/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, Highlight } from '../model';

export type Change =
  | { kind: 'book'; bookId: string; value: Omit<BookMetadata, 'id'> | null }
  | { kind: 'highlight'; bookId: string; highlightId: string; value: Highlight | null }
  | { kind: 'progress'; bookId: string; deviceId: string; value: { cfi: string | null; wordsPerMinute: number; readAt: string } | null };
export type Operation = Change & { id: string; parents: string[] };
export interface Journal { version: 1; operations: Operation[] }

export const emptyJournal = (): Journal => ({ version: 1, operations: [] });
const fingerprint = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_OPERATIONS = 20000;
export const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

export function entityKey(change: Change): string {
  switch (change.kind) {
    case 'book': return change.bookId + '/book';
    case 'highlight': return change.bookId + '/highlight/' + change.highlightId;
    case 'progress': return change.bookId + '/progress/' + change.deviceId;
  }
}

function validValue(op: Record<string, unknown>): boolean {
  const v = op.value;
  if (op.kind === 'highlight' && !isUuid(op.highlightId)) return false;
  if (op.kind === 'progress' && !isUuid(op.deviceId)) return false;
  if (!['book','highlight','progress'].includes(String(op.kind))) return false;
  if (v === null) return true;
  if (!object(v)) return false;
  switch (op.kind) {
    case 'book':
      return text(v.title,4096) && text(v.author,4096) && text(v.filename,1024) && /\.epub$/i.test(v.filename);
    case 'highlight':
      return v.id === op.highlightId && text(v.cfi,8192) && integer(v.section) && integer(v.offset) &&
        text(v.chapter,4096) && text(v.text,200000) && text(v.note,200000) && text(v.createdAt,64);
    case 'progress':
      return (v.cfi === null || text(v.cfi,8192)) && integer(v.wordsPerMinute) &&
        v.wordsPerMinute >= 60 && v.wordsPerMinute <= 800 && text(v.readAt,64) && Number.isFinite(Date.parse(v.readAt));
    default: return false;
  }
}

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
  const payloadKeys = value.kind === 'book' ? ['title','author','filename'] :
    value.kind === 'highlight' ? ['id','cfi','section','chapter','offset','text','note','createdAt'] :
    ['cfi','wordsPerMinute','readAt'];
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
    if (journal.version !== 1 || !Array.isArray(journal.operations) || journal.operations.length > MAX_OPERATIONS)
      throw new Error('Unsupported or oversized sync journal');
    for (const raw of journal.operations) {
      const op = validateOperation(raw);
      const existing = byId.get(op.id);
      if (existing && canonical(existing) !== canonical(op)) throw new Error('Conflicting sync operation identity');
      byId.set(op.id, op);
      if (byId.size > MAX_OPERATIONS) throw new Error('Sync journal operation limit exceeded');
    }
  }
  const operations = [...byId.values()].sort((a,b) => a.id.localeCompare(b.id));
  checkGraph(operations);
  return { version: 1, operations };
}
export function encodeJournal(journal: Journal): string {
  const result = canonical(mergeJournals(journal));
  if (new TextEncoder().encode(result).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
  return result;
}
export function decodeJournal(source: string): Journal {
  if (new TextEncoder().encode(source).length > MAX_JOURNAL_BYTES) throw new Error('Sync journal byte limit exceeded');
  const parsed: unknown = JSON.parse(source);
  if (!object(parsed) || !exactKeys(parsed,['version','operations']) || parsed.version !== 1 || !Array.isArray(parsed.operations))
    throw new Error('Unsupported sync journal format');
  return mergeJournals(parsed as unknown as Journal);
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

/** A local edit replaces only the version(s) the user has explicitly seen.
 *  Pass all conflicting heads only after the user deliberately resolves them. */
export function appendChange(journal: Journal, change: Change, id: string, observedParents: string[]): Journal {
  const known = new Map(journal.operations.map(op => [op.id,op]));
  if (observedParents.some(parent => !known.has(parent) || entityKey(known.get(parent)!) !== entityKey(change)))
    throw new Error('Unknown observed sync version');
  return mergeJournals(journal,{version:1,operations:[{ ...change, id, parents: observedParents }]});
}
