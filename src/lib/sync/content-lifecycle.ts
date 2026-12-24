/* SPDX-License-Identifier: MPL-2.0 */
import { strings } from '../strings';
import {
  DEFERRED_REASONS,
  MAX_HEAD_SET,
  REFUSED_REASONS,
  sameBookMetadata,
  type DeferredReason,
  type Expected,
  type OutcomeReason,
  type RefusedReason,
} from './materialization-contract';
import {
  catalogEntryEligibility,
  catalogReasonMessage,
  type CatalogAvailabilityEntry,
  type CatalogContentState,
} from './catalog-availability';

/** Explicit content lifecycle actions with distinct confirmation copy. */
export type LifecycleAction = 'download' | 'redownload' | 'evict' | 'remove' | 'verify-copy';

/** Content origin used to distinguish only-known-copy from not-recoverable. */
export type ContentOrigin = 'import' | 'download';

/** Control intent: lifecycle controls are siblings outside the row open control. */
export interface LifecycleControlIntent {
  placement: 'outside-row-open-control';
  siblingOfOpen: true;
  mutuallyExclusiveWith: 'evict' | 'remove' | null;
}

/** Confirmation copy for one action, sourced from the en/it catalog. */
function confirmationCopy(action: LifecycleAction, entry: CatalogAvailabilityEntry): {
  title: string;
  consequence: string;
  confirmLabel: string;
} {
  switch (action) {
    case 'download':
      return {
        title:strings.lifecycleDownloadTitle,
        consequence:strings.lifecycleDownloadBody,
        confirmLabel:strings.lifecycleDownloadConfirm,
      };
    case 'redownload':
      return {
        title:strings.lifecycleRedownloadTitle,
        consequence:strings.lifecycleRedownloadBody,
        confirmLabel:strings.lifecycleRedownloadConfirm,
      };
    case 'evict':
      return {
        title:strings.lifecycleEvictTitle,
        consequence:strings.lifecycleEvictBody,
        confirmLabel:strings.lifecycleEvictConfirm,
      };
    case 'remove':
      return {
        title:strings.removeTitle(displayTitle(entry) ?? strings.removedLabel),
        consequence:strings.removeBody,
        confirmLabel:strings.removeConfirm,
      };
    case 'verify-copy':
      return {
        title:strings.lifecycleVerifyTitle,
        consequence:strings.lifecycleVerifyBody,
        confirmLabel:strings.lifecycleVerifyConfirm,
      };
  }
}

function usableTitle(metadata: {title: string; filename: string}): string | null {
  if (metadata.title.trim().length > 0) return metadata.title;
  if (metadata.filename.trim().length > 0) return metadata.filename;
  return null;
}

/** Display title of a catalog entry: local metadata first, then the sole
 * non-null cloud version; the filename is the fallback, and conflicting or
 * deletion-only identities without one title return null. */
export function displayTitle(entry: CatalogAvailabilityEntry): string | null {
  if (entry.localMetadata !== null) return usableTitle(entry.localMetadata);
  const available = entry.versions.flatMap(version => version.metadata === null ? [] : [version.metadata]);
  if (available.length !== 1) return null;
  return usableTitle(available[0]);
}

export type LifecycleRequestPlan =
  | {
      command: 'install_sync_content';
      bookId: string;
      revision: number;
      expected: Expected;
      bookHeadId: string;
    }
  | {
      command: 'redownload_sync_content';
      bookId: string;
      revision: number;
      expected: Expected;
      bookHeadId: string;
    }
  | {
      command: 'evict_sync_content';
      bookId: string;
      revision: number;
      expected: Expected;
      evidenceId: string;
    }
  | {
      command: 'remove_sync_publication';
      bookId: string;
      revision: number;
      expected: Expected;
      reviewedHeads: string[];
    }
  | {
      command: 'verify_sync_recoverability';
      bookId: string;
      revision: number;
      bookHeadId: string;
    };

export interface LifecycleConfirmationPlan {
  action: LifecycleAction;
  bookId: string;
  revision: number;
  title: string;
  consequence: string;
  confirmLabel: string;
  cancelLabel: string;
  siblingControl: LifecycleControlIntent;
  exactHeads: string[];
  request: LifecycleRequestPlan;
}

export type LifecycleDecision =
  | { kind: 'confirm'; plan: LifecycleConfirmationPlan }
  | { kind: 'deferred'; reason: DeferredReason; message: string }
  | { kind: 'refused'; reason: RefusedReason; message: string }
  | { kind: 'unchanged' };

export interface LifecycleInput {
  entry: CatalogAvailabilityEntry;
  revision: number;
  expected: Expected;
  origin?: ContentOrigin;
  readerBusy?: boolean;
  contention?: boolean;
}

export type EvictionEvidenceDecision =
  | { kind: 'verified'; evidenceId: string }
  | {
      kind: 'refused';
      reason: 'evidence-stale' | 'only-known-copy' | 'not-recoverable';
      message: string;
    };

function refused(reason: RefusedReason): LifecycleDecision {
  return {kind:'refused',reason,message:catalogReasonMessage(reason)};
}

function deferred(reason: DeferredReason): LifecycleDecision {
  return {kind:'deferred',reason,message:catalogReasonMessage(reason)};
}

function decisionForReason(reason: OutcomeReason): LifecycleDecision {
  const deferredReason = DEFERRED_REASONS.find(item => item === reason);
  if (deferredReason) return deferred(deferredReason);
  const refusedReason = REFUSED_REASONS.find(item => item === reason);
  return refused(refusedReason ?? 'unavailable');
}

function contentMatchesExpected(
  content: CatalogContentState,
  expected: Expected['content'],
): boolean {
  if (content.kind === 'present') {
    return expected !== null && expected.kind === 'present' &&
      expected.generation === content.generation && expected.byteLength === content.byteLength;
  }
  if (content.kind === 'absent') {
    if (content.generation === null) {
      return expected === null || (expected !== null && expected.kind === 'absent');
    }
    return expected !== null && expected.kind === 'absent' &&
      expected.generation === content.generation;
  }
  return expected === null;
}

function expectedMatchesEntry(entry: CatalogAvailabilityEntry, expected: Expected): boolean {
  if (entry.local === 'native') {
    return sameBookMetadata(expected.metadata,entry.localMetadata) &&
      contentMatchesExpected(entry.content,expected.content) &&
      expected.removed === entry.removed;
  }
  return expected.metadata === null && expected.state === null && expected.content === null &&
    expected.removed === entry.removed;
}

function confirmation(
  action: LifecycleAction,
  input: LifecycleInput,
  request: LifecycleRequestPlan,
  exactHeads: readonly string[],
): LifecycleDecision {
  const copy = confirmationCopy(action,input.entry);
  const mutuallyExclusiveWith = action === 'evict' ? 'remove'
    : action === 'remove' ? 'evict' : null;
  return {
    kind:'confirm',
    plan:{
      action,
      bookId:input.entry.bookId,
      revision:input.revision,
      title:copy.title,
      consequence:copy.consequence,
      confirmLabel:copy.confirmLabel,
      cancelLabel:strings.cancel,
      siblingControl:{
        placement:'outside-row-open-control',
        siblingOfOpen:true,
        mutuallyExclusiveWith,
      },
      exactHeads:[...exactHeads],
      request,
    },
  };
}

function planTransfer(input: LifecycleInput, requested: 'download' | 'redownload'): LifecycleDecision {
  const eligibility = catalogEntryEligibility(input.entry);
  if (eligibility.transfer.kind === 'none') return decisionForReason(eligibility.transfer.reason);
  if (eligibility.transfer.kind !== requested) return refused('invalid-selection');
  const version = input.entry.versions.length === 1 ? input.entry.versions[0] : undefined;
  if (!version || version.metadata === null) return refused('unavailable');
  const head = eligibility.transfer.bookHeadId;
  const request: LifecycleRequestPlan = requested === 'download'
    ? {
        command:'install_sync_content',
        bookId:input.entry.bookId,
        revision:input.revision,
        expected:input.expected,
        bookHeadId:head,
      }
    : {
        command:'redownload_sync_content',
        bookId:input.entry.bookId,
        revision:input.revision,
        expected:input.expected,
        bookHeadId:head,
      };
  return confirmation(requested,input,request,[head]);
}

function planEviction(input: LifecycleInput): LifecycleDecision {
  const {entry} = input;
  if (entry.removed) return refused('removed');
  if (entry.status === 'conflict') return refused('book-conflict');
  if (entry.status === 'tombstone') return refused('removed');
  if (entry.local !== 'native') return refused('unavailable');
  if (entry.content.kind !== 'present') {
    return refused(entry.content.kind === 'absent' ? 'content-absent' : 'unavailable');
  }
  const evidence = classifyEvictionEvidence(entry,input.origin ?? entry.origin);
  if (evidence.kind === 'refused') return refused(evidence.reason);
  const version = entry.versions.length === 1 ? entry.versions[0] : undefined;
  if (!version) return refused('book-conflict');
  const request: LifecycleRequestPlan = {
    command:'evict_sync_content',
    bookId:entry.bookId,
    revision:input.revision,
    expected:input.expected,
    evidenceId:evidence.evidenceId,
  };
  return confirmation('evict',input,request,[version.operationId]);
}

function validRemovalHeads(entry: CatalogAvailabilityEntry): LifecycleDecision | string[] {
  if (entry.versions.length === 0) return refused('invalid-selection');
  if (entry.versions.length > MAX_HEAD_SET) return refused('journal-limit');
  const heads = entry.versions.map(version => version.operationId);
  if (new Set(heads).size !== heads.length || heads.some(head => head.length === 0)) {
    return refused('invalid-selection');
  }
  return heads;
}

function planRemoval(input: LifecycleInput): LifecycleDecision {
  const {entry} = input;
  if (entry.removed) return {kind:'unchanged'};
  if (entry.local === 'native' && entry.status === 'tombstone') return refused('removed');
  const heads = validRemovalHeads(entry);
  if (!Array.isArray(heads)) return heads;
  if (entry.local !== 'native') {
    if (entry.status === 'tombstone' || entry.versions.every(version => version.metadata === null)) {
      return {kind:'unchanged'};
    }
    if (entry.status === 'conflict') return refused('book-conflict');
  }
  const request: LifecycleRequestPlan = {
    command:'remove_sync_publication',
    bookId:entry.bookId,
    revision:input.revision,
    expected:input.expected,
    reviewedHeads:heads,
  };
  return confirmation('remove',input,request,heads);
}

function planVerification(input: LifecycleInput): LifecycleDecision {
  const {entry} = input;
  if (entry.removed) return refused('removed');
  if (entry.status === 'conflict') return refused('book-conflict');
  if (entry.status === 'tombstone') return refused('removed');
  if (entry.local !== 'native') return refused('unavailable');
  if (entry.content.kind !== 'present') {
    return refused(entry.content.kind === 'absent' ? 'content-absent' : 'unavailable');
  }
  const version = entry.versions.length === 1 ? entry.versions[0] : undefined;
  if (!version || version.metadata === null) return refused('unavailable');
  const request: LifecycleRequestPlan = {
    command:'verify_sync_recoverability',
    bookId:entry.bookId,
    revision:input.revision,
    bookHeadId:version.operationId,
  };
  return confirmation('verify-copy',input,request,[version.operationId]);
}

/** Classify eviction evidence in the exact native order: an existing stale row
 * is evidence-stale (including imports), missing import/unknown proof is
 * only-known-copy, and missing other proof is not-recoverable. */
export function classifyEvictionEvidence(
  entry: Pick<CatalogAvailabilityEntry,'recoverability'>,
  origin: ContentOrigin | undefined,
): EvictionEvidenceDecision {
  if (entry.recoverability.kind === 'verified') {
    return {kind:'verified',evidenceId:entry.recoverability.evidenceId};
  }
  if (entry.recoverability.kind === 'stale') {
    return {kind:'refused',reason:'evidence-stale',message:catalogReasonMessage('evidence-stale')};
  }
  if (origin === 'download') {
    return {kind:'refused',reason:'not-recoverable',message:catalogReasonMessage('not-recoverable')};
  }
  return {kind:'refused',reason:'only-known-copy',message:catalogReasonMessage('only-known-copy')};
}

/** Pure confirmation planner. A decision never starts a transfer or implicit
 * verification; all refusals/deferrals carry fixed closed-vocabulary copy. */
export function planLifecycleConfirmation(
  action: LifecycleAction,
  input: LifecycleInput,
): LifecycleDecision {
  if (input.readerBusy) return deferred('reader-busy');
  if (input.contention) return deferred('contention');
  if (input.entry.pendingCapture) return deferred('pending-capture');
  if (!expectedMatchesEntry(input.entry,input.expected)) return deferred('local-divergence');
  switch (action) {
    case 'download': return planTransfer(input,'download');
    case 'redownload': return planTransfer(input,'redownload');
    case 'evict': return planEviction(input);
    case 'remove': return planRemoval(input);
    case 'verify-copy': return planVerification(input);
  }
  return refused('unavailable');
}
