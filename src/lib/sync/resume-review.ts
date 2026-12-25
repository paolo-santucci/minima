/* SPDX-License-Identifier: MPL-2.0 */
import { emptyState, type ReadingState } from '../model';
import type { LibraryStrings } from '../strings';
import { heads, mergeJournals, type Journal, type Operation } from './journal';
import {
  MAX_HEAD_SET,
  MAX_SAFE_REVISION,
  sameExpected,
  type AdoptRequest,
  type DeferredReason,
  type Expected,
  type Outcome,
  type RefusedReason,
  type ResumeReview,
} from './materialization-contract';

/** Inputs for one read-only resume review snapshot. */
export interface ResumeReviewInput {
  bookId: string;
  revision: number;
  expected: Expected;
  localDeviceId: string;
  localCfi: string | null;
  journal: Journal;
  /** Operations of the positions the reader already chose between on this device. */
  answered?: ReadonlySet<string>;
}

/** Complete current progress head facts for one device. */
export interface DeviceHeadFacts {
  deviceId: string;
  heads: string[];
}

/** Review result: contract review plus complete head facts and local keep-local choice. */
export interface ResumeReviewResult {
  review: ResumeReview;
  deviceHeads: DeviceHeadFacts[];
  keepLocal: { deviceId: string; cfi: string | null };
  /**
   * What the resume dialog may offer; never a ranking or a preselection.
   * 'multiple': more than one usable position, and at least one of another device is still
   * a question. 'single-remote': this device has no position and exactly one usable
   * position, from another device, exists.
   */
  offer: ResumeOffer;
}

/** Closed set of resume offers. */
export type ResumeOffer = 'none' | 'single-remote' | 'multiple';

/** Explicit choice of one displayed review candidate. */
export interface ResumeSelection {
  deviceId: string;
  progressId: string;
  deviceHeads: string[];
  cfi: string;
}

/** Current canonical snapshot compared when planning adoption. */
export interface ResumeAdoptionSnapshot {
  bookId: string;
  revision: number;
  journal: Journal;
  observed: Readonly<Record<string, string>>;
  expected: Expected;
  leaseId: string;
  pendingCapture: boolean;
  readerBusy: boolean;
}

/** Review, explicit selection and current snapshot for adoption planning. */
export interface ResumeAdoptionInput {
  review: ResumeReview;
  selection: ResumeSelection;
  snapshot: ResumeAdoptionSnapshot;
}

/** Ordinary state-trigger staging for later capture; never an immediate operation. */
export interface ResumeCaptureStaging {
  kind: 'ordinary-capture';
  immediateOperation: null;
  laterCaptureParent: string | null;
}

/** Locator-only adoption plan or a closed non-write outcome. */
export type ResumeAdoptionResult =
  | {
      kind: 'adopt';
      request: AdoptRequest;
      nextState: ReadingState;
      nextRevision: number;
      staging: ResumeCaptureStaging;
    }
  | { kind: 'outcome'; outcome: Outcome };

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FINGERPRINT = /^[a-f0-9]{64}$/;
const MAX_CFI_BYTES = 8192;

function refused(reason: RefusedReason): ResumeAdoptionResult {
  return { kind: 'outcome', outcome: { kind: 'refused', reason } };
}

function deferred(reason: DeferredReason): ResumeAdoptionResult {
  return { kind: 'outcome', outcome: { kind: 'deferred', reason } };
}

function checkHeadSet(value: unknown): 'ok' | 'invalid' | 'limit' {
  if (!Array.isArray(value)) return 'invalid';
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !UUID.test(item) || seen.has(item)) return 'invalid';
    seen.add(item);
  }
  return value.length > MAX_HEAD_SET ? 'limit' : 'ok';
}

function sameHeadSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  if (set.size !== left.length) return false;
  return right.every(id => set.has(id));
}

/** Split on commas outside assertions; every part is validated separately. */
function splitCfiParts(inner: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let inAssertion = false;
  let escaped = false;
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (escaped) escaped = false;
    else if (char === '^') escaped = inAssertion;
    else if (char === '[') inAssertion = true;
    else if (char === ']') inAssertion = false;
    else if (char === ',' && !inAssertion) {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}

/** Consume one canonical CFI integer (no sign, no leading zero, JS-safe). */
function takeCfiInteger(input: string): { value: number; rest: string } | null {
  const digits = /^(?:0|[1-9][0-9]*)/.exec(input)?.[0];
  if (digits === undefined) return null;
  const rest = input.slice(digits.length);
  const value = Number(digits);
  if (/^[0-9]/.test(rest) || !Number.isSafeInteger(value)) return null;
  return { value, rest };
}

/** Consume an optional bracketed assertion; `^` escapes the following character. */
function skipCfiAssertion(input: string): string | null {
  if (!input.startsWith('[')) return input;
  // Ends at the first unescaped `]`; running out of input is unterminated.
  for (let index = 1; index < input.length; index++) {
    const char = input[index];
    if (char === '^') index++;
    else if (char === ']') return input.slice(index + 1);
    else if (char === '[' || char === '(' || char === ')' || char === ',' || char < ' ') return null;
  }
  return null;
}

function isCfiOffset(input: string): boolean {
  if (!input.startsWith(':')) return false;
  const offset = takeCfiInteger(input.slice(1));
  return offset !== null && skipCfiAssertion(offset.rest) === '';
}

/** `/step` runs, joined across documents by `!`, optionally ending in an offset. */
function isCfiPath(path: string): boolean {
  let rest = path;
  // Each iteration consumes one step, so the walk ends with the input.
  for (;;) {
    const step = rest.startsWith('/') ? takeCfiInteger(rest.slice(1)) : null;
    if (step === null || step.value === 0) return false;
    const after = skipCfiAssertion(step.rest);
    if (after === null) return false;
    if (after === '') return true;
    if (after.startsWith('/')) rest = after;
    else if (after.startsWith('!')) rest = after.slice(1);
    else return isCfiOffset(after);
  }
}

/**
 * Validates point and `parent,start,end` range CFI syntax only, under the same
 * rules as the native adoption check; target resolution remains a separate engine
 * boundary.
 */
export function isValidCfiSyntax(cfi: string): boolean {
  if (typeof cfi !== 'string' || new TextEncoder().encode(cfi).length > MAX_CFI_BYTES) return false;
  if (!cfi.startsWith('epubcfi(') || !cfi.endsWith(')')) return false;
  const [parent, start, end, ...extra] = splitCfiParts(cfi.slice('epubcfi('.length, -1));
  if (start === undefined) return isCfiPath(parent);
  if (end === undefined || extra.length > 0) return false;
  // The engine emits an empty side when one boundary is the parent itself.
  if (start === '' && end === '') return false;
  return isCfiPath(parent) &&
    [start, end].every(side => side === '' || isCfiPath(side));
}

function sortedDeviceOperations(operations: readonly Operation[]): Operation[] {
  return [...operations].sort((left, right) => left.id.localeCompare(right.id));
}

/** Build a read-only per-device progress review without ranking or preselection. */
export function buildResumeReview(input: ResumeReviewInput): ResumeReviewResult {
  if (!FINGERPRINT.test(input.bookId)) throw new Error('Invalid publication identity');
  const validated = mergeJournals(input.journal);
  const currentHeads = heads(validated);
  const bookHeads = sortedDeviceOperations(currentHeads.get(input.bookId + '/book') ?? [])
    .map(operation => operation.id);
  const prefix = input.bookId + '/progress/';
  const deviceHeads: DeviceHeadFacts[] = [];
  const candidates: ResumeReview['candidates'] = [];

  // Preserve canonical journal order. Identity ordering is presentation stability,
  // never a preference based on declared time, distance or identifier rank.
  for (const [key, operationHeads] of currentHeads) {
    if (!key.startsWith(prefix)) continue;
    const deviceId = key.slice(prefix.length);
    const operations = sortedDeviceOperations(
      operationHeads.filter(operation =>
        operation.kind === 'progress' &&
        operation.bookId === input.bookId &&
        operation.deviceId === deviceId),
    );
    if (operations.length === 0) continue;
    const completeHeads = operations.map(operation => operation.id);
    deviceHeads.push({ deviceId, heads: [...completeHeads] });
    for (const operation of operations) {
      if (operation.kind !== 'progress' || operation.value === null) continue;
      const cfi = operation.value.cfi;
      if (cfi === null || !isValidCfiSyntax(cfi)) continue;
      candidates.push({
        deviceId,
        operationId: operation.id,
        deviceHeads: [...completeHeads],
        cfi,
        declaredReadAt: operation.value.readAt,
        fraction: operation.value.fraction ?? null,
      });
    }
  }

  return {
    review: {
      bookId: input.bookId,
      revision: input.revision,
      heads: bookHeads,
      expected: input.expected,
      localDeviceId: input.localDeviceId,
      localCfi: input.localCfi,
      candidates,
    },
    deviceHeads,
    keepLocal: { deviceId: input.localDeviceId, cfi: input.localCfi },
    offer: resumeOffer(input, candidates),
  };
}

/**
 * Whether a position of another device is worth asking about: the reader has not answered it yet, it is
 * not where this device already is, and this device did not read later. Times only spare a question here;
 * equal or unreadable ones still ask, and they never choose a position.
 */
function isOpenQuestion(
  candidate: ResumeReview['candidates'][number],
  { localCfi, localDeviceId, answered }: ResumeReviewInput,
  localReadAt: number,
): boolean {
  if (candidate.deviceId === localDeviceId || answered?.has(candidate.operationId)) return false;
  if (localCfi === null) return true;
  return candidate.cfi !== localCfi && !(Date.parse(candidate.declaredReadAt) < localReadAt);
}

function resumeOffer(input: ResumeReviewInput, candidates: ResumeReview['candidates']): ResumeOffer {
  const { localCfi, localDeviceId } = input;
  const localReadAt = Math.max(...candidates
    .filter(({ deviceId }) => deviceId === localDeviceId)
    .map(({ declaredReadAt }) => Date.parse(declaredReadAt)));
  if (!candidates.some(candidate => isOpenQuestion(candidate, input, localReadAt))) return 'none';
  if (candidates.length > 1) return 'multiple';
  if (localCfi !== null || candidates.length === 0) return 'none';
  return candidates[0].deviceId === localDeviceId ? 'none' : 'single-remote';
}

/** Position line for a candidate; the fraction is rounded to a whole percent here. */
export function positionText(fraction: number | null, strings: LibraryStrings): string {
  if (fraction === null) return strings.positionSaved;
  return strings.positionThroughBook(Math.round(fraction * 100));
}

/**
 * Label per candidate device. Remote devices are numbered in first-appearance order
 * only when several exist, so a sole remote is never "Device 2".
 */
export function deviceLabels(
  review: Pick<ResumeReview, 'localDeviceId' | 'candidates'>,
  strings: LibraryStrings,
): Record<string, string> {
  const remote = [...new Set(review.candidates
    .map(candidate => candidate.deviceId)
    .filter(deviceId => deviceId !== review.localDeviceId))];
  const labels: Record<string, string> = {};
  for (const { deviceId } of review.candidates) {
    if (deviceId === review.localDeviceId) labels[deviceId] = strings.thisDevice;
    else if (remote.length === 1) labels[deviceId] = strings.anotherDevice;
    else labels[deviceId] = strings.deviceNumbered(remote.indexOf(deviceId) + 1);
  }
  return labels;
}

function reviewDeviceHeads(
  allHeads: Map<string, Operation[]>,
  bookId: string,
  deviceId: string,
): string[] {
  const operations = allHeads.get(bookId + '/progress/' + deviceId) ?? [];
  return sortedDeviceOperations(
    operations.filter(operation =>
      operation.kind === 'progress' &&
      operation.bookId === bookId &&
      operation.deviceId === deviceId),
  ).map(operation => operation.id);
}

/** Plan a locator-only resume adoption from one reviewed selection.
 *  Only the CFI and its fraction change; later ordinary capture parents this device's observed
 *  progress head rather than the selected remote operation.
 */
export function planResumeAdoption(input: ResumeAdoptionInput): ResumeAdoptionResult {
  const { review, selection, snapshot } = input;
  const selectionHeads = checkHeadSet(selection.deviceHeads);
  if (selectionHeads === 'invalid') return refused('invalid-selection');
  if (selectionHeads === 'limit') return refused('journal-limit');
  if (
    !UUID.test(selection.deviceId) ||
    !UUID.test(selection.progressId) ||
    typeof selection.cfi !== 'string'
  ) {
    return refused('invalid-selection');
  }
  const reviewedBookHeads = checkHeadSet(review.heads);
  if (reviewedBookHeads === 'invalid') return refused('invalid-selection');
  if (reviewedBookHeads === 'limit') return refused('journal-limit');

  if (snapshot.readerBusy) return deferred('reader-busy');
  if (review.bookId !== snapshot.bookId) return refused('stale-review');
  if (snapshot.revision !== review.revision) return refused('stale-review');
  if (snapshot.pendingCapture) return deferred('pending-capture');

  const validated = mergeJournals(snapshot.journal);
  const allHeads = heads(validated);
  const currentBookHeads = sortedDeviceOperations(allHeads.get(snapshot.bookId + '/book') ?? [])
    .map(operation => operation.id);
  if (currentBookHeads.length > MAX_HEAD_SET) return refused('journal-limit');
  if (snapshot.expected.removed || review.expected.removed) return refused('removed');
  if (currentBookHeads.length > 1 || review.heads.length > 1) return refused('book-conflict');
  const content = snapshot.expected.content;
  if (content === null || content.kind !== 'present') return refused('content-absent');
  if (snapshot.expected.metadata === null) return refused('unavailable');
  if (!sameExpected(review.expected, snapshot.expected)) return deferred('local-divergence');
  if (!sameHeadSet(currentBookHeads, review.heads)) return refused('stale-review');

  const currentDeviceHeads = reviewDeviceHeads(allHeads, snapshot.bookId, selection.deviceId);
  if (currentDeviceHeads.length > MAX_HEAD_SET) return refused('journal-limit');
  if (!sameHeadSet(currentDeviceHeads, selection.deviceHeads)) return refused('stale-review');

  const operation = validated.operations.find(item => item.id === selection.progressId);
  if (
    operation === undefined ||
    operation.kind !== 'progress' ||
    operation.bookId !== snapshot.bookId ||
    operation.deviceId !== selection.deviceId ||
    !currentDeviceHeads.includes(selection.progressId) ||
    operation.value === null ||
    operation.value.cfi === null ||
    operation.value.cfi !== selection.cfi
  ) {
    return refused('invalid-selection');
  }

  if (!isValidCfiSyntax(selection.cfi)) return refused('invalid-locator');
  const reviewedCandidate = review.candidates.find(candidate =>
    candidate.deviceId === selection.deviceId &&
    candidate.operationId === selection.progressId);
  if (reviewedCandidate === undefined) return refused('stale-review');
  if (
    reviewedCandidate.cfi !== selection.cfi ||
    !sameHeadSet(reviewedCandidate.deviceHeads, selection.deviceHeads)
  ) {
    return refused('invalid-selection');
  }

  const currentState = snapshot.expected.state;
  if (currentState !== null && currentState.cfi === selection.cfi) {
    return { kind: 'outcome', outcome: { kind: 'unchanged', revision: snapshot.revision } };
  }
  if (snapshot.revision >= MAX_SAFE_REVISION) return refused('journal-limit');

  const nextState: ReadingState = {
    ...(currentState ?? emptyState(snapshot.bookId)),
    cfi: selection.cfi,
  };
  // The fraction belongs to the position: it follows the adopted head, as in native adoption.
  const headFraction = operation.value.fraction;
  if (typeof headFraction === 'number') nextState.fraction = headFraction;
  else delete nextState.fraction;
  const observedKey = snapshot.bookId + '/progress/' + review.localDeviceId;
  const laterCaptureParent = snapshot.observed[observedKey] ?? null;
  const request: AdoptRequest = {
    bookId: snapshot.bookId,
    revision: snapshot.revision,
    expected: snapshot.expected,
    leaseId: snapshot.leaseId,
    deviceId: selection.deviceId,
    progressId: selection.progressId,
    deviceHeads: [...selection.deviceHeads],
    cfi: selection.cfi,
  };
  return {
    kind: 'adopt',
    request,
    nextState,
    nextRevision: snapshot.revision + 1,
    staging: {
      kind: 'ordinary-capture',
      immediateOperation: null,
      laterCaptureParent,
    },
  };
}
