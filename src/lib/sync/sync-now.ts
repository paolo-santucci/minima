/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The "Synchronize now" action (spec §5.1, FR-03): the foreground run, then the catalogue run that
 * reads titles and covers of the listed files. One action covers both phases.
 */
import type { CatalogueRun } from './catalogue-run';
import type { ForegroundSession } from './foreground-session';

export interface SyncNow {
  /** Starts the action; while either phase runs, returns the running work. */
  start(): Promise<void>;
  readonly busy: boolean;
  /** Disposes the session, aborts the reading and resolves once both have settled. */
  dispose(): Promise<void>;
}

export interface SyncNowPorts {
  readonly session: Pick<ForegroundSession, 'start' | 'dispose'>;
  readonly catalogue: Pick<CatalogueRun, 'start' | 'cancel'>;
}

export function syncNow({ session, catalogue }: SyncNowPorts): SyncNow {
  let running: Promise<void> | undefined;
  let disposing: Promise<void> | undefined;

  async function run(): Promise<void> {
    // Resolves only after finalization and projection.
    const { terminal, discovery } = await session.start();
    if (disposing || discovery?.kind !== 'listed') return;
    // A deferred capture published nothing, but its listing is still worth reading.
    if (terminal !== 'reconciled' && terminal !== 'deferred') return;
    await catalogue.start(discovery.session, discovery.report);
  }

  async function shutdown(): Promise<void> {
    await Promise.all([session.dispose(), catalogue.cancel()]);
    // The caller of start() observes a rejection; disposal only waits for the end.
    await running?.catch(() => {});
  }

  return {
    start() {
      if (running) return running;
      if (disposing) return Promise.reject(new Error('Sync now is disposed'));
      running = run().finally(() => {
        running = undefined;
      });
      return running;
    },
    get busy() {
      return running !== undefined;
    },
    dispose() {
      disposing ??= shutdown();
      return disposing;
    },
  };
}
