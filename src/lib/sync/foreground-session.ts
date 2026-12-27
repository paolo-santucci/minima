/* SPDX-License-Identifier: MPL-2.0 */
import type { CaptureControl, CaptureProgress, SyncCycle } from './coordinator';
import type { SyncResult } from './engine';
import type { MaterializationReport } from './materialization-contract';
import type { ProviderSession } from './provider-session';
import {
  STATUS_REASONS,
  currentJournalSuccess,
  type ContentOutcome,
  type ForegroundTerminal,
  type JournalOutcome,
  type JournalScope,
  type JournalSuccessView,
  type StatusReason,
} from './foreground-status';

/**
 * One application-owned foreground session per library (`FR-01`, `FR-02`).
 *
 * The owner performs no provider, credential or IPC work itself: every platform
 * capability is an injected port, so the module stays free of Svelte, Tauri,
 * SQLite and provider runtime imports. It owns the admission correlation, the
 * single-flight slot, cooperative cancellation, progress and the terminal
 * result; a caller-known correlation is reused for a lost acquisition reply and
 * is never replaced while ownership is unresolved (`FR-13`, EC-27).
 */

/** Ticket returned by the native acquisition port for one admission correlation. */
export interface AcquiredRun {
  readonly requestId: string;
  readonly runId: string;
  readonly provider: ProviderSession;
  readonly scope: JournalScope;
  readonly lastSuccess: JournalSuccessView | null;
}

/** Native ticket selector: a known run ID, or the caller-known correlation while acquiring. */
export type ForegroundTarget = { readonly runId: string } | { readonly requestId: string };

/** Terminal a finalization request may report; only `reconciled` can persist success. */
export type ForegroundFinishTerminal = 'reconciled' | 'deferred' | 'cancelled' | 'failed';

export type ForegroundFinishInput = ForegroundTarget & {
  readonly terminal: ForegroundFinishTerminal;
};

/** Native finalization answer. Any terminal other than `reconciled` carries no completion. */
export type ForegroundFinishResult =
  | { readonly terminal: 'reconciled'; readonly lastSuccess: JournalSuccessView }
  | { readonly terminal: 'deferred' | 'cancelled' | 'failed' | 'stale' };

/** Native acquisition port. A rejection is a typed failure, never a provider handle. */
export interface ForegroundAcquisition {
  acquire(requestId: string): Promise<AcquiredRun>;
}

/** Native cancellation port. It records intent without waiting for provider work. */
export interface ForegroundCancellation {
  cancel(target: ForegroundTarget): Promise<{ cancelRequested: boolean }>;
}

/** Native finalization port. It is idempotent for a retained terminal ticket. */
export interface ForegroundFinalization {
  finish(input: ForegroundFinishInput): Promise<ForegroundFinishResult>;
}

/** The bounded cycle this owner drives; the coordinator exposes exactly this shape. */
export interface ForegroundCycle {
  run(control: CaptureControl): Promise<SyncCycle>;
}

/** Builds the cycle for an acquired non-secret provider session, with no traffic. */
export type ForegroundCycleFactory = (provider: ProviderSession) => ForegroundCycle;

/**
 * Injected dependencies. `nextRequestId` is the next admission correlation above
 * the native watermark; the owner reuses one correlation across a lost reply.
 */
export interface ForegroundSessionPorts {
  readonly acquisition: ForegroundAcquisition;
  readonly cancellation: ForegroundCancellation;
  readonly finalization: ForegroundFinalization;
  readonly cycle: ForegroundCycleFactory;
  readonly nextRequestId: () => string;
  /** Applies the converged journal to this device; absent where nothing can. */
  readonly projection?: ForegroundProjection;
  /** Best-effort cover transfer after the projection (LIB-016); absent where nothing can. */
  readonly covers?: ForegroundCovers;
}

/**
 * Cover stage of a converged run. It must stop before the next book once `cancelled()` is
 * true, and it reports its own failures: nothing it does changes the run's outcome.
 */
export type ForegroundCovers = (
  provider: ProviderSession,
  control: { cancelled(): boolean },
) => Promise<void>;

/**
 * Projection stage of a converged run. It must stop between publications once
 * `cancelled()` is true; `undefined` means nothing was evaluated.
 */
export type ForegroundProjection = (control: {
  cancelled(): boolean;
}) => Promise<MaterializationReport | undefined>;

/** Cumulative capture progress of one action, with the current cancellation intent. */
export interface ForegroundProgress {
  readonly batches: number;
  readonly captured: number;
  readonly pending: boolean;
  readonly cancelRequested: boolean;
}

/**
 * Terminal result of one explicit action. Journal convergence, content
 * availability and reader-state application stay separate (`FR-10`): the
 * optional projection adds its own report and never changes the other fields.
 */
export interface ForegroundOutcome {
  readonly terminal: ForegroundTerminal;
  readonly journal: JournalOutcome;
  readonly content: ContentOutcome;
  readonly application: 'not-applied';
  readonly progress: ForegroundProgress;
  readonly reason: StatusReason | null;
  readonly lastSuccess: JournalSuccessView | null;
  /** Additive M4 report of the projection stage. */
  readonly materialization?: MaterializationReport;
}

/** Lifecycle phase displayed between explicit actions. */
export type ForegroundPhase = 'idle' | 'admitted' | 'finished';

/**
 * Immutable status snapshot. `token` identifies one run (and changes on
 * disposal), so a consumer holding an old snapshot can never write current state.
 */
export interface ForegroundStateSnapshot {
  readonly token: number;
  readonly phase: ForegroundPhase;
  readonly cancelRequested: boolean;
  readonly scope: JournalScope | null;
  readonly progress: ForegroundProgress | null;
  readonly outcome: ForegroundOutcome | null;
}

export type ForegroundObserver = (snapshot: ForegroundStateSnapshot) => void;

/** Application contract exposed to the library surface (`FR-01`, `FR-07`). */
export interface ForegroundSession {
  start(cycle?: ForegroundCycleFactory): Promise<ForegroundOutcome>;
  cancel(): void;
  dispose(): Promise<void>;
}

/** Fixed reason for an unexpected failure; raw provider or storage text never becomes a reason. */
const GENERIC_FAILURE: StatusReason = 'provider-request-failed';

/** Runtime membership of the closed reason vocabulary, without a native runtime import. */
const KNOWN_REASONS: ReadonlySet<string> = new Set(STATUS_REASONS);

/** Marker thrown by every cooperative checkpoint. It is only ever identity
 *  compared, so a repository or provider error can never be mistaken for it. */
class CancellationSignal extends Error {
  constructor() {
    super('Foreground synchronization cancelled');
    this.name = 'CancellationSignal';
  }
}

/** Fields shared by every terminal result, computed once per settlement. */
interface OutcomeSeed {
  readonly journal: JournalOutcome;
  readonly content: ContentOutcome;
  readonly failure: StatusReason;
  readonly progress: ForegroundProgress;
  readonly historicalSuccess: JournalSuccessView | null;
  readonly scope: JournalScope | null;
}

/** Fields every terminal result shares before the terminal-specific detail. */
interface OutcomeBase {
  readonly application: 'not-applied';
  readonly progress: ForegroundProgress;
  readonly lastSuccess: JournalSuccessView | null;
}

/**
 * Single-flight foreground owner. `start()` coalesces duplicate calls onto the
 * same promise and performs one acquisition and one cycle; admission is released
 * only after the terminal result has settled, including cancellation, failure
 * and disposal paths (`FR-02`, NFR-02).
 */
export class ForegroundSessionOwner implements ForegroundSession {
  private readonly cancellation = new CancellationSignal();
  private readonly observers = new Set<ForegroundObserver>();
  private readonly control: CaptureControl = {
    checkpoint: () => this.checkpoint(),
    onCapture: progress => this.capture(progress),
  };

  private runPromise: Promise<ForegroundOutcome> | null = null;
  private disposing: Promise<void> | null = null;
  private ticket: AcquiredRun | null = null;
  private requestId: string | null = null;
  private unresolvedRequestId: string | null = null;
  private cancelJob: Promise<StatusReason | null> | null = null;
  private cancelRequested = false;
  private progress: ForegroundProgress | null = null;
  private scope: JournalScope | null = null;
  private outcome: ForegroundOutcome | null = null;
  private phase: ForegroundPhase = 'idle';
  private token = 0;
  private disposed = false;
  private cycle: ForegroundCycleFactory;

  constructor(private readonly ports: ForegroundSessionPorts) {
    this.cycle = ports.cycle;
  }

  /**
   * Admits one run or coalesces onto the in-flight one. A disposed owner rejects. A run with a
   * cycle of its own (a cleanup) rejects instead of coalescing: another run would not do its work.
   */
  start(cycle?: ForegroundCycleFactory): Promise<ForegroundOutcome> {
    if (this.runPromise !== null) {
      return cycle ? Promise.reject(new Error('Foreground session is busy')) : this.runPromise;
    }
    if (this.disposed) return Promise.reject(new Error('Foreground session is disposed'));
    this.cycle = cycle ?? this.ports.cycle;
    const started = this.execute();
    this.runPromise = started;
    void started.then(
      () => this.release(started),
      () => this.release(started),
    );
    return started;
  }

  /**
   * Records cancellation intent synchronously and dispatches native cancellation
   * at once; the run reports `cancelled` only after cooperative settlement. A
   * native cancellation failure surfaces as a fixed error and keeps admission
   * until the run settles (`FR-07`).
   */
  cancel(): void {
    if (this.disposed || this.phase !== 'admitted' || this.cancelRequested) return;
    this.cancelRequested = true;
    this.publish();
    void this.requestCancellation();
  }

  /**
   * Invalidates observers and the run token, requests cancellation, then awaits
   * settlement. A late completion cannot publish into a disposed owner (`FR-01`),
   * and repeated calls await the same settlement.
   */
  dispose(): Promise<void> {
    this.disposing ??= this.shutdown();
    return this.disposing;
  }

  private async shutdown(): Promise<void> {
    this.disposed = true;
    this.observers.clear();
    this.token += 1;
    this.phase = 'idle';
    this.outcome = null;
    this.progress = null;
    if (this.runPromise !== null) {
      if (!this.cancelRequested) {
        // Keep the intent for the in-flight run so its checkpoints stop new work;
        // settlement still retires native admission even though nothing publishes.
        this.cancelRequested = true;
        void this.requestCancellation();
      }
      try {
        await this.runPromise;
      } catch {
        // The run's own caller still observes any unexpected rejection.
      }
    }
    this.ticket = null;
    this.requestId = null;
    this.cancelJob = null;
    this.scope = null;
    this.cancelRequested = false;
  }

  /** Subscribes to status snapshots; the current snapshot is delivered immediately. */
  subscribe(observer: ForegroundObserver): () => void {
    this.observers.add(observer);
    observer(this.snapshot());
    return () => {
      this.observers.delete(observer);
    };
  }

  /** Current immutable status snapshot; safe to read after any settlement. */
  snapshot(): ForegroundStateSnapshot {
    return {
      token: this.token,
      phase: this.phase,
      cancelRequested: this.cancelRequested,
      scope: this.scope,
      progress: this.progress,
      outcome: this.outcome,
    };
  }

  /** One run; every branch settles so admission is always released. */
  private async execute(): Promise<ForegroundOutcome> {
    let outcome: ForegroundOutcome;
    try {
      outcome = await this.attempt();
    } catch (error) {
      outcome = mapped(
        { terminal: 'failed' },
        this.seed('incomplete', { status: 'not-checked' }, failureReason(error)),
        this.progressFrom(undefined),
        'failed',
      );
    }
    outcome = await this.project(outcome);
    this.settle(outcome);
    return outcome;
  }

  /**
   * Runs the projection, then the cover stage, only after a converged, finalized
   * run. The native ticket is already retired, so a later cancel is local intent
   * only, and no stage result can revoke the recorded journal outcome.
   */
  private async project(outcome: ForegroundOutcome): Promise<ForegroundOutcome> {
    const { projection, covers } = this.ports;
    const provider = this.ticket?.provider;
    if (outcome.terminal !== 'reconciled' || this.disposed || !(projection || covers)) return outcome;
    this.ticket = null;
    this.requestId = null;
    const control = { cancelled: () => this.cancelRequested };
    let result = outcome;
    if (projection) {
      try {
        const materialization = await projection(control);
        if (materialization) result = { ...outcome, materialization };
      } catch {
        // The port reports its own failures; the journal result stays as recorded.
      }
    }
    if (covers && provider && !this.disposed) {
      try {
        await covers(provider, control);
      } catch {
        // Covers are best effort: the stage counts its own failures.
      }
    }
    return result;
  }

  private async attempt(): Promise<ForegroundOutcome> {
    const requestId = this.reserve();
    let ticket: AcquiredRun;
    try {
      ticket = await this.acquire(requestId);
    } catch (error) {
      return this.acquisitionFailed(requestId, error);
    }
    this.ticket = ticket;
    this.scope = ticket.scope;
    this.publish();
    return this.cancelRequested ? this.cancelRun() : this.runCycle(ticket);
  }

  /** Opens a new admission. A previously unresolved correlation is retried as is. */
  private reserve(): string {
    const requestId = this.unresolvedRequestId ?? this.ports.nextRequestId();
    this.unresolvedRequestId = null;
    this.token += 1;
    this.phase = 'admitted';
    this.requestId = requestId;
    this.ticket = null;
    this.scope = null;
    this.cancelRequested = false;
    this.cancelJob = null;
    this.progress = null;
    this.outcome = null;
    this.publish();
    return requestId;
  }

  /** A lost or malformed reply may hide a native reservation under this
   *  correlation, so it is retried exactly once with the same ID (EC-27). */
  private async acquire(requestId: string): Promise<AcquiredRun> {
    try {
      return await this.ports.acquisition.acquire(requestId);
    } catch (lost) {
      if (this.cancelRequested) throw lost;
      return await this.ports.acquisition.acquire(requestId);
    }
  }

  private async acquisitionFailed(
    requestId: string,
    error: unknown,
  ): Promise<ForegroundOutcome> {
    if (this.cancelRequested) return this.cancelRun();
    if (!(await this.abandon(requestId))) this.unresolvedRequestId = requestId;
    return mapped(
      { terminal: 'failed' },
      this.seed('not-attempted', { status: 'not-checked' }, failureReason(error)),
      this.progressFrom(undefined),
      'failed',
    );
  }

  /** Correlated retirement of an unresolvable acquisition: cancel, then finish. */
  private async abandon(requestId: string): Promise<boolean> {
    let cancelled = true;
    try {
      await this.ports.cancellation.cancel({ requestId });
    } catch {
      cancelled = false;
    }
    let finished = true;
    try {
      await this.ports.finalization.finish({ requestId, terminal: 'failed' });
    } catch {
      finished = false;
    }
    // Both answers are required: only then is the correlation fully retired.
    return cancelled && finished;
  }

  private async runCycle(ticket: AcquiredRun): Promise<ForegroundOutcome> {
    try {
      const cycle = this.cycle(ticket.provider);
      const result = await cycle.run(this.control);
      // Cancellation requested before finalization wins over a completion dispatch.
      this.checkpoint();
      return await this.finalizeCycle(result);
    } catch (error) {
      return error === this.cancellation ? this.cancelRun() : this.failCycle(error);
    }
  }

  private finalizeCycle(cycle: SyncCycle): Promise<ForegroundOutcome> {
    if (cycle.status === 'deferred') {
      return this.finalize(
        'deferred',
        this.seed('not-attempted', { status: 'not-checked' }, 'capture-budget', cycle.progress),
      );
    }
    return this.finalize(
      'reconciled',
      this.seed('converged', contentOf(cycle.result), GENERIC_FAILURE, cycle.progress),
    );
  }

  private failCycle(error: unknown): Promise<ForegroundOutcome> {
    const verified = verifiedObjectsOf(error);
    const content: ContentOutcome =
      verified === null
        ? { status: 'not-checked' }
        : { status: 'incomplete', verifiedObjects: verified, scope: 'new-references-only' };
    return this.finalize('failed', this.seed('incomplete', content, failureReason(error)));
  }

  /**
   * Settles a cancelled run: native cancellation is awaited before finalization,
   * and its failure becomes a fixed error while still retiring admission (`FR-07`).
   */
  private async cancelRun(): Promise<ForegroundOutcome> {
    const cancelFailure = await this.requestCancellation();
    const journal: JournalOutcome = this.progress === null ? 'not-attempted' : 'incomplete';
    const reason = cancelFailure ?? 'foreground-cancelled';
    return this.finalize(
      cancelFailure === null ? 'cancelled' : 'failed',
      this.seed(journal, { status: 'not-checked' }, reason),
    );
  }

  /** Dispatches or reuses the single native cancellation for the current admission. */
  private requestCancellation(): Promise<StatusReason | null> {
    if (this.cancelJob !== null) return this.cancelJob;
    const target = this.target();
    if (target === null) return Promise.resolve(null);
    const job = this.ports.cancellation.cancel(target).then(
      () => null,
      (error: unknown) => failureReason(error),
    );
    this.cancelJob = job;
    return job;
  }

  /** Sends one terminal to native and maps the accepted answer; rejection is a fixed error. */
  private async finalize(
    terminal: ForegroundFinishTerminal,
    seed: OutcomeSeed,
  ): Promise<ForegroundOutcome> {
    const target = this.target();
    if (target === null) {
      return mapped({ terminal: 'failed' }, seed, this.progressFrom(undefined), terminal);
    }
    try {
      const result = await this.ports.finalization.finish({ ...target, terminal });
      return mapped(result, seed, this.progressFrom(undefined), terminal);
    } catch (error) {
      return mapped(
        { terminal: 'failed' },
        { ...seed, failure: failureReason(error) },
        this.progressFrom(undefined),
        'failed',
      );
    }
  }

  private target(): ForegroundTarget | null {
    if (this.ticket !== null) return { runId: this.ticket.runId };
    if (this.requestId !== null) return { requestId: this.requestId };
    return null;
  }

  private seed(
    journal: JournalOutcome,
    content: ContentOutcome,
    failure: StatusReason,
    progress?: CaptureProgress,
  ): OutcomeSeed {
    return {
      journal,
      content,
      failure,
      progress: this.progressFrom(progress),
      historicalSuccess: this.ticket?.lastSuccess ?? null,
      scope: this.scope,
    };
  }

  /** Latest reported batch wins unless the cycle supplied its own summary. */
  private progressFrom(source: CaptureProgress | undefined): ForegroundProgress {
    const chosen = source ?? this.progress;
    return {
      batches: chosen?.batches ?? 0,
      captured: chosen?.captured ?? 0,
      pending: chosen?.pending ?? false,
      cancelRequested: this.cancelRequested,
    };
  }

  private capture(progress: CaptureProgress): void {
    this.progress = {
      batches: progress.batches,
      captured: progress.captured,
      pending: progress.pending,
      cancelRequested: this.cancelRequested,
    };
    this.publish();
  }

  private checkpoint(): void {
    if (this.cancelRequested) throw this.cancellation;
  }

  /** Publishes the terminal result once; a disposed owner accepts no late write. */
  private settle(outcome: ForegroundOutcome): void {
    if (this.disposed) return;
    this.outcome = outcome;
    this.phase = 'finished';
    this.cancelJob = null;
    this.ticket = null;
    this.requestId = null;
    this.publish();
  }

  private release(started: Promise<ForegroundOutcome>): void {
    if (this.runPromise === started) this.runPromise = null;
  }

  private publish(): void {
    if (this.disposed) return;
    const snapshot = this.snapshot();
    for (const observer of [...this.observers]) observer(snapshot);
  }
}

/** Maps a native finalization answer without inferring one outcome from another.
 *  A reconciled reply is accepted only for a reconcile this run actually reached
 *  and only for the acquired configuration; anything else fails closed. */
function mapped(
  result: ForegroundFinishResult,
  seed: OutcomeSeed,
  progress: ForegroundProgress,
  requested: ForegroundFinishTerminal,
): ForegroundOutcome {
  const base: OutcomeBase = {
    application: 'not-applied' as const,
    progress,
    lastSuccess: seed.historicalSuccess,
  };
  switch (result.terminal) {
    case 'reconciled':
      return reconciled(result, seed, base, requested);
    case 'deferred':
      return {
        ...base,
        terminal: 'deferred',
        journal: 'not-attempted',
        content: seed.content,
        reason: 'capture-budget',
      };
    case 'cancelled':
      return {
        ...base,
        terminal: 'cancelled',
        journal: seed.journal,
        content: seed.content,
        reason: 'foreground-cancelled',
      };
    case 'stale':
      return {
        ...base,
        terminal: 'stale',
        journal: 'incomplete',
        content: seed.content,
        reason: 'stale-session',
      };
    case 'failed':
      return {
        ...base,
        terminal: 'failed',
        journal: seed.journal,
        content: seed.content,
        reason: seed.failure,
      };
    default:
      // A shape outside the contract fails closed instead of guessing a state.
      return {
        ...base,
        terminal: 'failed',
        journal: 'incomplete',
        content: seed.content,
        reason: GENERIC_FAILURE,
      };
  }
}

/**
 * Only a reconcile this run actually reached may report success, and only for the
 * configuration it acquired. A reconciled reply to another terminal is
 * inconsistent and fails closed; a different configuration is stale ownership.
 * Both retain the historical last success (`FR-11`, §5.1).
 */
function reconciled(
  result: Extract<ForegroundFinishResult, { terminal: 'reconciled' }>,
  seed: OutcomeSeed,
  base: OutcomeBase,
  requested: ForegroundFinishTerminal,
): ForegroundOutcome {
  if (requested !== 'reconciled') {
    return {
      ...base,
      terminal: 'failed',
      journal: 'incomplete',
      content: seed.content,
      reason: GENERIC_FAILURE,
    };
  }
  if (currentJournalSuccess(result.lastSuccess, seed.scope) === null) {
    return {
      ...base,
      terminal: 'stale',
      journal: 'incomplete',
      content: seed.content,
      reason: 'stale-session',
    };
  }
  return {
    ...base,
    terminal: 'reconciled',
    journal: 'converged',
    content: seed.content,
    reason: null,
    lastSuccess: result.lastSuccess,
  };
}

/** Prepared objects become content evidence; a void preparation stays not-checked. */
function contentOf(result: SyncResult): ContentOutcome {
  const preparation = result.preparation;
  return preparation
    ? { status: 'prepared', verifiedObjects: preparation.verifiedObjects, scope: 'new-references-only' }
    : { status: 'not-checked' };
}

/** A closed native code is preserved as the reason; anything else is the generic failure. */
function failureReason(error: unknown): StatusReason {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (isStatusReason(code)) return code;
  }
  return GENERIC_FAILURE;
}

function isStatusReason(value: unknown): value is StatusReason {
  return typeof value === 'string' && KNOWN_REASONS.has(value);
}

/** Aggregate count of fully verified objects carried by a classified preparation error. */
function verifiedObjectsOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as { scope?: unknown; verifiedObjects?: unknown };
  if (candidate.scope !== 'new-references-only') return null;
  const verified = candidate.verifiedObjects;
  return typeof verified === 'number' && Number.isSafeInteger(verified) && verified >= 0
    ? verified
    : null;
}
