/* SPDX-License-Identifier: MPL-2.0 */
import { SyncEngine, type CycleControl, type JournalProvider, type JournalRepository, type PublicationPreparation, type SyncResult } from './engine';

/** Cumulative result of one capture batch. `pending` is a remaining-work
 *  indicator only; it deliberately carries no exhaustive remaining count. */
export interface CaptureProgress { batches:number; captured:number; pending:boolean }
/** Foreground control for one explicit action: the engine checkpoint plus a
 *  per-batch progress sink. Narrow superset of the engine's `CycleControl`. */
export interface CaptureControl extends CycleControl {
  onCapture(progress: CaptureProgress): void;
}
export interface CaptureRepository extends JournalRepository {
  capture(maxSnapshots: number, control?: CycleControl): Promise<{captured:number; pending:boolean}>;
  /** Adds what this device read from the books it holds. Called once nothing awaits capture. */
  describe?(control?: CycleControl): Promise<unknown>;
}
export type SyncCycle =
  | {status:'deferred'; captured:number; progress?:CaptureProgress}
  | {status:'reconciled'; captured:number; result:SyncResult; progress?:CaptureProgress};

/** Batches per explicit action. A finite internal work-count budget, not a
 *  timing SLA: continuing edits yield a deferral rather than an unbounded drain. */
const CAPTURE_BATCHES = 8;
/** Snapshots coalesced per batch, matching the existing durable capture bound. */
const CAPTURE_BATCH_SIZE = 128;

/**
 * Moves the staged local edits into the local journal, one bounded batch at a time, and says
 * whether work remains. Local only: no provider request. An acknowledged batch stays durable
 * and an uncaptured snapshot stays staged, so a stop or a failure loses nothing.
 */
export async function drainCapture(
  local: Pick<CaptureRepository, 'capture'>, control?: CaptureControl,
): Promise<CaptureProgress> {
  let captured = 0;
  for (let batches = 1; ; batches++) {
    control?.checkpoint();
    // Preserve the legacy one-argument call so uncontroled callers keep their
    // exact invocation shape; the control reaches durable capture only when set.
    const batch = control
      ? await local.capture(CAPTURE_BATCH_SIZE, control)
      : await local.capture(CAPTURE_BATCH_SIZE);
    control?.checkpoint();
    captured += batch.captured;
    const progress = {batches,captured,pending:batch.pending};
    control?.onCapture(progress);
    if (!batch.pending || batches === CAPTURE_BATCHES) return progress;
  }
}

/** One bounded capture drain and reconcile cycle. No scheduling or credential
 *  acquisition. Provider I/O starts only once capture reports no pending work. */
export class SyncCoordinator {
  private running = false;
  private engine: SyncEngine;

  constructor(private local: CaptureRepository, remote: JournalProvider, publications: PublicationPreparation) {
    this.engine = new SyncEngine(local, remote, 4, publications);
  }

  async run(control?: CaptureControl): Promise<SyncCycle> {
    if (this.running) throw new Error('Sync cycle already running');
    this.running = true;
    try {
      const progress = await drainCapture(this.local, control);
      const {captured} = progress;
      // Budget exhausted with work still staged: defer without any provider call.
      if (progress.pending) {
        return control ? {status:'deferred',captured,progress} : {status:'deferred',captured};
      }
      await this.local.describe?.(control);
      control?.checkpoint();
      const result = await this.engine.synchronize(control);
      return control
        ? {status:'reconciled',captured,result,progress}
        : {status:'reconciled',captured,result};
    } finally {
      this.running = false;
    }
  }
}
