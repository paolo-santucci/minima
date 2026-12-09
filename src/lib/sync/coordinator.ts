/* SPDX-License-Identifier: MPL-2.0 */
import { SyncEngine, type JournalProvider, type JournalRepository, type PublicationPreparation, type SyncResult } from './engine';

export interface CaptureRepository extends JournalRepository {
  capture(maxSnapshots: number): Promise<{captured:number; pending:boolean}>;
}
export type SyncCycle =
  | {status:'deferred'; captured:number}
  | {status:'reconciled'; captured:number; result:SyncResult};

/** One bounded capture/reconcile cycle. No scheduling or credential acquisition. */
export class SyncCoordinator {
  private running = false;
  private engine: SyncEngine;

  constructor(private local: CaptureRepository, remote: JournalProvider, publications: PublicationPreparation) {
    this.engine = new SyncEngine(local, remote, 4, publications);
  }

  async run(): Promise<SyncCycle> {
    if (this.running) throw new Error('Sync cycle already running');
    this.running = true;
    try {
      const capture = await this.local.capture(128);
      // Do not publish a partially drained initial outbox. The caller can retry;
      // acknowledged operations remain durable and the rest stays staged.
      if (capture.pending) return {status:'deferred',captured:capture.captured};
      const result = await this.engine.synchronize();
      return {status:'reconciled',captured:capture.captured,result};
    } finally {
      this.running = false;
    }
  }
}
