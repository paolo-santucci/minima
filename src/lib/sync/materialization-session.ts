/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight, ReadingState } from '../model';
import { planAnnotationResolution, planAnnotationReview } from './annotation-review';
import {
  planPublicationProjection,
  type PublicationProjectionPlan,
} from './book-materialization';
import {
  decodeOutcome,
  decodePublicationResult,
  DEFERRED_REASONS,
  REFUSED_REASONS,
  sameExpected,
  sameHighlight,
  type AnnotationRequest,
  type AnnotationReview,
  type EvictRequest,
  type Expected,
  type InstallRequest,
  type LocatorResolution,
  type LocatorValidator,
  type MaterializationReport,
  type Outcome,
  type ProjectRequest,
  type PublicationResult,
  type RemoveRequest,
  type RestoreRequest,
  type ResumeReview,
  type VerifyRequest,
} from './materialization-contract';
import { verifyPublication } from './publications';
import type { RestoreMutationPlan } from './removed-books';
import {
  buildResumeReview,
  planResumeAdoption,
  type ResumeCaptureStaging,
  type ResumeReviewResult,
  type ResumeSelection,
} from './resume-review';
import type { CatalogTransferSelection } from './catalog-availability';
import type {
  LifecycleConfirmationPlan,
  LifecycleRequestPlan,
} from './content-lifecycle';
import type {
  AcquiredRun,
  ForegroundFinishInput,
  ForegroundFinishResult,
  ForegroundTarget,
} from './foreground-session';
import type { Journal } from './journal';
import type {
  BookAccessReply,
  NativeBookLeasePort,
  ReaderSessionGate,
} from './inactive-highlights';
import type { NativeMaterializationIpc } from './native-repository';
import type {
  SelectedTransferResult,
  TransferFlowControl,
} from './selected-book';

/** Maximum coalesced snapshots settled before a fresh canonical snapshot is read. */
export const CAPTURE_SETTLEMENT_LIMIT = 128;

/** Fixed sanitized copy when a committed action could not refresh its surface. */
export const MATERIALIZATION_REFRESH_MESSAGE =
  'The action was committed, but the library could not refresh. Reread to continue.';

const FINGERPRINT = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

/** Fixed copy when a committed action could not release its book lease. */
export const MATERIALIZATION_RELEASE_MESSAGE =
  'The action was committed, but the book could not be released. Restart minima if it stays busy.';

/** Set on a committed result whose lease release failed afterwards. */
export interface LeaseReleaseReport {
  leaseReleaseFailed?: true;
}

/** Fresh canonical snapshot used to plan one publication or annotation review. */
export interface MaterializationSnapshot {
  readonly revision: number;
  readonly expected: Expected;
  readonly journal: Journal;
  readonly observed: Readonly<Record<string, string>>;
  readonly pendingCapture: boolean;
}

/** Native materialization commands consumed by this application slice. */
export type MaterializationCommands = Pick<
  NativeMaterializationIpc,
  'applySyncPublication' | 'resolveSyncAnnotation'
> & Partial<Pick<
  NativeMaterializationIpc,
  | 'installSyncContent'
  | 'redownloadSyncContent'
  | 'verifySyncRecoverability'
  | 'evictSyncContent'
  | 'removeSyncPublication'
  | 'restoreSyncPublication'
  | 'adoptSyncResume'
>>;

/** Injected resume ports: local device identity, one bounded local-only body read and one
 * isolated offline locator validator per confirmed adoption. */
export interface MaterializationResumePorts {
  readonly localDeviceId: () => Promise<string> | string;
  readonly readBody: (bookId: string) => Promise<ArrayBuffer | null>;
  readonly createLocator: () => Promise<LocatorValidator> | LocatorValidator;
  /** Positions of a book the reader already chose between; absent means none. */
  readonly answered?: (bookId: string) => ReadonlySet<string>;
}

/** Explicit confirmed transfer port implemented by `SelectedBookMaterializer.transfer`. */
export interface MaterializationTransferPort {
  transfer(confirmation: {
    selection: CatalogTransferSelection;
    expected: Expected;
    flow: TransferFlowControl;
    signal?: AbortSignal;
  }): Promise<SelectedTransferResult>;
}

/** Existing foreground ticket ports used by explicit verify-copy. */
export interface MaterializationForegroundPorts {
  readonly acquisition: { acquire(requestId: string): Promise<AcquiredRun> };
  readonly cancellation: {
    cancel(target: ForegroundTarget): Promise<{cancelRequested: boolean}>;
  };
  readonly finalization: {
    finish(input: ForegroundFinishInput): Promise<ForegroundFinishResult>;
  };
  readonly nextRequestId: () => string;
}

/** Injected capabilities; the session owns ordering and policy but no platform I/O. */
export interface MaterializationSessionPorts {
  readonly gate: ReaderSessionGate;
  readonly leases: NativeBookLeasePort;
  /** Settle the native catalog schema before capture; performs no state or library migration. */
  readonly settleCatalog: (bookId: string) => Promise<void>;
  readonly capture: (maxSnapshots: number) => Promise<{captured: number; pending: boolean}>;
  readonly snapshot: (bookId: string) => Promise<MaterializationSnapshot>;
  readonly commands: MaterializationCommands;
  readonly refresh: (bookId: string) => Promise<void>;
  readonly transfer?: MaterializationTransferPort;
  readonly foreground?: MaterializationForegroundPorts;
  readonly resume?: MaterializationResumePorts;
  readonly createId?: () => string;
}

/** Application flow generation used to discard late UI callbacks. */
export interface MaterializationFlowControl {
  generation(): number;
  isCurrent(generation: number): boolean;
}

/** Refresh result kept separate from the committed materialization outcome. */
export type MaterializationRefreshResult =
  | {readonly kind: 'not-needed'}
  | {readonly kind: 'refreshed'}
  | {readonly kind: 'failed'; readonly message: string};

/** Result of one explicit projection flow. */
export type ProjectionSessionResult =
  | ({
      readonly kind: 'report';
      readonly report: MaterializationReport;
      readonly refresh: MaterializationRefreshResult;
    } & LeaseReleaseReport)
    | {readonly kind: 'ignored'};

/** One reviewed annotation choice bound to the displayed exact-head review. */
export interface AnnotationResolutionConfirmation {
  readonly review: AnnotationReview;
  readonly value: Highlight | null;
  readonly operationId?: string;
  readonly flow?: MaterializationFlowControl;
}

/** Result of one explicit annotation confirmation. */
export type AnnotationSessionResult =
  | ({
      readonly kind: 'outcome';
      readonly outcome: Outcome;
      readonly refresh: MaterializationRefreshResult;
    } & LeaseReleaseReport)
    | {readonly kind: 'ignored'};

/** One reviewed lifecycle plan explicitly confirmed by the caller. */
export interface LifecycleSessionConfirmation {
  readonly plan: LifecycleConfirmationPlan;
  readonly flow?: MaterializationFlowControl;
}

/** Result of one explicit lifecycle confirmation. */
export type LifecycleSessionResult =
  | ({
      readonly kind: 'outcome';
      readonly outcome: Outcome;
      readonly refresh: MaterializationRefreshResult;
    } & LeaseReleaseReport)
    | {readonly kind: 'ignored'};

/** One displayed resume choice explicitly confirmed by the caller. */
export interface ResumeAdoptionConfirmation {
  readonly review: ResumeReview;
  readonly selection: ResumeSelection;
  readonly flow?: MaterializationFlowControl;
}

/** Planned locator-only adoption facts retained with a committed result. */
export interface ResumeAdoptionApplied {
  readonly nextState: ReadingState;
  readonly nextRevision: number;
  readonly staging: ResumeCaptureStaging;
}

/** Result of one explicit resume adoption confirmation. */
export type ResumeSessionResult =
  | ({
      readonly kind: 'outcome';
      readonly outcome: Outcome;
      readonly refresh: MaterializationRefreshResult;
      readonly adopted?: ResumeAdoptionApplied;
    } & LeaseReleaseReport)
    | {readonly kind: 'ignored'};

interface ActiveVerification {
  readonly requestId: string;
  runId: string | null;
  cancelTask: Promise<boolean> | null;
}

type PrepareResult =
  | {readonly kind: 'ready'; readonly snapshot: MaterializationSnapshot}
  | {
      readonly kind: 'outcome';
      readonly outcome: Outcome;
      readonly reviewedRevision: number;
    }
  | {readonly kind: 'ignored'};

/**
 * Explicit foreground-only materialization orchestration over injected ports.
 *
 * The session acquires the shared per-book mutation lease before settlement and
 * capture, reads a fresh revision-bound snapshot only after capture settles, and
 * commits one combined publication or exact-head annotation resolution through
 * the native command surface. It owns no provider, scheduler or peer feature
 * call; cancellation and dismissal only invalidate flow-local callbacks.
 */
export class MaterializationSession {
  private generationValue = 0;
  private readonly reviews = new Map<string, AnnotationReview>();
  private readonly resumeReviews = new Map<string, ResumeReview>();
  private readonly consumedLifecycle = new WeakSet<LifecycleConfirmationPlan>();
  private readonly inFlightLifecycle = new Set<string>();
  private readonly consumedRestores = new WeakSet<RestoreMutationPlan>();
  private readonly inFlightRestores = new Set<string>();
  private readonly activeVerifications = new Set<ActiveVerification>();
  private readonly defaultFlow: MaterializationFlowControl;
  private transferAbort = new AbortController();

  constructor(private readonly ports: MaterializationSessionPorts) {
    this.defaultFlow = {
      generation: () => this.generationValue,
      isCurrent: value => value === this.generationValue,
    };
  }

  /** Current internal flow generation. */
  generation(): number {
    return this.generationValue;
  }

  /** Whether a previously read generation still belongs to the active flow. */
  isCurrent(generation: number): boolean {
    return generation === this.generationValue;
  }

  /** Invalidates loaded reviews and late callbacks; committed native work stands. */
  dismiss(): void {
    this.generationValue += 1;
    this.transferAbort.abort();
    this.transferAbort = new AbortController();
    this.reviews.clear();
    this.resumeReviews.clear();
    const foreground = this.ports.foreground;
    if (!foreground) return;
    for (const active of this.activeVerifications) {
      void requestForegroundCancellation(foreground, active, activeTarget(active));
    }
  }

  /** Consume one explicit lifecycle confirmation before awaiting, then dispatch
   * the action its pure plan describes. No provider work happens before this
   * call, and a consumed or duplicate confirmation fails closed. */
  async confirmLifecycle(
    confirmation: LifecycleSessionConfirmation,
  ): Promise<LifecycleSessionResult> {
    const plan = confirmation.plan;
    const flow = confirmation.flow ?? this.defaultFlow;
    const generation = flow.generation();
    if (!validLifecyclePlan(plan)) {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const key = lifecycleKey(plan);
    if (this.consumedLifecycle.has(plan) || this.inFlightLifecycle.has(key)) {
      return outcomeResult({kind: 'refused', reason: 'stale-review'});
    }
    // Consume before the first await so duplicate confirms and late callbacks fail closed.
    this.consumedLifecycle.add(plan);
    this.inFlightLifecycle.add(key);
    try {
      if (!flow.isCurrent(generation)) return {kind: 'ignored'};
      switch (plan.action) {
        case 'download':
        case 'redownload':
          return await this.confirmTransfer(plan, flow, generation);
        case 'verify-copy':
          return await this.confirmVerification(plan, flow, generation);
        case 'evict':
          return await this.confirmGuardedMutation(plan, flow, generation, 'evict');
        case 'remove':
          return await this.confirmGuardedMutation(plan, flow, generation, 'remove');
      }
    } finally {
      this.inFlightLifecycle.delete(key);
    }
  }

  /** Plan metadata and every annotation together, then commit one publication. */
  async projectPublication(
    bookId: string,
    flow: MaterializationFlowControl = this.defaultFlow,
  ): Promise<ProjectionSessionResult> {
    if (!FINGERPRINT.test(bookId)) {
      return {
        kind: 'report',
        report: singlePublicationReport(bookId, 0, {kind: 'refused', reason: 'invalid-selection'}),
        refresh: {kind: 'not-needed'},
      };
    }
    const generation = flow.generation();
    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return {
        kind: 'report',
        report: singlePublicationReport(bookId, 0, mappedOutcome(error)),
        refresh: {kind: 'not-needed'},
      };
    }
    if (access.kind === 'deferred') {
      return {
        kind: 'report',
        report: singlePublicationReport(
          bookId,
          0,
          {kind: 'deferred', reason: access.reason},
        ),
        refresh: {kind: 'not-needed'},
      };
    }
    let committed: LeaseReleaseReport | undefined;
    try {
      const prepared = await this.prepare(bookId, flow, generation);
      if (prepared.kind === 'ignored') return {kind: 'ignored'};
      if (prepared.kind === 'outcome') {
        return {
          kind: 'report',
          report: singlePublicationReport(bookId, prepared.reviewedRevision, prepared.outcome),
          refresh: {kind: 'not-needed'},
        };
      }
      const {snapshot} = prepared;
      let plan: PublicationProjectionPlan;
      try {
        plan = planPublicationProjection({
          journal: snapshot.journal,
          bookId,
          revision: snapshot.revision,
          expected: snapshot.expected,
          observed: snapshot.observed,
        });
      } catch (error) {
        return {
          kind: 'report',
          report: singlePublicationReport(bookId, snapshot.revision, mappedOutcome(error)),
          refresh: {kind: 'not-needed'},
        };
      }
      if (plan.projection === null) {
        return {
          kind: 'report',
          report: {reviewedRevision: snapshot.revision, publications: [plan.result]},
          refresh: {kind: 'not-needed'},
        };
      }
      if (!flow.isCurrent(generation)) return {kind: 'ignored'};
      const leaseId = access.lease.leaseId;
      if (leaseId === undefined) {
        return {
          kind: 'report',
          report: {
            reviewedRevision: snapshot.revision,
            publications: [
              blockedPublicationResult(plan, {kind: 'refused', reason: 'unavailable'}),
            ],
          },
          refresh: {kind: 'not-needed'},
        };
      }
      const request = projectRequest(bookId, snapshot, leaseId, plan.projection);
      let result: PublicationResult;
      try {
        result = decodePublicationResult(await this.ports.commands.applySyncPublication(request));
      } catch (error) {
        return {
          kind: 'report',
          report: {
            reviewedRevision: snapshot.revision,
            publications: [blockedPublicationResult(plan, mappedOutcome(error))],
          },
          refresh: {kind: 'not-needed'},
        };
      }
      if (result.bookId !== bookId) {
        return {
          kind: 'report',
          report: {
            reviewedRevision: snapshot.revision,
            publications: [
              blockedPublicationResult(plan, {kind: 'refused', reason: 'unavailable'}),
            ],
          },
          refresh: {kind: 'not-needed'},
        };
      }
      const report: MaterializationReport = {
        reviewedRevision: snapshot.revision,
        publications: [result],
      };
      const refresh = await this.refreshAfterCommit(bookId, result.outcome);
      const settled: ProjectionSessionResult = {kind: 'report', report, refresh};
      if (result.outcome.kind === 'applied') committed = settled;
      return settled;
    } finally {
      try {
        await access.lease.release();
      } catch (error) {
        // A failed release cannot revoke a committed outcome.
        if (!committed) throw error;
        committed.leaseReleaseFailed = true;
      }
    }
  }

  /** Load one complete annotation review after canonical settlement, network-free. */
  async loadAnnotationReview(
    bookId: string,
    highlightId: string,
    flow: MaterializationFlowControl = this.defaultFlow,
  ): Promise<AnnotationReview | Outcome> {
    if (!FINGERPRINT.test(bookId) || !UUID.test(highlightId)) {
      return {kind: 'refused', reason: 'invalid-selection'};
    }
    const generation = flow.generation();
    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return mappedOutcome(error);
    }
    if (access.kind === 'deferred') {
      return {kind: 'deferred', reason: access.reason};
    }
    try {
      const prepared = await this.prepare(bookId, flow, generation);
      if (prepared.kind === 'ignored') return {kind: 'refused', reason: 'cancelled'};
      if (prepared.kind === 'outcome') return prepared.outcome;
      const {snapshot} = prepared;
      if (snapshot.expected.removed) return {kind: 'refused', reason: 'removed'};
      let review: AnnotationReview | null;
      try {
        review = planAnnotationReview({
          journal: snapshot.journal,
          bookId,
          highlightId,
          revision: snapshot.revision,
          expected: snapshot.expected,
        });
      } catch (error) {
        return mappedOutcome(error);
      }
      if (review === null) return {kind: 'refused', reason: 'unavailable'};
      if (!flow.isCurrent(generation)) return {kind: 'refused', reason: 'cancelled'};
      this.reviews.set(reviewKey(bookId, highlightId), copyAnnotationReview(review));
      return review;
    } finally {
      await access.lease.release();
    }
  }

  /** Load one complete per-device resume review after canonical settlement.
   * Catalog schema and bounded capture settle first; no provider or body is read. */
  async loadResumeReview(
    bookId: string,
    flow: MaterializationFlowControl = this.defaultFlow,
  ): Promise<ResumeReviewResult | Outcome> {
    if (!FINGERPRINT.test(bookId)) return {kind: 'refused', reason: 'invalid-selection'};
    const resume = this.ports.resume;
    if (!resume) return {kind: 'refused', reason: 'unavailable'};
    const generation = flow.generation();
    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return mappedOutcome(error);
    }
    if (access.kind === 'deferred') return {kind: 'deferred', reason: access.reason};
    try {
      const prepared = await this.prepare(bookId, flow, generation);
      if (prepared.kind === 'ignored') return {kind: 'refused', reason: 'cancelled'};
      if (prepared.kind === 'outcome') return prepared.outcome;
      const {snapshot} = prepared;
      if (snapshot.expected.removed) return {kind: 'refused', reason: 'removed'};
      let localDeviceId: string;
      try {
        localDeviceId = await resume.localDeviceId();
      } catch (error) {
        return mappedOutcome(error);
      }
      if (!UUID.test(localDeviceId)) return {kind: 'refused', reason: 'unavailable'};
      if (!flow.isCurrent(generation)) return {kind: 'refused', reason: 'cancelled'};
      let result: ResumeReviewResult;
      try {
        result = buildResumeReview({
          bookId,
          revision: snapshot.revision,
          expected: snapshot.expected,
          localDeviceId,
          localCfi: snapshot.expected.state?.cfi ?? null,
          journal: snapshot.journal,
          answered: resume.answered?.(bookId),
        });
      } catch (error) {
        return mappedOutcome(error);
      }
      if (!flow.isCurrent(generation)) return {kind: 'refused', reason: 'cancelled'};
      this.resumeReviews.set(bookId, copyResumeReview(result.review));
      return result;
    } finally {
      await access.lease.release();
    }
  }

  /** Consume a displayed resume choice, resolve its exact stored CFI offline
   * under the mutation lease and dispatch locator-only adoption when current. */
  async confirmResumeAdoption(
    confirmation: ResumeAdoptionConfirmation,
  ): Promise<ResumeSessionResult> {
    const flow = confirmation.flow ?? this.defaultFlow;
    const generation = flow.generation();
    const review = confirmation.review;
    if (
      typeof review !== 'object' ||
      review === null ||
      typeof review.bookId !== 'string' ||
      !FINGERPRINT.test(review.bookId)
    ) {
      return resumeOutcomeResult({kind: 'refused', reason: 'stale-review'});
    }
    const loaded = this.resumeReviews.get(review.bookId);
    if (loaded === undefined || !sameResumeReview(loaded, review)) {
      return resumeOutcomeResult({kind: 'refused', reason: 'stale-review'});
    }
    const selection = confirmation.selection;
    if (!validResumeSelection(loaded, selection)) {
      return resumeOutcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const resume = this.ports.resume;
    if (!resume) return resumeOutcomeResult({kind: 'refused', reason: 'unavailable'});
    const adopt = this.ports.commands.adoptSyncResume;
    if (!adopt) return resumeOutcomeResult({kind: 'refused', reason: 'unavailable'});
    // Consume before the first await so duplicate confirms and late callbacks fail closed.
    this.resumeReviews.delete(loaded.bookId);
    if (!flow.isCurrent(generation)) {
      return resumeOutcomeResult({kind: 'refused', reason: 'cancelled'});
    }

    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(loaded.bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return resumeOutcomeResult(mappedOutcome(error));
    }
    if (access.kind === 'deferred') {
      return resumeOutcomeResult({kind: 'deferred', reason: access.reason});
    }
    let committed: LeaseReleaseReport | undefined;
    try {
      const prepared = await this.prepare(loaded.bookId, flow, generation);
      if (prepared.kind === 'ignored') {
        return resumeOutcomeResult({kind: 'refused', reason: 'cancelled'});
      }
      if (prepared.kind === 'outcome') return resumeOutcomeResult(prepared.outcome);
      const {snapshot} = prepared;
      const leaseId = access.lease.leaseId;
      if (leaseId === undefined) {
        return resumeOutcomeResult({kind: 'refused', reason: 'unavailable'});
      }
      let plan: ReturnType<typeof planResumeAdoption>;
      try {
        plan = planResumeAdoption({
          review: loaded,
          selection,
          snapshot: {
            bookId: loaded.bookId,
            revision: snapshot.revision,
            journal: snapshot.journal,
            observed: snapshot.observed,
            expected: snapshot.expected,
            leaseId,
            pendingCapture: snapshot.pendingCapture,
            readerBusy: false,
          },
        });
      } catch (error) {
        return resumeOutcomeResult(mappedOutcome(error));
      }
      if (plan.kind === 'outcome') return resumeOutcomeResult(plan.outcome);
      if (!flow.isCurrent(generation)) {
        return resumeOutcomeResult({kind: 'refused', reason: 'cancelled'});
      }

      let bytes: ArrayBuffer | null;
      try {
        bytes = await resume.readBody(loaded.bookId);
      } catch (error) {
        return resumeOutcomeResult(mappedOutcome(error));
      }
      if (!flow.isCurrent(generation)) {
        return resumeOutcomeResult({kind: 'refused', reason: 'cancelled'});
      }
      if (bytes === null) {
        return resumeOutcomeResult({kind: 'refused', reason: 'content-absent'});
      }
      try {
        await verifyPublication(loaded.bookId, bytes);
      } catch {
        return resumeOutcomeResult({kind: 'refused', reason: 'unsupported-content'});
      }

      let validator: LocatorValidator;
      try {
        validator = await resume.createLocator();
      } catch (error) {
        return resumeOutcomeResult(mappedOutcome(error));
      }
      try {
        let resolution: LocatorResolution;
        try {
          resolution = await validator.resolveLocator(bytes, plan.request.cfi);
        } catch (error) {
          return resumeOutcomeResult(mappedOutcome(error));
        }
        if (!flow.isCurrent(generation)) {
          return resumeOutcomeResult({kind: 'refused', reason: 'cancelled'});
        }
        if (resolution.kind === 'invalid') {
          return resumeOutcomeResult({kind: 'refused', reason: 'invalid-locator'});
        }
        if (resolution.kind === 'unavailable') {
          return resumeOutcomeResult({kind: 'refused', reason: 'unavailable'});
        }
        if (resolution.cfi !== plan.request.cfi) {
          return resumeOutcomeResult({kind: 'refused', reason: 'invalid-locator'});
        }
      } finally {
        try {
          validator.destroy();
        } catch {
          // Teardown must not mask the resolution result or lease release.
        }
      }
      if (!flow.isCurrent(generation)) {
        return resumeOutcomeResult({kind: 'refused', reason: 'cancelled'});
      }

      let outcome: Outcome;
      try {
        outcome = decodeOutcome(await adopt(plan.request));
      } catch (error) {
        return resumeOutcomeResult(mappedOutcome(error));
      }
      const refresh = await this.refreshAfterCommit(loaded.bookId, outcome);
      if (outcome.kind === 'applied') {
        const settled = resumeOutcomeResult(outcome, refresh, {
          nextState: plan.nextState,
          nextRevision: plan.nextRevision,
          staging: plan.staging,
        });
        committed = settled;
        return settled;
      }
      return resumeOutcomeResult(outcome, refresh);
    } finally {
      try {
        await access.lease.release();
      } catch (error) {
        // A failed release cannot revoke a committed outcome.
        if (!committed) throw error;
        committed.leaseReleaseFailed = true;
      }
    }
  }

  /** Consume a displayed review synchronously, then commit exact-head resolution. */
  async confirmAnnotationResolution(
    confirmation: AnnotationResolutionConfirmation,
  ): Promise<AnnotationSessionResult> {
    const flow = confirmation.flow ?? this.defaultFlow;
    const generation = flow.generation();
    const review = confirmation.review;
    const key = reviewKey(review.bookId, review.highlightId);
    const loaded = this.reviews.get(key);
    if (loaded === undefined || !sameAnnotationReview(loaded, review)) {
      return outcomeResult({kind: 'refused', reason: 'stale-review'});
    }
    const operationId = this.resolveOperationId(confirmation.operationId);
    if (operationId === null) {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    // Consume before the first await so duplicate confirms and late callbacks fail closed.
    this.reviews.delete(key);
    if (!flow.isCurrent(generation)) return {kind: 'ignored'};

    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(loaded.bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return outcomeResult(mappedOutcome(error));
    }
    if (access.kind === 'deferred') {
      return outcomeResult({kind: 'deferred', reason: access.reason});
    }
    let committed: LeaseReleaseReport | undefined;
    try {
      const prepared = await this.prepare(loaded.bookId, flow, generation);
      if (prepared.kind === 'ignored') return {kind: 'ignored'};
      if (prepared.kind === 'outcome') return outcomeResult(prepared.outcome);
      const {snapshot} = prepared;
      let plan;
      try {
        plan = planAnnotationResolution({
          journal: snapshot.journal,
          review: loaded,
          bookId: loaded.bookId,
          highlightId: loaded.highlightId,
          revision: snapshot.revision,
          operationId,
          value: confirmation.value,
        });
      } catch (error) {
        return outcomeResult(mappedOutcome(error));
      }
      if (plan.kind === 'refused') return outcomeResult({kind: 'refused', reason: plan.reason});
      if (!flow.isCurrent(generation)) return {kind: 'ignored'};
      const leaseId = access.lease.leaseId;
      if (leaseId === undefined) {
        return outcomeResult({kind: 'refused', reason: 'unavailable'});
      }
      const request: AnnotationRequest = {
        bookId: plan.bookId,
        revision: snapshot.revision,
        expected: loaded.expected,
        leaseId,
        bookHeads: plan.bookHeads,
        highlightId: plan.highlightId,
        reviewedHeads: plan.reviewedHeads,
        resolution: {operationId: plan.operation.id, value: plan.operation.value},
      };
      let outcome: Outcome;
      try {
        outcome = decodeOutcome(await this.ports.commands.resolveSyncAnnotation(request));
      } catch (error) {
        return outcomeResult(mappedOutcome(error));
      }
      const refresh = await this.refreshAfterCommit(loaded.bookId, outcome);
      const settled: Exclude<AnnotationSessionResult, {kind: 'ignored'}> = {kind: 'outcome', outcome, refresh};
      if (outcome.kind === 'applied') committed = settled;
      return settled;
    } finally {
      try {
        await access.lease.release();
      } catch (error) {
        // A failed release cannot revoke a committed outcome.
        if (!committed) throw error;
        committed.leaseReleaseFailed = true;
      }
    }
  }

  /**
   * Restore one removed book by appending a live descendant of its reviewed
   * tombstones. The plan is consumed before the first await, so a duplicate,
   * replayed or late call fails closed. The mutation lease, settle/capture and
   * revision revalidation match global removal; exactly one typed command is sent
   * and no provider is called. Applied and unchanged outcomes refresh the library.
   */
  async restorePublication(
    plan: RestoreMutationPlan,
    flowControl?: MaterializationFlowControl,
  ): Promise<LifecycleSessionResult> {
    const flow = flowControl ?? this.defaultFlow;
    const generation = flow.generation();
    if (!validRestorePlan(plan)) {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const key = JSON.stringify({
      bookId: plan.bookId, revision: plan.revision, reviewedHeads: plan.reviewedHeads,
    });
    if (this.consumedRestores.has(plan) || this.inFlightRestores.has(key)) {
      return outcomeResult({kind: 'refused', reason: 'stale-review'});
    }
    this.consumedRestores.add(plan);
    this.inFlightRestores.add(key);
    try {
      if (!flow.isCurrent(generation)) return {kind: 'ignored'};
      return await this.runRestore(plan, flow, generation);
    } finally {
      this.inFlightRestores.delete(key);
    }
  }

  private async runRestore(
    plan: RestoreMutationPlan,
    flow: MaterializationFlowControl,
    generation: number,
  ): Promise<LifecycleSessionResult> {
    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(plan.bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return outcomeResult(mappedOutcome(error));
    }
    if (access.kind === 'deferred') {
      return outcomeResult({kind: 'deferred', reason: access.reason});
    }
    let committed: LeaseReleaseReport | undefined;
    try {
      const prepared = await this.prepare(plan.bookId, flow, generation);
      if (prepared.kind === 'ignored') return {kind: 'ignored'};
      if (prepared.kind === 'outcome') return outcomeResult(prepared.outcome);
      if (prepared.snapshot.revision !== plan.revision) {
        return outcomeResult({kind: 'refused', reason: 'stale-review'});
      }
      if (!flow.isCurrent(generation)) return {kind: 'ignored'};
      const command = this.ports.commands.restoreSyncPublication;
      const leaseId = access.lease.leaseId;
      const operationId = this.resolveOperationId(undefined);
      if (!command || leaseId === undefined) {
        return outcomeResult({kind: 'refused', reason: 'unavailable'});
      }
      if (operationId === null) {
        return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
      }
      const restore: RestoreRequest = {
        bookId: plan.bookId,
        revision: plan.revision,
        expected: plan.expected,
        leaseId,
        reviewedHeads: [...plan.reviewedHeads],
        operationId,
      };
      let outcome: Outcome;
      try {
        outcome = decodeOutcome(await command(restore));
      } catch (error) {
        return outcomeResult(mappedOutcome(error));
      }
      const refresh = outcome.kind === 'unchanged'
        ? await this.refreshLibrary(plan.bookId)
        : await this.refreshAfterCommit(plan.bookId, outcome);
      const settled: Exclude<LifecycleSessionResult, {kind: 'ignored'}> = {kind: 'outcome', outcome, refresh};
      if (outcome.kind === 'applied') committed = settled;
      return settled;
    } finally {
      try {
        await access.lease.release();
      } catch (error) {
        // A failed release cannot revoke a committed outcome.
        if (!committed) throw error;
        committed.leaseReleaseFailed = true;
      }
    }
  }

  private async confirmTransfer(
    plan: LifecycleConfirmationPlan,
    flow: MaterializationFlowControl,
    generation: number,
  ): Promise<LifecycleSessionResult> {
    if (plan.action !== 'download' && plan.action !== 'redownload') {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const request = plan.request;
    if (
      request.command !== 'install_sync_content' &&
      request.command !== 'redownload_sync_content'
    ) {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const transfer = this.ports.transfer;
    if (!transfer) return outcomeResult({kind: 'refused', reason: 'unavailable'});
    if (!flow.isCurrent(generation)) return {kind: 'ignored'};
    let transferred: SelectedTransferResult;
    try {
      transferred = await transfer.transfer({
        selection: {
          bookId: request.bookId,
          revision: request.revision,
          operationId: request.bookHeadId,
          kind: plan.action,
        },
        expected: request.expected,
        flow,
        signal: this.transferAbort.signal,
      });
    } catch (error) {
      return outcomeResult(mappedOutcome(error));
    }
    if (transferred.status === 'already-local') {
      return outcomeResult({kind: 'refused', reason: 'already-present'});
    }
    let outcome: Outcome;
    try {
      outcome = decodeOutcome(transferred.outcome);
    } catch {
      return outcomeResult({kind: 'refused', reason: 'unavailable'});
    }
    const refresh = await this.refreshAfterCommit(request.bookId, outcome);
    return {
      kind: 'outcome',
      outcome,
      refresh,
      ...(transferred.leaseReleaseFailed ? {leaseReleaseFailed: true as const} : {}),
    };
  }

  private async confirmGuardedMutation(
    plan: LifecycleConfirmationPlan,
    flow: MaterializationFlowControl,
    generation: number,
    action: 'evict' | 'remove',
  ): Promise<LifecycleSessionResult> {
    if (plan.action !== action) {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const request = plan.request;
    if (
      (action === 'evict' && request.command !== 'evict_sync_content') ||
      (action === 'remove' && request.command !== 'remove_sync_publication')
    ) {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    let access: BookAccessReply;
    try {
      access = await this.ports.gate.acquire(plan.bookId, 'mutation', this.ports.leases);
    } catch (error) {
      return outcomeResult(mappedOutcome(error));
    }
    if (access.kind === 'deferred') {
      return outcomeResult({kind: 'deferred', reason: access.reason});
    }
    let committed: LeaseReleaseReport | undefined;
    try {
      const prepared = await this.prepare(plan.bookId, flow, generation);
      if (prepared.kind === 'ignored') return {kind: 'ignored'};
      if (prepared.kind === 'outcome') return outcomeResult(prepared.outcome);
      if (prepared.snapshot.revision !== plan.revision) {
        return outcomeResult(
          action === 'evict'
            ? {kind: 'deferred', reason: 'stale-revision'}
            : {kind: 'refused', reason: 'stale-review'},
        );
      }
      if (!flow.isCurrent(generation)) return {kind: 'ignored'};
      const leaseId = access.lease.leaseId;
      if (leaseId === undefined) {
        return outcomeResult({kind: 'refused', reason: 'unavailable'});
      }
      let outcome: Outcome;
      try {
        if (action === 'evict') {
          if (request.command !== 'evict_sync_content') {
            return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
          }
          const command = this.ports.commands.evictSyncContent;
          if (!command) return outcomeResult({kind: 'refused', reason: 'unavailable'});
          const evict: EvictRequest = {
            bookId: plan.bookId,
            revision: plan.revision,
            expected: request.expected,
            leaseId,
            evidenceId: request.evidenceId,
          };
          outcome = decodeOutcome(await command(evict));
        } else {
          if (request.command !== 'remove_sync_publication') {
            return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
          }
          const command = this.ports.commands.removeSyncPublication;
          if (!command) return outcomeResult({kind: 'refused', reason: 'unavailable'});
          const operationId = this.resolveOperationId(undefined);
          if (operationId === null) {
            return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
          }
          const remove: RemoveRequest = {
            bookId: plan.bookId,
            revision: plan.revision,
            expected: request.expected,
            leaseId,
            reviewedHeads: [...request.reviewedHeads],
            operationId,
          };
          outcome = decodeOutcome(await command(remove));
        }
      } catch (error) {
        return outcomeResult(mappedOutcome(error));
      }
      const refresh = await this.refreshAfterCommit(plan.bookId, outcome);
      const settled: Exclude<LifecycleSessionResult, {kind: 'ignored'}> = {kind: 'outcome', outcome, refresh};
      if (outcome.kind === 'applied') committed = settled;
      return settled;
    } finally {
      try {
        await access.lease.release();
      } catch (error) {
        // A failed release cannot revoke a committed outcome.
        if (!committed) throw error;
        committed.leaseReleaseFailed = true;
      }
    }
  }

  private async confirmVerification(
    plan: LifecycleConfirmationPlan,
    flow: MaterializationFlowControl,
    generation: number,
  ): Promise<LifecycleSessionResult> {
    if (plan.action !== 'verify-copy') {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const request = plan.request;
    if (request.command !== 'verify_sync_recoverability') {
      return outcomeResult({kind: 'refused', reason: 'invalid-selection'});
    }
    const foreground = this.ports.foreground;
    const verify = this.ports.commands.verifySyncRecoverability;
    if (!foreground || !verify) {
      return outcomeResult({kind: 'refused', reason: 'unavailable'});
    }
    if (!flow.isCurrent(generation)) return {kind: 'ignored'};
    let requestId: string;
    try {
      requestId = foreground.nextRequestId();
    } catch {
      return outcomeResult({kind: 'refused', reason: 'unavailable'});
    }
    if (!isOpaqueId(requestId)) {
      return outcomeResult({kind: 'refused', reason: 'unavailable'});
    }
    const active: ActiveVerification = {requestId, runId: null, cancelTask: null};
    this.activeVerifications.add(active);
    let finished = false;
    const finalize = async (
      terminal: 'deferred' | 'cancelled' | 'failed',
      target: ForegroundTarget,
    ): Promise<void> => {
      if (finished) return;
      finished = true;
      try {
        await foreground.finalization.finish({...target, terminal});
      } catch {
        // Non-journal finalization cannot revoke a committed verification result.
      }
    };
    try {
      let ticket: AcquiredRun;
      try {
        ticket = await foreground.acquisition.acquire(requestId);
      } catch (error) {
        if (!flow.isCurrent(generation)) {
          const cancelled = await requestForegroundCancellation(
            foreground,
            active,
            {requestId},
          );
          await finalize(cancelled ? 'cancelled' : 'failed', {requestId});
          return outcomeResult({
            kind: 'refused',
            reason: cancelled ? 'cancelled' : 'unavailable',
          });
        }
        await finalize('failed', {requestId});
        return outcomeResult(mappedOutcome(error));
      }
      if (!isOpaqueId(ticket.runId)) {
        await finalize('failed', {requestId});
        return outcomeResult({kind: 'refused', reason: 'unavailable'});
      }
      active.runId = ticket.runId;
      const target: ForegroundTarget = {runId: ticket.runId};
      if (!flow.isCurrent(generation)) {
        const cancelled = await requestForegroundCancellation(foreground, active, target);
        await finalize(cancelled ? 'cancelled' : 'failed', target);
        return outcomeResult({
          kind: 'refused',
          reason: cancelled ? 'cancelled' : 'unavailable',
        });
      }
      let result: Outcome;
      try {
        const verifyRequest: VerifyRequest = {
          bookId: request.bookId,
          revision: request.revision,
          bookHeadId: request.bookHeadId,
          runId: ticket.runId,
        };
        result = decodeOutcome(await verify(verifyRequest));
      } catch (error) {
        await finalize('failed', target);
        return outcomeResult(mappedOutcome(error));
      }
      if (result.kind === 'applied') {
        // A committed evidence result stands even if cancellation or dismissal arrived later.
        await finalize('deferred', target);
        const refresh = await this.refreshAfterCommit(request.bookId, result);
        return {kind: 'outcome', outcome: result, refresh};
      }
      if (!flow.isCurrent(generation)) {
        const cancelled = await requestForegroundCancellation(foreground, active, target);
        await finalize(cancelled ? 'cancelled' : 'failed', target);
        return outcomeResult({
          kind: 'refused',
          reason: cancelled ? 'cancelled' : 'unavailable',
        });
      }
      const terminal = result.kind === 'refused' && result.reason === 'cancelled'
        ? 'cancelled'
        : 'deferred';
      await finalize(terminal, target);
      return outcomeResult(result);
    } finally {
      this.activeVerifications.delete(active);
    }
  }

  private async prepare(
    bookId: string,
    flow: MaterializationFlowControl,
    generation: number,
  ): Promise<PrepareResult> {
    try {
      await this.ports.settleCatalog(bookId);
    } catch (error) {
      return {kind: 'outcome', outcome: mappedOutcome(error), reviewedRevision: 0};
    }
    if (!flow.isCurrent(generation)) return {kind: 'ignored'};
    let captured: {captured: number; pending: boolean};
    try {
      captured = await this.ports.capture(CAPTURE_SETTLEMENT_LIMIT);
    } catch {
      return {
        kind: 'outcome',
        outcome: {kind: 'deferred', reason: 'pending-capture'},
        reviewedRevision: 0,
      };
    }
    if (!flow.isCurrent(generation)) return {kind: 'ignored'};
    if (captured.pending) {
      return {
        kind: 'outcome',
        outcome: {kind: 'deferred', reason: 'pending-capture'},
        reviewedRevision: 0,
      };
    }
    let snapshot: MaterializationSnapshot;
    try {
      snapshot = await this.ports.snapshot(bookId);
    } catch (error) {
      return {kind: 'outcome', outcome: mappedOutcome(error), reviewedRevision: 0};
    }
    if (!flow.isCurrent(generation)) return {kind: 'ignored'};
    if (snapshot.pendingCapture) {
      return {
        kind: 'outcome',
        outcome: {kind: 'deferred', reason: 'pending-capture'},
        reviewedRevision: snapshot.revision,
      };
    }
    return {kind: 'ready', snapshot};
  }

  private async refreshAfterCommit(
    bookId: string,
    outcome: Outcome,
  ): Promise<MaterializationRefreshResult> {
    if (outcome.kind !== 'applied') return {kind: 'not-needed'};
    return this.refreshLibrary(bookId);
  }

  private async refreshLibrary(bookId: string): Promise<MaterializationRefreshResult> {
    try {
      await this.ports.refresh(bookId);
      return {kind: 'refreshed'};
    } catch {
      return {kind: 'failed', message: MATERIALIZATION_REFRESH_MESSAGE};
    }
  }

  private resolveOperationId(supplied: string | undefined): string | null {
    if (supplied !== undefined) return UUID.test(supplied) ? supplied : null;
    try {
      const generated = this.ports.createId ? this.ports.createId() : crypto.randomUUID();
      return UUID.test(generated) ? generated : null;
    } catch {
      return null;
    }
  }
}

function reviewKey(bookId: string, highlightId: string): string {
  return bookId + '/' + highlightId;
}

function isOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,128}$/.test(value);
}

function isHeadSet(heads: readonly string[], nonempty: boolean): boolean {
  if (!Array.isArray(heads) || heads.length > 128 || (nonempty && heads.length === 0)) {
    return false;
  }
  return new Set(heads).size === heads.length && heads.every(head => UUID.test(head));
}

function validLifecyclePlan(plan: LifecycleConfirmationPlan): boolean {
  if (!FINGERPRINT.test(plan.bookId)) return false;
  if (!Number.isSafeInteger(plan.revision) || plan.revision < 0) return false;
  if (!isHeadSet(plan.exactHeads, true)) return false;
  const request: LifecycleRequestPlan = plan.request;
  if (request.bookId !== plan.bookId || request.revision !== plan.revision) return false;
  switch (plan.action) {
    case 'download':
      return request.command === 'install_sync_content' &&
        plan.exactHeads.length === 1 && plan.exactHeads[0] === request.bookHeadId;
    case 'redownload':
      return request.command === 'redownload_sync_content' &&
        plan.exactHeads.length === 1 && plan.exactHeads[0] === request.bookHeadId;
    case 'verify-copy':
      return request.command === 'verify_sync_recoverability' &&
        plan.exactHeads.length === 1 && plan.exactHeads[0] === request.bookHeadId;
    case 'evict':
      return request.command === 'evict_sync_content' &&
        plan.exactHeads.length === 1 && UUID.test(request.evidenceId);
    case 'remove':
      return request.command === 'remove_sync_publication' &&
        request.reviewedHeads.length > 0 &&
        request.reviewedHeads.length === plan.exactHeads.length &&
        request.reviewedHeads.every((head, index) => head === plan.exactHeads[index]);
  }
  return false;
}

/** Structural check of a restore plan before any lease or command is touched. */
function validRestorePlan(plan: RestoreMutationPlan): boolean {
  return FINGERPRINT.test(plan.bookId) &&
    Number.isSafeInteger(plan.revision) && plan.revision >= 0 &&
    isHeadSet(plan.reviewedHeads, true) &&
    isHeadSet(plan.exactHeads, true) &&
    sameIdSet(plan.reviewedHeads, plan.exactHeads);
}

function lifecycleKey(plan: LifecycleConfirmationPlan): string {
  return JSON.stringify({
    action: plan.action,
    request: plan.request,
    exactHeads: plan.exactHeads,
  });
}

function activeTarget(active: ActiveVerification): ForegroundTarget {
  return active.runId !== null ? {runId: active.runId} : {requestId: active.requestId};
}

function requestForegroundCancellation(
  foreground: MaterializationForegroundPorts,
  active: ActiveVerification,
  target: ForegroundTarget,
): Promise<boolean> {
  if (active.cancelTask !== null) return active.cancelTask;
  let call: Promise<{cancelRequested: boolean}>;
  try {
    call = foreground.cancellation.cancel(target);
  } catch {
    const failed = Promise.resolve(false);
    active.cancelTask = failed;
    return failed;
  }
  const task = call.then(
    () => true,
    () => false,
  );
  active.cancelTask = task;
  return task;
}

function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((value, index) => value === sortedRight[index])
  );
}

function copyHighlight(value: Highlight): Highlight {
  return {
    id: value.id,
    cfi: value.cfi,
    section: value.section,
    chapter: value.chapter,
    offset: value.offset,
    text: value.text,
    note: value.note,
    createdAt: value.createdAt,
  };
}

function copyExpected(value: Expected): Expected {
  return {
    metadata: value.metadata === null ? null : {...value.metadata},
    state: value.state === null
      ? null
      : {
          id: value.state.id,
          cfi: value.state.cfi,
          highlights: value.state.highlights.map(copyHighlight),
          wordsPerMinute: value.state.wordsPerMinute,
          ...(value.state.fraction !== undefined && {fraction: value.state.fraction}),
        },
    content: value.content === null ? null : {...value.content},
    removed: value.removed,
  };
}

function copyResumeReview(review: ResumeReview): ResumeReview {
  return {
    bookId: review.bookId,
    revision: review.revision,
    heads: [...review.heads],
    expected: copyExpected(review.expected),
    localDeviceId: review.localDeviceId,
    localCfi: review.localCfi,
    candidates: review.candidates.map(candidate => ({
      deviceId: candidate.deviceId,
      operationId: candidate.operationId,
      deviceHeads: [...candidate.deviceHeads],
      cfi: candidate.cfi,
      declaredReadAt: candidate.declaredReadAt,
      fraction: candidate.fraction,
    })),
  };
}

function sameResumeReview(left: ResumeReview, right: unknown): right is ResumeReview {
  if (typeof right !== 'object' || right === null) return false;
  const other = right as ResumeReview;
  if (
    other.bookId !== left.bookId ||
    other.revision !== left.revision ||
    other.localDeviceId !== left.localDeviceId ||
    other.localCfi !== left.localCfi
  ) {
    return false;
  }
  if (other.expected === null || typeof other.expected !== 'object') return false;
  try {
    if (!sameExpected(left.expected, other.expected)) return false;
  } catch {
    return false;
  }
  if (!Array.isArray(other.heads) || !sameIdSet(left.heads, other.heads)) return false;
  if (!Array.isArray(other.candidates) || other.candidates.length !== left.candidates.length) {
    return false;
  }
  const seen = new Set<string>();
  for (const candidate of other.candidates) {
    if (typeof candidate !== 'object' || candidate === null) return false;
    if (typeof candidate.deviceId !== 'string' || typeof candidate.operationId !== 'string') {
      return false;
    }
    const key = candidate.deviceId + '/' + candidate.operationId;
    if (seen.has(key)) return false;
    seen.add(key);
    if (!Array.isArray(candidate.deviceHeads)) return false;
  }
  for (const candidate of left.candidates) {
    const match = other.candidates.find(item =>
      item.deviceId === candidate.deviceId && item.operationId === candidate.operationId);
    if (match === undefined) return false;
    if (!sameIdSet(candidate.deviceHeads, match.deviceHeads)) return false;
    if (
      match.cfi !== candidate.cfi ||
      match.declaredReadAt !== candidate.declaredReadAt ||
      match.fraction !== candidate.fraction
    ) {
      return false;
    }
  }
  return true;
}

function validResumeSelection(
  review: ResumeReview,
  value: unknown,
): value is ResumeSelection {
  if (typeof value !== 'object' || value === null) return false;
  const selection = value as ResumeSelection;
  if (
    typeof selection.deviceId !== 'string' ||
    typeof selection.progressId !== 'string' ||
    typeof selection.cfi !== 'string' ||
    !Array.isArray(selection.deviceHeads)
  ) {
    return false;
  }
  const candidate = review.candidates.find(item =>
    item.deviceId === selection.deviceId && item.operationId === selection.progressId);
  if (candidate === undefined) return false;
  return (
    candidate.cfi === selection.cfi &&
    sameIdSet(candidate.deviceHeads, selection.deviceHeads)
  );
}

function resumeOutcomeResult(
  outcome: Outcome,
  refresh: MaterializationRefreshResult = {kind: 'not-needed'},
  adopted?: ResumeAdoptionApplied,
): Exclude<ResumeSessionResult, {kind: 'ignored'}> {
  return adopted === undefined
    ? {kind: 'outcome', outcome, refresh}
    : {kind: 'outcome', outcome, refresh, adopted};
}

function copyAnnotationReview(review: AnnotationReview): AnnotationReview {
  return {
    bookId: review.bookId,
    revision: review.revision,
    heads: [...review.heads],
    expected: copyExpected(review.expected),
    highlightId: review.highlightId,
    highlightHeads: [...review.highlightHeads],
    alternatives: review.alternatives.map(alternative => ({
      operationId: alternative.operationId,
      value: alternative.value === null ? null : copyHighlight(alternative.value),
      provenance: {
        parents: [...alternative.provenance.parents],
        declaredCreatedAt: alternative.provenance.declaredCreatedAt,
      },
    })),
  };
}

function sameAnnotationReview(left: AnnotationReview, right: AnnotationReview): boolean {
  if (
    left.bookId !== right.bookId ||
    left.revision !== right.revision ||
    left.highlightId !== right.highlightId ||
    !sameExpected(left.expected, right.expected) ||
    !sameIdSet(left.heads, right.heads) ||
    !sameIdSet(left.highlightHeads, right.highlightHeads) ||
    left.alternatives.length !== right.alternatives.length
  ) {
    return false;
  }
  for (const alternative of left.alternatives) {
    const other = right.alternatives.find(item => item.operationId === alternative.operationId);
    if (!other) return false;
    if (!sameHighlight(alternative.value, other.value)) return false;
    if (alternative.provenance.declaredCreatedAt !== other.provenance.declaredCreatedAt) {
      return false;
    }
    if (!sameIdSet(alternative.provenance.parents, other.provenance.parents)) return false;
  }
  return true;
}

function mappedOutcome(error: unknown): Outcome {
  const reason = errorReason(error);
  if (reason === 'journal-contention' || reason === 'storage-contention') {
    return {kind: 'deferred', reason: 'contention'};
  }
  if (reason === 'capture-budget') {
    return {kind: 'deferred', reason: 'pending-capture'};
  }
  if (reason === 'foreground-cancelled') return {kind: 'refused', reason: 'cancelled'};
  if (reason === 'stale-session') return {kind: 'refused', reason: 'stale-review'};
  const deferred = DEFERRED_REASONS.find(item => item === reason);
  if (deferred !== undefined) return {kind: 'deferred', reason: deferred};
  const refused = REFUSED_REASONS.find(item => item === reason);
  if (refused !== undefined) return {kind: 'refused', reason: refused};
  return {kind: 'refused', reason: 'unavailable'};
}

function errorReason(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as {code?: unknown; reason?: unknown};
  if (typeof candidate.code === 'string') return candidate.code;
  if (typeof candidate.reason === 'string') return candidate.reason;
  return null;
}

function singlePublicationReport(
  bookId: string,
  reviewedRevision: number,
  outcome: Outcome,
): MaterializationReport {
  return {
    reviewedRevision,
    publications: [{bookId, outcome, entities: []}],
  };
}

function outcomeResult(
  outcome: Outcome,
  refresh: MaterializationRefreshResult = {kind: 'not-needed'},
): Exclude<AnnotationSessionResult, {kind: 'ignored'}> {
  return {kind: 'outcome', outcome, refresh};
}

function blockedPublicationResult(
  plan: PublicationProjectionPlan,
  outcome: Outcome,
): PublicationResult {
  return {
    bookId: plan.bookId,
    outcome,
    entities: plan.result.entities.map(entity => ({entityKey: entity.entityKey, outcome})),
  };
}

function projectRequest(
  bookId: string,
  snapshot: MaterializationSnapshot,
  leaseId: string,
  projection: NonNullable<PublicationProjectionPlan['projection']>,
): ProjectRequest {
  if (projection.kind === 'live') {
    return {
      bookId,
      revision: snapshot.revision,
      expected: snapshot.expected,
      leaseId,
      kind: 'live',
      bookHeadId: projection.bookHeadId,
      highlightHeads: projection.highlightHeads,
      nextMetadata: projection.nextMetadata,
      nextState: projection.nextState,
    };
  }
  return {
    bookId,
    revision: snapshot.revision,
    expected: snapshot.expected,
    leaseId,
    kind: 'tombstone',
    bookHeadId: projection.bookHeadId,
  };
}
