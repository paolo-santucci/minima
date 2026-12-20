/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The cycle of one "Synchronize now" (spec §5.1): list the folder, publish the journal, then upload
 * the copies whose source files disappeared. The listing runs first so that a capture deferral still
 * leaves it useful, and its failure is a value, never a failure of the journal cycle (FR-04).
 */
import type { CaptureControl, SyncCoordinator, SyncCycle } from './coordinator';
import type { ProviderSession, SyncErrorCode } from './provider-session';
import type { DiscoveryReport, RemoteLibraryPort } from './remote-library';
import { runSourceFallback, type FallbackReport } from './source-fallback';

export type DiscoveryStage =
  | {
      readonly kind: 'listed';
      /** The provider session that listed, which the following catalogue run must read with. */
      readonly session: ProviderSession;
      readonly report: DiscoveryReport;
      /** `null` when the fallback could not read the journal or the held books; nothing was uploaded. */
      readonly fallback: FallbackReport | null;
    }
  | { readonly kind: 'not-listed'; readonly code: SyncErrorCode };

export type DiscoveringCycleResult = SyncCycle & { readonly discovery: DiscoveryStage };

export interface DiscoveringCyclePorts {
  readonly provider: ProviderSession;
  readonly remote: Pick<RemoteLibraryPort, 'discover'>;
  readonly coordinator: Pick<SyncCoordinator, 'run'>;
  readonly fallback: Parameters<typeof runSourceFallback>[0];
}

/**
 * @returns a cycle that rejects only with a cancellation checkpoint or a failure of the journal
 *   cycle itself; listing and fallback failures are reported in `discovery`
 */
export function discoveringCycle(ports: DiscoveringCyclePorts): {
  run(control: CaptureControl): Promise<DiscoveringCycleResult>;
} {
  return {
    async run(control) {
      control.checkpoint();
      // A rejection is an unmodelled reply; its text never leaves this boundary.
      const listing = await ports.remote
        .discover()
        .catch(() => ({ ok: false, code: 'provider-request-failed' }) as const);
      const cycle = await ports.coordinator.run(control);
      if (!listing.ok) return { ...cycle, discovery: { kind: 'not-listed', code: listing.code } };
      // The journal is already published, so an unreadable fallback input must not fail the cycle.
      const fallback = await runSourceFallback(
        ports.fallback,
        listing.value,
        control,
        cycle.status === 'reconciled',
      ).catch(() => null);
      return {
        ...cycle,
        discovery: { kind: 'listed', session: ports.provider, report: listing.value, fallback },
      };
    },
  };
}
