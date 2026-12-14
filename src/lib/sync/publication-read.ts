/* SPDX-License-Identifier: MPL-2.0 */
import type { ProviderSession, SyncForegroundPort } from './provider-session';
import type { PublicationObjects } from './publications';

/** Injected capabilities of one explicit publication body read. */
export interface PublicationReadPorts {
  readonly foreground: Pick<SyncForegroundPort, 'acquire' | 'cancel' | 'finish'>;
  readonly nextRequestId: () => string;
  readonly open: (provider: ProviderSession) => Pick<PublicationObjects, 'read'>;
}

function cancelled(): Error {
  return Object.assign(new Error('Publication read cancelled'), {code: 'cancelled'});
}

/** Fixed sentence: a native rejection may carry a destination or a path. */
function reportUnreleased(): void {
  console.error('Minima: publication read ticket was not released');
}

/**
 * Read one publication body under its own foreground ticket, which is finalized
 * without a journal success. Aborting `signal` settles the call with a
 * `cancelled` error and records cancellation on the ticket. The native binary
 * transport cannot be interrupted, so a late reply is discarded.
 *
 * A rejected acquisition may still hold a native reservation, so it is retired
 * by its correlation before the rejection propagates. A failed retirement or
 * finalization is reported and never replaces the read's own result.
 */
export async function readCancellablePublication(
  ports: PublicationReadPorts,
  bookId: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  const requestId = ports.nextRequestId();
  let run;
  try {
    run = await ports.foreground.acquire(requestId);
  } catch (lost) {
    await ports.foreground.cancel({requestId}).catch(reportUnreleased);
    await ports.foreground.finish({requestId, terminal: 'failed'}).catch(reportUnreleased);
    throw lost;
  }
  let onAbort = () => {};
  try {
    if (signal?.aborted) throw cancelled();
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(cancelled());
      signal?.addEventListener('abort', onAbort, {once: true});
    });
    return await Promise.race([ports.open(run.provider).read(bookId), aborted]);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    const wasCancelled = signal?.aborted === true;
    if (wasCancelled) await ports.foreground.cancel({runId: run.runId}).catch(reportUnreleased);
    await ports.foreground
      .finish({runId: run.runId, terminal: wasCancelled ? 'cancelled' : 'deferred'})
      .catch(reportUnreleased);
  }
}
