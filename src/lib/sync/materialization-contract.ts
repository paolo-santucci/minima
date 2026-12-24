/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, Highlight, ReadingState } from '../model';
import { strings } from '../strings';
import { messageFor } from './settings';

/** Explicit content availability, independent of metadata and causal status. */
export type Availability =
  | { kind: 'present'; generation: number; byteLength: number }
  | { kind: 'absent'; generation: number };

/** Expected local rows a guarded mutation compares before writing. */
export type Expected = {
  metadata: BookMetadata | null;
  state: ReadingState | null;
  content: Availability | null;
  removed: boolean;
};

/** Shared revision, expected-row and lease guard. */
export type Guard = {
  bookId: string;
  revision: number;
  expected: Expected;
  leaseId: string;
};

/** Closed deferred vocabulary; `annotation-conflict` defers a whole publication. */
export const DEFERRED_REASONS = [
  'stale-revision',
  'local-divergence',
  'pending-capture',
  'reader-busy',
  'contention',
  'annotation-conflict',
] as const;

/** One deferred reason. */
export type DeferredReason = (typeof DEFERRED_REASONS)[number];

/** Closed refused vocabulary, including distinct recoverability reasons. */
export const REFUSED_REASONS = [
  'stale-review',
  'invalid-selection',
  'invalid-locator',
  'content-absent',
  'already-present',
  'removed',
  'book-conflict',
  'not-recoverable',
  'evidence-stale',
  'only-known-copy',
  'unavailable',
  'cancelled',
  'offline',
  'unsupported-content',
  'journal-limit',
] as const;

/** One refused reason. */
export type RefusedReason = (typeof REFUSED_REASONS)[number];

/** Every reason of the closed Outcome vocabulary. */
export const OUTCOME_REASONS = [...DEFERRED_REASONS, ...REFUSED_REASONS] as const;

/** One Outcome reason. */
export type OutcomeReason = DeferredReason | RefusedReason;

/** Additive materialization outcome for one publication or entity. */
export type Outcome =
  | { kind: 'applied'; revision: number }
  | { kind: 'unchanged'; revision: number }
  | { kind: 'deferred'; reason: DeferredReason }
  | { kind: 'refused'; reason: RefusedReason };

/** Outcome reported for one affected entity. */
export type EntityResult = { entityKey: string; outcome: Outcome };

/** All-or-nothing outcome for one publication projection. */
export type PublicationResult = {
  bookId: string;
  outcome: Outcome;
  entities: EntityResult[];
};

/** Additive foreground materialization report; M3 status fields remain separate. */
export type MaterializationReport = {
  reviewedRevision: number;
  publications: PublicationResult[];
};

/** Revision-bound book review facts. */
export type BookReview = {
  bookId: string;
  revision: number;
  heads: string[];
  expected: Expected;
};

/** Complete alternatives and factual provenance for one conflicted highlight. */
export type AnnotationReview = BookReview & {
  highlightId: string;
  highlightHeads: string[];
  alternatives: {
    operationId: string;
    value: Highlight | null;
    provenance: { parents: string[]; declaredCreatedAt: string | null };
  }[];
};

/** Complete per-device progress candidates with no preselection. */
export type ResumeReview = BookReview & {
  localDeviceId: string;
  localCfi: string | null;
  candidates: {
    deviceId: string;
    operationId: string;
    deviceHeads: string[];
    cfi: string;
    declaredReadAt: string;
    /** Progress fraction 0..1 with at most three decimals, or null for legacy progress. */
    fraction: number | null;
  }[];
};

/** Combined live or tombstone publication projection request. */
export type ProjectRequest = Guard &
  (
    | {
        kind: 'live';
        bookHeadId: string;
        highlightHeads: { highlightId: string; operationId: string }[];
        nextMetadata: BookMetadata;
        nextState: ReadingState | null;
      }
    | { kind: 'tombstone'; bookHeadId: string }
  );

/** Exact-head annotation resolution request. */
export type AnnotationRequest = Guard & {
  bookHeads: string[];
  highlightId: string;
  reviewedHeads: string[];
  resolution: { operationId: string; value: Highlight | null };
};

/** Selective install or redownload request. */
export type InstallRequest = Guard & { bookHeadId: string; encoded: string };

/** Explicit recoverability verification request bound to a foreground ticket. */
export type VerifyRequest = {
  bookId: string;
  revision: number;
  bookHeadId: string;
  runId: string;
};

/** Guarded byte-only eviction request. */
export type EvictRequest = Guard & { evidenceId: string };

/** Guarded global-removal tombstone request. */
export type RemoveRequest = Guard & { reviewedHeads: string[]; operationId: string };

/** Guarded restore request appending a live descendant of the reviewed tombstones. */
export type RestoreRequest = Guard & { reviewedHeads: string[]; operationId: string };

/** Guarded locator-only resume adoption request. */
export type AdoptRequest = Guard & {
  deviceId: string;
  progressId: string;
  deviceHeads: string[];
  cfi: string;
};

/** Reader/mutation admission reply. */
export type LeaseReply =
  | { kind: 'acquired'; leaseId: string }
  | { kind: 'deferred'; reason: 'reader-busy' | 'contention' };

/** Catalog entry with independent availability, visibility and recoverability. */
export type CatalogItem = {
  metadata: BookMetadata;
  content: Availability;
  removed: boolean;
  recoverability:
    | { kind: 'verified'; evidenceId: string }
    | { kind: 'missing' | 'stale' };
  /** How the content first reached this device; absent when native omits it. */
  origin?: 'import' | 'download';
};

/** Offline locator validation result; never inferred from navigation success. */
export type LocatorResolution =
  | { kind: 'resolved'; cfi: string }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

/** Platform-free validator consumed by application composition. */
export interface LocatorValidator {
  resolveLocator(bytes: ArrayBuffer, cfi: string): Promise<LocatorResolution>;
  destroy(): void;
}

/** Lease admission mode. */
export type LeaseMode = 'reader' | 'mutation';

/** Acquire one in-process reader or mutation lease. */
export type AcquireLeaseRequest = { bookId: string; mode: LeaseMode };

/** Release one previously acquired lease token. */
export type ReleaseLeaseRequest = { bookId: string; leaseId: string };

/** Release answer; false on duplicate release. */
export type ReleaseReply = { released: boolean };

/** Leased reader-state write request. */
export type WriteLeasedStateRequest = { leaseId: string; state: ReadingState };

/** Leased reader-state write answer. */
export type WriteLeasedStateReply = { saved: true };

/** Single-book read request for the additive v2 reads. */
export type ReadBookRequest = { bookId: string };

/** Catalog listing answer; contains no BLOB or note text. */
export type CatalogReply = {
  revision: number;
  pendingCapture: boolean;
  items: CatalogItem[];
};

/** Maximum unique head identifiers in any reviewed or parent array. */
export const MAX_HEAD_SET = 128;

/** Existing journal append ceiling; append exceeding it refuses with journal-limit. */
export const MAX_JOURNAL_OPERATIONS = 20000;

/** Existing encoded journal byte ceiling. */
export const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;

/** Largest integer accepted for revisions and generations. */
export const MAX_SAFE_REVISION = Number.MAX_SAFE_INTEGER;

/** Verbatim fixed copy for every closed Outcome reason (spec §5.1). */
export const REASON_MESSAGES: Readonly<Record<OutcomeReason, string>> = {
  'stale-revision': 'Library changed. Review again.',
  'local-divergence': 'Local changes differ. Review again.',
  'pending-capture': 'Some changes are not synchronized yet. Synchronize, then try again.',
  'reader-busy': 'Close the reader and start a fresh action.',
  contention: 'Storage is busy. Start a fresh action.',
  'annotation-conflict': 'A highlight has two versions. Choose one.',
  'stale-review': 'This review is out of date. Review again.',
  'invalid-selection': 'Choose a displayed value or its deletion. Review again.',
  'invalid-locator': 'This reading position cannot be opened.',
  'content-absent': 'Download this book before continuing.',
  'already-present': 'This book is already on this device.',
  removed: strings.reasonRemoved,
  'book-conflict': 'This book has two versions. Choose one.',
  'not-recoverable': 'No verified remote copy is recorded. Keep the local copy.',
  'evidence-stale': 'Remote-copy verification is out of date. Verify again.',
  'only-known-copy': 'This may be the only copy. Keep it on this device.',
  unavailable: 'This action is unavailable.',
  cancelled: 'Action cancelled. Nothing was committed.',
  offline: 'Connection unavailable. Start a fresh action when connected.',
  'unsupported-content': 'This publication is unsupported or protected.',
  'journal-limit': 'Journal capacity reached. Nothing was changed.',
};

/** Fixed copy for non-annotation actions choosing an invalid selection. */
export const GENERAL_INVALID_SELECTION_MESSAGE = 'This selection is invalid. Review again.';

/** Fixed display copy for an applied outcome. */
export const APPLIED_MESSAGE = 'Applied.';

/** Fixed display copy for an unchanged outcome. */
export const UNCHANGED_MESSAGE = 'Already up to date.';

/** Closed error codes produced by contract validation and decoding. */
export type ContractErrorCode = 'invalid-request' | 'journal-limit' | 'storage-error';

function errorMessage(code: ContractErrorCode): string {
  if (code === 'journal-limit') return REASON_MESSAGES['journal-limit'];
  return messageFor(code);
}

/** Sanitized fixed-message error with a closed code; never carries offending input. */
export class ContractError extends Error {
  readonly code: ContractErrorCode;
  constructor(code: ContractErrorCode) {
    super(errorMessage(code));
    this.name = 'ContractError';
    this.code = code;
  }
}

type Reject = (reason: 'structure' | 'limit') => never;

const rejectRequest: Reject = reason => {
  throw new ContractError(reason === 'limit' ? 'journal-limit' : 'invalid-request');
};

const rejectResponse: Reject = () => {
  throw new ContractError('storage-error');
};

const FINGERPRINT = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OPAQUE_ID = /^[\x21-\x7e]{1,128}$/;
const EPUB_FILENAME = /\.epub$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_PUBLICATION_BYTES = 50 * 1024 * 1024;
const MAX_ENCODED_LENGTH = Math.ceil(MAX_PUBLICATION_BYTES / 3) * 4;
const LEASE_DEFERRED_REASONS = ['reader-busy', 'contention'] as const;
const RESTORE_REQUEST_KEYS = [
  'bookId',
  'revision',
  'expected',
  'leaseId',
  'reviewedHeads',
  'operationId',
] as const;
const EXPECTED_KEYS = ['metadata', 'state', 'content', 'removed'] as const;
const RESUME_REVIEW_KEYS = [
  'bookId',
  'revision',
  'heads',
  'expected',
  'localDeviceId',
  'localCfi',
  'candidates',
] as const;
const RESUME_CANDIDATE_KEYS = [
  'deviceId',
  'operationId',
  'deviceHeads',
  'cfi',
  'declaredReadAt',
  'fraction',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  reject: Reject,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) return reject('structure');
  }
}

function parseRecord(value: unknown, reject: Reject): Record<string, unknown> {
  if (!isRecord(value)) return reject('structure');
  return value;
}

function parseArray(value: unknown, reject: Reject): unknown[] {
  if (!Array.isArray(value)) return reject('structure');
  const items: unknown[] = value;
  return items;
}

function parseText(value: unknown, reject: Reject, max: number): string {
  if (typeof value !== 'string' || value.length > max) return reject('structure');
  return value;
}

function parseNullableText(value: unknown, reject: Reject, max: number): string | null {
  if (value === null) return null;
  return parseText(value, reject, max);
}

function parseTimestamp(value: unknown, reject: Reject): string {
  const text = parseText(value, reject, 64);
  if (!Number.isFinite(Date.parse(text))) return reject('structure');
  return text;
}

function parseFingerprint(value: unknown, reject: Reject): string {
  if (typeof value !== 'string' || !FINGERPRINT.test(value)) return reject('structure');
  return value;
}

function parseUuid(value: unknown, reject: Reject): string {
  if (typeof value !== 'string' || !UUID.test(value)) return reject('structure');
  return value;
}

function parseNatural(value: unknown, reject: Reject): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return reject('structure');
  }
  return value;
}

function parseRevision(value: unknown, reject: Reject): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_SAFE_REVISION
  ) {
    return reject('structure');
  }
  return value;
}

function parseHeadArray(value: unknown, reject: Reject): string[] {
  const items = parseArray(value, reject);
  const seen = new Set<string>();
  const heads: string[] = [];
  for (const item of items) {
    const head = parseUuid(item, reject);
    if (seen.has(head)) return reject('structure');
    seen.add(head);
    heads.push(head);
  }
  return heads;
}

function enforceHeadLimit(heads: readonly string[], reject: Reject): void {
  if (heads.length > MAX_HEAD_SET) reject('limit');
}

function parseBookMetadata(value: unknown, reject: Reject): BookMetadata {
  const record = parseRecord(value, reject);
  const id = parseFingerprint(record.id, reject);
  const title = parseText(record.title, reject, 4096);
  const author = parseText(record.author, reject, 4096);
  const filename = parseText(record.filename, reject, 1024);
  if (!EPUB_FILENAME.test(filename)) return reject('structure');
  return { id, title, author, filename };
}

function parseHighlight(value: unknown, reject: Reject): Highlight {
  const record = parseRecord(value, reject);
  const id = parseUuid(record.id, reject);
  const cfi = parseText(record.cfi, reject, 8192);
  const section = parseNatural(record.section, reject);
  const chapter = parseText(record.chapter, reject, 4096);
  const offset = parseNatural(record.offset, reject);
  const text = parseText(record.text, reject, 200000);
  const note = parseText(record.note, reject, 200000);
  const createdAt = parseText(record.createdAt, reject, 64);
  return { id, cfi, section, chapter, offset, text, note, createdAt };
}

/** A stored fraction that breaks the contract reads as unknown, never as a failed state. */
function parseStoredFraction(value: unknown): number | undefined {
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) return undefined;
  return Math.round(value * 1000) / 1000 === value ? value : undefined;
}

/** A review candidate fraction is required: null or 0..1 with at most three decimals. */
function parseFraction(value: unknown, reject: Reject): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) return reject('structure');
  if (Math.round(value * 1000) / 1000 !== value) return reject('structure');
  return value;
}

function parseReadingState(value: unknown, reject: Reject): ReadingState {
  const record = parseRecord(value, reject);
  const id = parseFingerprint(record.id, reject);
  const cfi = parseNullableText(record.cfi, reject, 8192);
  const items = parseArray(record.highlights, reject);
  const seen = new Set<string>();
  const highlights: Highlight[] = [];
  for (const item of items) {
    const parsed = parseHighlight(item, reject);
    if (seen.has(parsed.id)) return reject('structure');
    seen.add(parsed.id);
    highlights.push(parsed);
  }
  const wpm = record.wordsPerMinute;
  if (typeof wpm !== 'number' || !Number.isSafeInteger(wpm) || wpm < 60 || wpm > 800) {
    return reject('structure');
  }
  const state: ReadingState = { id, cfi, highlights, wordsPerMinute: wpm };
  const fraction = parseStoredFraction(record.fraction);
  if (fraction !== undefined) state.fraction = fraction;
  return state;
}

function parseAvailability(value: unknown, reject: Reject): Availability {
  const record = parseRecord(value, reject);
  const kind = record.kind;
  if (kind === 'present') {
    const generation = parseRevision(record.generation, reject);
    const byteLength = record.byteLength;
    if (
      typeof byteLength !== 'number' ||
      !Number.isSafeInteger(byteLength) ||
      byteLength <= 0 ||
      byteLength > MAX_PUBLICATION_BYTES
    ) {
      return reject('structure');
    }
    return { kind, generation, byteLength };
  }
  if (kind === 'absent') {
    const generation = parseRevision(record.generation, reject);
    return { kind, generation };
  }
  return reject('structure');
}

function parseExpected(value: unknown, reject: Reject): Expected {
  const record = parseRecord(value, reject);
  const metadataValue = record.metadata;
  const metadata = metadataValue === null ? null : parseBookMetadata(metadataValue, reject);
  const stateValue = record.state;
  const state = stateValue === null ? null : parseReadingState(stateValue, reject);
  const contentValue = record.content;
  const content = contentValue === null ? null : parseAvailability(contentValue, reject);
  if (typeof record.removed !== 'boolean') return reject('structure');
  if (metadata !== null && state !== null && metadata.id !== state.id) {
    return reject('structure');
  }
  return { metadata, state, content, removed: record.removed };
}

function parseGuardFields(record: Record<string, unknown>, reject: Reject): Guard {
  const bookId = parseFingerprint(record.bookId, reject);
  const revision = parseRevision(record.revision, reject);
  const expected = parseExpected(record.expected, reject);
  const leaseId = parseUuid(record.leaseId, reject);
  if (expected.metadata !== null && expected.metadata.id !== bookId) {
    return reject('structure');
  }
  if (expected.state !== null && expected.state.id !== bookId) {
    return reject('structure');
  }
  return { bookId, revision, expected, leaseId };
}

function parseGuard(value: unknown, reject: Reject): Guard {
  return parseGuardFields(parseRecord(value, reject), reject);
}

function parseDeferredReason(value: unknown, reject: Reject): DeferredReason {
  const found =
    typeof value === 'string' ? DEFERRED_REASONS.find(reason => reason === value) : undefined;
  return found ?? reject('structure');
}

function parseRefusedReason(value: unknown, reject: Reject): RefusedReason {
  const found =
    typeof value === 'string' ? REFUSED_REASONS.find(reason => reason === value) : undefined;
  return found ?? reject('structure');
}

function parseOutcome(value: unknown, reject: Reject): Outcome {
  const record = parseRecord(value, reject);
  if (record.kind === 'applied' || record.kind === 'unchanged') {
    const revision = parseRevision(record.revision, reject);
    return { kind: record.kind, revision };
  }
  if (record.kind === 'deferred') {
    return { kind: 'deferred', reason: parseDeferredReason(record.reason, reject) };
  }
  if (record.kind === 'refused') {
    return { kind: 'refused', reason: parseRefusedReason(record.reason, reject) };
  }
  return reject('structure');
}

function parseEntityResult(value: unknown, reject: Reject): EntityResult {
  const record = parseRecord(value, reject);
  const entityKey = parseText(record.entityKey, reject, 4096);
  if (entityKey === '') return reject('structure');
  return { entityKey, outcome: parseOutcome(record.outcome, reject) };
}

function parsePublicationResult(value: unknown, reject: Reject): PublicationResult {
  const record = parseRecord(value, reject);
  const bookId = parseFingerprint(record.bookId, reject);
  const outcome = parseOutcome(record.outcome, reject);
  const rawEntities = parseArray(record.entities, reject);
  const entities = rawEntities.map(item => parseEntityResult(item, reject));
  return { bookId, outcome, entities };
}

function parseMaterializationReport(value: unknown, reject: Reject): MaterializationReport {
  const record = parseRecord(value, reject);
  const reviewedRevision = parseRevision(record.reviewedRevision, reject);
  const rawPublications = parseArray(record.publications, reject);
  const publications = rawPublications.map(item => parsePublicationResult(item, reject));
  return { reviewedRevision, publications };
}

function parseBookReviewFields(
  record: Record<string, unknown>,
  reject: Reject,
): BookReview {
  const bookId = parseFingerprint(record.bookId, reject);
  const revision = parseRevision(record.revision, reject);
  const heads = parseHeadArray(record.heads, reject);
  const expected = parseExpected(record.expected, reject);
  if (expected.metadata !== null && expected.metadata.id !== bookId) {
    return reject('structure');
  }
  if (expected.state !== null && expected.state.id !== bookId) {
    return reject('structure');
  }
  return { bookId, revision, heads, expected };
}

function parseBookReview(value: unknown, reject: Reject): BookReview {
  const review = parseBookReviewFields(parseRecord(value, reject), reject);
  enforceHeadLimit(review.heads, reject);
  return review;
}

function parseAnnotationReview(value: unknown, reject: Reject): AnnotationReview {
  const record = parseRecord(value, reject);
  const base = parseBookReviewFields(record, reject);
  const highlightId = parseUuid(record.highlightId, reject);
  const highlightHeads = parseHeadArray(record.highlightHeads, reject);
  const rawAlternatives = parseArray(record.alternatives, reject);
  const seen = new Set<string>();
  const parentArrays: string[][] = [];
  const alternatives: AnnotationReview['alternatives'] = [];
  for (const item of rawAlternatives) {
    const entry = parseRecord(item, reject);
    const operationId = parseUuid(entry.operationId, reject);
    if (seen.has(operationId)) return reject('structure');
    seen.add(operationId);
    const value = entry.value === null ? null : parseHighlight(entry.value, reject);
    if (value !== null && value.id !== highlightId) return reject('structure');
    const provenance = parseRecord(entry.provenance, reject);
    const parents = parseHeadArray(provenance.parents, reject);
    const declaredCreatedAt =
      provenance.declaredCreatedAt === null
        ? null
        : parseTimestamp(provenance.declaredCreatedAt, reject);
    parentArrays.push(parents);
    alternatives.push({
      operationId,
      value,
      provenance: { parents, declaredCreatedAt },
    });
  }
  enforceHeadLimit(base.heads, reject);
  enforceHeadLimit(highlightHeads, reject);
  for (const parents of parentArrays) enforceHeadLimit(parents, reject);
  return { ...base, highlightId, highlightHeads, alternatives };
}

function parseResumeReview(value: unknown, reject: Reject): ResumeReview {
  const record = parseRecord(value, reject);
  rejectUnknownKeys(record, RESUME_REVIEW_KEYS, reject);
  const base = parseBookReviewFields(record, reject);
  const localDeviceId = parseUuid(record.localDeviceId, reject);
  const localCfi = parseNullableText(record.localCfi, reject, 8192);
  const rawCandidates = parseArray(record.candidates, reject);
  const deviceHeadArrays: string[][] = [];
  const candidates: ResumeReview['candidates'] = [];
  for (const item of rawCandidates) {
    const entry = parseRecord(item, reject);
    rejectUnknownKeys(entry, RESUME_CANDIDATE_KEYS, reject);
    const deviceId = parseUuid(entry.deviceId, reject);
    const operationId = parseUuid(entry.operationId, reject);
    const deviceHeads = parseHeadArray(entry.deviceHeads, reject);
    const cfi = parseText(entry.cfi, reject, 8192);
    const declaredReadAt = parseTimestamp(entry.declaredReadAt, reject);
    const fraction = parseFraction(entry.fraction, reject);
    deviceHeadArrays.push(deviceHeads);
    candidates.push({ deviceId, operationId, deviceHeads, cfi, declaredReadAt, fraction });
  }
  enforceHeadLimit(base.heads, reject);
  for (const deviceHeads of deviceHeadArrays) enforceHeadLimit(deviceHeads, reject);
  return { ...base, localDeviceId, localCfi, candidates };
}

function parseProjectRequest(value: unknown, reject: Reject): ProjectRequest {
  const record = parseRecord(value, reject);
  const base = parseGuardFields(record, reject);
  if (record.kind === 'live') {
    const bookHeadId = parseUuid(record.bookHeadId, reject);
    const rawHeads = parseArray(record.highlightHeads, reject);
    const highlightIds = new Set<string>();
    const operationIds = new Set<string>();
    const highlightHeads: { highlightId: string; operationId: string }[] = [];
    for (const item of rawHeads) {
      const entry = parseRecord(item, reject);
      const highlightId = parseUuid(entry.highlightId, reject);
      const operationId = parseUuid(entry.operationId, reject);
      if (highlightIds.has(highlightId) || operationIds.has(operationId)) {
        return reject('structure');
      }
      highlightIds.add(highlightId);
      operationIds.add(operationId);
      highlightHeads.push({ highlightId, operationId });
    }
    const nextMetadata = parseBookMetadata(record.nextMetadata, reject);
    if (nextMetadata.id !== base.bookId) return reject('structure');
    const rawNextState = record.nextState;
    const nextState = rawNextState === null ? null : parseReadingState(rawNextState, reject);
    if (nextState !== null && nextState.id !== base.bookId) return reject('structure');
    return { ...base, kind: 'live', bookHeadId, highlightHeads, nextMetadata, nextState };
  }
  if (record.kind === 'tombstone') {
    const bookHeadId = parseUuid(record.bookHeadId, reject);
    return { ...base, kind: 'tombstone', bookHeadId };
  }
  return reject('structure');
}

function parseAnnotationRequest(value: unknown, reject: Reject): AnnotationRequest {
  const record = parseRecord(value, reject);
  const base = parseGuardFields(record, reject);
  const bookHeads = parseHeadArray(record.bookHeads, reject);
  const highlightId = parseUuid(record.highlightId, reject);
  const reviewedHeads = parseHeadArray(record.reviewedHeads, reject);
  const resolution = parseRecord(record.resolution, reject);
  const operationId = parseUuid(resolution.operationId, reject);
  const value0 = resolution.value === null ? null : parseHighlight(resolution.value, reject);
  enforceHeadLimit(bookHeads, reject);
  enforceHeadLimit(reviewedHeads, reject);
  return {
    ...base,
    bookHeads,
    highlightId,
    reviewedHeads,
    resolution: { operationId, value: value0 },
  };
}

function parseInstallRequest(value: unknown, reject: Reject): InstallRequest {
  const record = parseRecord(value, reject);
  const base = parseGuardFields(record, reject);
  const bookHeadId = parseUuid(record.bookHeadId, reject);
  const encoded = record.encoded;
  if (
    typeof encoded !== 'string' ||
    encoded.length === 0 ||
    encoded.length > MAX_ENCODED_LENGTH ||
    encoded.length % 4 !== 0 ||
    !BASE64.test(encoded)
  ) {
    return reject('structure');
  }
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const decodedLength = (encoded.length / 4) * 3 - padding;
  if (decodedLength <= 0 || decodedLength > MAX_PUBLICATION_BYTES) return reject('structure');
  return { ...base, bookHeadId, encoded };
}

function parseVerifyRequest(value: unknown, reject: Reject): VerifyRequest {
  const record = parseRecord(value, reject);
  const bookId = parseFingerprint(record.bookId, reject);
  const revision = parseRevision(record.revision, reject);
  const bookHeadId = parseUuid(record.bookHeadId, reject);
  const runId = record.runId;
  if (typeof runId !== 'string' || !OPAQUE_ID.test(runId)) return reject('structure');
  return { bookId, revision, bookHeadId, runId };
}

function parseEvictRequest(value: unknown, reject: Reject): EvictRequest {
  const record = parseRecord(value, reject);
  const base = parseGuardFields(record, reject);
  const evidenceId = parseUuid(record.evidenceId, reject);
  return { ...base, evidenceId };
}

function parseRemoveRequest(value: unknown, reject: Reject): RemoveRequest {
  const record = parseRecord(value, reject);
  const base = parseGuardFields(record, reject);
  const reviewedHeads = parseHeadArray(record.reviewedHeads, reject);
  const operationId = parseUuid(record.operationId, reject);
  enforceHeadLimit(reviewedHeads, reject);
  return { ...base, reviewedHeads, operationId };
}

function parseRestoreRequest(value: unknown, reject: Reject): RestoreRequest {
  const record = parseRecord(value, reject);
  rejectUnknownKeys(record, RESTORE_REQUEST_KEYS, reject);
  rejectUnknownKeys(parseRecord(record.expected, reject), EXPECTED_KEYS, reject);
  const base = parseGuardFields(record, reject);
  const reviewedHeads = parseHeadArray(record.reviewedHeads, reject);
  if (reviewedHeads.length === 0) return reject('structure');
  const operationId = parseUuid(record.operationId, reject);
  enforceHeadLimit(reviewedHeads, reject);
  return { ...base, reviewedHeads, operationId };
}

function parseAdoptRequest(value: unknown, reject: Reject): AdoptRequest {
  const record = parseRecord(value, reject);
  const base = parseGuardFields(record, reject);
  const deviceId = parseUuid(record.deviceId, reject);
  const progressId = parseUuid(record.progressId, reject);
  const deviceHeads = parseHeadArray(record.deviceHeads, reject);
  const cfi = parseText(record.cfi, reject, 8192);
  enforceHeadLimit(deviceHeads, reject);
  return { ...base, deviceId, progressId, deviceHeads, cfi };
}

function parseAcquireLeaseRequest(value: unknown, reject: Reject): AcquireLeaseRequest {
  const record = parseRecord(value, reject);
  const bookId = parseFingerprint(record.bookId, reject);
  const mode = record.mode;
  if (mode !== 'reader' && mode !== 'mutation') return reject('structure');
  return { bookId, mode };
}

function parseReleaseLeaseRequest(value: unknown, reject: Reject): ReleaseLeaseRequest {
  const record = parseRecord(value, reject);
  const bookId = parseFingerprint(record.bookId, reject);
  const leaseId = parseUuid(record.leaseId, reject);
  return { bookId, leaseId };
}

function parseWriteLeasedStateRequest(value: unknown, reject: Reject): WriteLeasedStateRequest {
  const record = parseRecord(value, reject);
  const leaseId = parseUuid(record.leaseId, reject);
  const state = parseReadingState(record.state, reject);
  // Reads drop a malformed fraction; a write must not silently lose it.
  if (parseRecord(record.state, reject).fraction !== undefined && state.fraction === undefined) {
    return reject('structure');
  }
  return { leaseId, state };
}

function parseReadBookRequest(value: unknown, reject: Reject): ReadBookRequest {
  const record = parseRecord(value, reject);
  return { bookId: parseFingerprint(record.bookId, reject) };
}

function parseLeaseReply(value: unknown, reject: Reject): LeaseReply {
  const record = parseRecord(value, reject);
  if (record.kind === 'acquired') {
    return { kind: 'acquired', leaseId: parseUuid(record.leaseId, reject) };
  }
  if (record.kind === 'deferred') {
    const reason =
      typeof record.reason === 'string'
        ? LEASE_DEFERRED_REASONS.find(item => item === record.reason)
        : undefined;
    if (reason === undefined) return reject('structure');
    return { kind: 'deferred', reason };
  }
  return reject('structure');
}

function parseReleaseReply(value: unknown, reject: Reject): ReleaseReply {
  const record = parseRecord(value, reject);
  if (typeof record.released !== 'boolean') return reject('structure');
  return { released: record.released };
}

function parseWriteLeasedStateReply(value: unknown, reject: Reject): WriteLeasedStateReply {
  const record = parseRecord(value, reject);
  if (record.saved !== true) return reject('structure');
  return { saved: true };
}

function parseCatalogItem(value: unknown, reject: Reject): CatalogItem {
  const record = parseRecord(value, reject);
  const metadata = parseBookMetadata(record.metadata, reject);
  const content = parseAvailability(record.content, reject);
  if (typeof record.removed !== 'boolean') return reject('structure');
  const recoverabilityRecord = parseRecord(record.recoverability, reject);
  let recoverability: CatalogItem['recoverability'];
  if (recoverabilityRecord.kind === 'verified') {
    recoverability = {
      kind: 'verified',
      evidenceId: parseUuid(recoverabilityRecord.evidenceId, reject),
    };
  } else if (recoverabilityRecord.kind === 'missing') {
    recoverability = { kind: 'missing' };
  } else if (recoverabilityRecord.kind === 'stale') {
    recoverability = { kind: 'stale' };
  } else {
    return reject('structure');
  }
  const item: CatalogItem = { metadata, content, removed: record.removed, recoverability };
  if (record.origin === undefined) return item;
  if (record.origin !== 'import' && record.origin !== 'download') return reject('structure');
  return { ...item, origin: record.origin };
}

function parseCatalogReply(value: unknown, reject: Reject): CatalogReply {
  const record = parseRecord(value, reject);
  const revision = parseRevision(record.revision, reject);
  if (typeof record.pendingCapture !== 'boolean') return reject('structure');
  const rawItems = parseArray(record.items, reject);
  const items = rawItems.map(item => parseCatalogItem(item, reject));
  return { revision, pendingCapture: record.pendingCapture, items };
}

function parseLocatorResolution(value: unknown, reject: Reject): LocatorResolution {
  const record = parseRecord(value, reject);
  if (record.kind === 'resolved') {
    const cfi = parseText(record.cfi, reject, 8192);
    if (cfi === '') return reject('structure');
    return { kind: 'resolved', cfi };
  }
  if (record.kind === 'invalid') return { kind: 'invalid' };
  if (record.kind === 'unavailable') return { kind: 'unavailable' };
  return reject('structure');
}

/** Validates an acquire-lease request; malformed input is `invalid-request`. */
export function validateAcquireLeaseRequest(value: unknown): AcquireLeaseRequest {
  return parseAcquireLeaseRequest(value, rejectRequest);
}

/** Encodes an acquire-lease request inside the `{input}` IPC envelope. */
export function encodeAcquireLeaseRequest(value: unknown): { input: AcquireLeaseRequest } {
  return { input: validateAcquireLeaseRequest(value) };
}

/** Validates a release-lease request; malformed input is `invalid-request`. */
export function validateReleaseLeaseRequest(value: unknown): ReleaseLeaseRequest {
  return parseReleaseLeaseRequest(value, rejectRequest);
}

/** Encodes a release-lease request inside the `{input}` IPC envelope. */
export function encodeReleaseLeaseRequest(value: unknown): { input: ReleaseLeaseRequest } {
  return { input: validateReleaseLeaseRequest(value) };
}

/** Validates a leased reading-state write request. */
export function validateWriteLeasedStateRequest(value: unknown): WriteLeasedStateRequest {
  return parseWriteLeasedStateRequest(value, rejectRequest);
}

/** Encodes a leased reading-state write inside the `{input}` IPC envelope. */
export function encodeWriteLeasedStateRequest(value: unknown): {
  input: WriteLeasedStateRequest;
} {
  return { input: validateWriteLeasedStateRequest(value) };
}

/** Validates a single-book v2 read request. */
export function validateReadBookRequest(value: unknown): ReadBookRequest {
  return parseReadBookRequest(value, rejectRequest);
}

/** Encodes a single-book v2 read inside the `{input}` IPC envelope. */
export function encodeReadBookRequest(value: unknown): { input: ReadBookRequest } {
  return { input: validateReadBookRequest(value) };
}

/** Validates a combined publication projection request. */
export function validateProjectRequest(value: unknown): ProjectRequest {
  return parseProjectRequest(value, rejectRequest);
}

/** Encodes a combined publication projection inside the `{input}` IPC envelope. */
export function encodeProjectRequest(value: unknown): { input: ProjectRequest } {
  return { input: validateProjectRequest(value) };
}

/** Validates an annotation resolution request. */
export function validateAnnotationRequest(value: unknown): AnnotationRequest {
  return parseAnnotationRequest(value, rejectRequest);
}

/** Encodes an annotation resolution inside the `{input}` IPC envelope. */
export function encodeAnnotationRequest(value: unknown): { input: AnnotationRequest } {
  return { input: validateAnnotationRequest(value) };
}

/** Validates a selective install or redownload request. */
export function validateInstallRequest(value: unknown): InstallRequest {
  return parseInstallRequest(value, rejectRequest);
}

/** Encodes a selective install or redownload inside the `{input}` IPC envelope. */
export function encodeInstallRequest(value: unknown): { input: InstallRequest } {
  return { input: validateInstallRequest(value) };
}

/** Validates an explicit recoverability verification request. */
export function validateVerifyRequest(value: unknown): VerifyRequest {
  return parseVerifyRequest(value, rejectRequest);
}

/** Encodes a recoverability verification inside the `{input}` IPC envelope. */
export function encodeVerifyRequest(value: unknown): { input: VerifyRequest } {
  return { input: validateVerifyRequest(value) };
}

/** Validates a guarded eviction request. */
export function validateEvictRequest(value: unknown): EvictRequest {
  return parseEvictRequest(value, rejectRequest);
}

/** Encodes a guarded eviction inside the `{input}` IPC envelope. */
export function encodeEvictRequest(value: unknown): { input: EvictRequest } {
  return { input: validateEvictRequest(value) };
}

/** Validates a guarded global-removal request. */
export function validateRemoveRequest(value: unknown): RemoveRequest {
  return parseRemoveRequest(value, rejectRequest);
}

/** Encodes a guarded global-removal request inside the `{input}` IPC envelope. */
export function encodeRemoveRequest(value: unknown): { input: RemoveRequest } {
  return { input: validateRemoveRequest(value) };
}

/** Validates a guarded restore request. */
export function validateRestoreRequest(value: unknown): RestoreRequest {
  return parseRestoreRequest(value, rejectRequest);
}

/** Encodes a guarded restore request inside the `{input}` IPC envelope. */
export function encodeRestoreRequest(value: unknown): { input: RestoreRequest } {
  return { input: validateRestoreRequest(value) };
}

/** Validates a guarded locator-only resume adoption request. */
export function validateAdoptRequest(value: unknown): AdoptRequest {
  return parseAdoptRequest(value, rejectRequest);
}

/** Encodes a resume adoption inside the `{input}` IPC envelope. */
export function encodeAdoptRequest(value: unknown): { input: AdoptRequest } {
  return { input: validateAdoptRequest(value) };
}

/** Decodes a native availability; malformed or unknown shapes are `storage-error`. */
export function decodeAvailability(value: unknown): Availability {
  return parseAvailability(value, rejectResponse);
}

/** Decodes expected local rows. */
export function decodeExpected(value: unknown): Expected {
  return parseExpected(value, rejectResponse);
}

/** Decodes a shared guard. */
export function decodeGuard(value: unknown): Guard {
  return parseGuard(value, rejectResponse);
}

/** Decodes one closed outcome, rejecting unknown variants and reasons as storage-error. */
export function decodeOutcome(value: unknown): Outcome {
  return parseOutcome(value, rejectResponse);
}

/** Decodes one entity result. */
export function decodeEntityResult(value: unknown): EntityResult {
  return parseEntityResult(value, rejectResponse);
}

/** Decodes one publication result. */
export function decodePublicationResult(value: unknown): PublicationResult {
  return parsePublicationResult(value, rejectResponse);
}

/** Decodes a materialization report. */
export function decodeMaterializationReport(value: unknown): MaterializationReport {
  return parseMaterializationReport(value, rejectResponse);
}

/** Decodes a book review. */
export function decodeBookReview(value: unknown): BookReview {
  return parseBookReview(value, rejectResponse);
}

/** Decodes an annotation review. */
export function decodeAnnotationReview(value: unknown): AnnotationReview {
  return parseAnnotationReview(value, rejectResponse);
}

/** Decodes a resume review. */
export function decodeResumeReview(value: unknown): ResumeReview {
  return parseResumeReview(value, rejectResponse);
}

/** Decodes a lease admission reply. */
export function decodeLeaseReply(value: unknown): LeaseReply {
  return parseLeaseReply(value, rejectResponse);
}

/** Decodes a catalog item. */
export function decodeCatalogItem(value: unknown): CatalogItem {
  return parseCatalogItem(value, rejectResponse);
}

/** Decodes a catalog listing reply. */
export function decodeCatalogReply(value: unknown): CatalogReply {
  return parseCatalogReply(value, rejectResponse);
}

/** Decodes a locator validation resolution. */
export function decodeLocatorResolution(value: unknown): LocatorResolution {
  return parseLocatorResolution(value, rejectResponse);
}

/** Decodes a reading state reply. */
export function decodeReadingState(value: unknown): ReadingState {
  return parseReadingState(value, rejectResponse);
}

/** Decodes a lease release reply. */
export function decodeReleaseReply(value: unknown): ReleaseReply {
  return parseReleaseReply(value, rejectResponse);
}

/** Decodes a leased reading-state write reply. */
export function decodeWriteLeasedStateReply(value: unknown): WriteLeasedStateReply {
  return parseWriteLeasedStateReply(value, rejectResponse);
}

/** Returns the fixed copy for one closed reason. */
export function reasonMessage(reason: OutcomeReason): string {
  return REASON_MESSAGES[reason];
}

/** Returns the fixed display message for one outcome. */
export function outcomeMessage(outcome: Outcome): string {
  switch (outcome.kind) {
    case 'applied':
      return APPLIED_MESSAGE;
    case 'unchanged':
      return UNCHANGED_MESSAGE;
    case 'deferred':
      return REASON_MESSAGES[outcome.reason];
    case 'refused':
      return REASON_MESSAGES[outcome.reason];
  }
}

/** Returns the annotation or general invalid-selection copy for the action. */
export function selectionMessage(annotation: boolean): string {
  return annotation
    ? REASON_MESSAGES['invalid-selection']
    : GENERAL_INVALID_SELECTION_MESSAGE;
}

/** Validates the resulting journal append size; over-limit is `journal-limit`. */
export function validateJournalCapacity(operationCount: number, byteLength: number): void {
  if (
    !Number.isSafeInteger(operationCount) ||
    operationCount < 0 ||
    !Number.isSafeInteger(byteLength) ||
    byteLength < 0
  ) {
    throw new ContractError('invalid-request');
  }
  if (operationCount > MAX_JOURNAL_OPERATIONS || byteLength > MAX_JOURNAL_BYTES) {
    throw new ContractError('journal-limit');
  }
}

/** Semantic metadata comparison, independent of JSON key order. */
export function sameBookMetadata(
  left: BookMetadata | null,
  right: BookMetadata | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.author === right.author &&
    left.filename === right.filename
  );
}

/** Semantic highlight comparison across every field, including null absence. */
export function sameHighlight(left: Highlight | null, right: Highlight | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.id === right.id &&
    left.cfi === right.cfi &&
    left.section === right.section &&
    left.chapter === right.chapter &&
    left.offset === right.offset &&
    left.text === right.text &&
    left.note === right.note &&
    left.createdAt === right.createdAt
  );
}

/** Semantic reading-state comparison; absent state differs from a default state. */
export function sameReadingState(
  left: ReadingState | null,
  right: ReadingState | null,
): boolean {
  if (left === null || right === null) return left === right;
  if (
    left.id !== right.id ||
    left.cfi !== right.cfi ||
    left.wordsPerMinute !== right.wordsPerMinute ||
    left.fraction !== right.fraction
  ) {
    return false;
  }
  if (left.highlights.length !== right.highlights.length) return false;
  const byId = new Map(left.highlights.map(item => [item.id, item]));
  if (byId.size !== left.highlights.length) return false;
  const seen = new Set<string>();
  for (const item of right.highlights) {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    if (!sameHighlight(byId.get(item.id) ?? null, item)) return false;
  }
  return true;
}

function sameAvailability(left: Availability | null, right: Availability | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.kind !== right.kind || left.generation !== right.generation) return false;
  if (left.kind === 'present' && right.kind === 'present') {
    return left.byteLength === right.byteLength;
  }
  return true;
}

/** Semantic expected-row comparison; null content/state differs from explicit values. */
export function sameExpected(left: Expected, right: Expected): boolean {
  return (
    sameBookMetadata(left.metadata, right.metadata) &&
    sameReadingState(left.state, right.state) &&
    sameAvailability(left.content, right.content) &&
    left.removed === right.removed
  );
}
