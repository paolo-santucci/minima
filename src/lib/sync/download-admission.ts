// SPDX-License-Identifier: MPL-2.0
/**
 * Admission of one tapped download: it reserves the foreground ticket the transfer runs
 * under and finishes it without a journal success. The caller releases the ticket.
 */
import type { CloudDownloadPorts } from './cloud-download';
import type { SyncForegroundPort } from './provider-session';

/** Refusals that mean the provider cannot be reached with what this device has now. */
const UNREACHABLE: ReadonlySet<unknown> = new Set(['inactive', 'unapproved', 'unverified', 'verification-failed',
  'credential-absent', 'reauthorization-required', 'offline']);

export interface DownloadAdmissionPorts {
  /** Whether a provider is active, no settings change is running and the device is online. */
  isAvailable(): boolean;
  nextRequestId(): string;
  foreground: Pick<SyncForegroundPort, 'acquire' | 'finish'>;
}

export function downloadAdmission(ports: DownloadAdmissionPorts): CloudDownloadPorts['admit'] {
  return async signal => {
    if (!ports.isAvailable()) return 'sync-off';
    const requestId = ports.nextRequestId();
    let run;
    try {
      run = await ports.foreground.acquire(requestId);
    } catch (refusal) {
      // A lost reply may hide a reservation, so it is retired by its correlation.
      await ports.foreground.finish({ requestId, terminal: 'failed' }).catch(() => undefined);
      const code = (refusal as { code?: unknown }).code;
      if (code === 'contention') return 'admission-busy';
      if (UNREACHABLE.has(code)) return 'sync-off';
      throw refusal;
    }
    const { runId } = run;
    return {
      session: run.provider,
      release: async () => {
        await ports.foreground.finish({ runId, terminal: signal.aborted ? 'cancelled' : 'deferred' });
      },
    };
  };
}
