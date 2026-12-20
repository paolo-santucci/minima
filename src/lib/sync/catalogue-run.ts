// SPDX-License-Identifier: MPL-2.0
/**
 * The catalogue run (spec §5.1, FR-03): the phase after a synchronization in
 * which the titles and covers of listed files are read. It owns the abort
 * signal, the phase shown to the user and the single flight of
 * {@link runExtractionQueue}. It never touches the synchronization result: a
 * failed read or shelf reload only ends the phase.
 */
import type { ExtractionPorts } from '../remote-extraction';
import type { ProviderSession } from './provider-session';
import { runExtractionQueue, type QueueLibrary, type QueueSummary } from './remote-extraction-queue';
import type { DiscoveryReport } from './remote-library';

export type CataloguePhase = { kind: 'idle' } | { kind: 'reading'; recorded: number; total: number };

export interface CatalogueSummary {
  /** `null` when the run failed: a listing, read, recording or shelf reload rejected. */
  queue: QueueSummary | null;
  /**
   * Files known to still have no title after this run. A lower bound when more
   * files wait than one run collects; the shelf's own count is authoritative.
   */
  unread: number;
}

export interface CataloguePorts {
  library(session: ProviderSession): QueueLibrary;
  makeThumbnail: ExtractionPorts['makeThumbnail'];
  reloadShelf(): Promise<void>;
}

export class CatalogueRun {
  private running: { controller: AbortController; done: Promise<CatalogueSummary> } | undefined;

  constructor(
    private readonly ports: CataloguePorts,
    private readonly observe: (phase: CataloguePhase) => void,
  ) {}

  /** Starts reading; while a run is in progress, returns that run's promise. */
  start(session: ProviderSession, report: DiscoveryReport): Promise<CatalogueSummary> {
    if (this.running) return this.running.done;
    const controller = new AbortController();
    const done = this.read(session, report, controller.signal).finally(() => {
      this.running = undefined;
      this.observe({ kind: 'idle' });
    });
    this.running = { controller, done };
    return done;
  }

  /** Aborts the run and resolves once its request in progress has settled. */
  async cancel(): Promise<void> {
    this.running?.controller.abort();
    await this.running?.done;
  }

  private async read(session: ProviderSession, report: DiscoveryReport, signal: AbortSignal): Promise<CatalogueSummary> {
    let total = 0;
    let recorded = 0;
    let titled = 0;
    let queue: QueueSummary | null = null;
    try {
      queue = await runExtractionQueue(this.ports.library(session), {
        rangeReads: report.rangeReads,
        signal,
        makeThumbnail: this.ports.makeThumbnail,
        onCollected: (count) => {
          total = count;
          if (total > 0) this.observe({ kind: 'reading', recorded, total });
        },
        onRecorded: async (status) => {
          recorded += 1;
          if (status !== 'failed') titled += 1;
          if (signal.aborted) return;
          this.observe({ kind: 'reading', recorded, total });
          await this.ports.reloadShelf();
        },
      });
    } catch {
      // Reported as `queue: null`; the synchronization result stands on its own (FR-04).
    }
    return { queue, unread: Math.max(0, Math.max(total, report.pendingExtraction) - titled) };
  }
}
