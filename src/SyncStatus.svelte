<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import {
    FOREGROUND_STATE_LABELS,
    LOCAL_RETENTION_COPY,
    formatOutcome,
    foregroundDetailMessage,
    foregroundReasonMessage,
    type ForegroundOutcomeView,
    type ForegroundStatusView,
    type StatusReason,
  } from './lib/sync/foreground-status';
  import { formatMaterialization } from './lib/sync/foreground-status';
  import type { MaterializationReport } from './lib/sync/materialization-contract';
  import { syncStrings } from './lib/sync/sync-strings';

  interface Props {
    /** The single derived state of the library; an unknown outcome is displayed as error. */
    status: ForegroundStatusView;
    /** The terminal result of the last explicit action, or null before the first run. */
    outcome: ForegroundOutcomeView | null;
    /** Cumulative capture progress of the current action. */
    progress: { batches: number; captured: number; pending: boolean } | null;
    /** A run is admitted: cancellation is offered. The cloud icon starts a run, never this surface. */
    running: boolean;
    /** Why the cloud's action is unavailable, said here in words; null when every prerequisite holds. */
    disabledReason: StatusReason | null;
    /**
     * The latest additive M4 report (synchronization projection or lifecycle action).
     * It is independent of the M3 outcome rows and never replaces them.
     */
    materialization?: MaterializationReport | null;
    oncancel: () => void;
  }

  let { status, outcome, progress, running, disabledReason, materialization = null, oncancel }: Props = $props();

  /**
   * One visible label per displayed state. The state itself stays machine readable on
   * the live region, so the surface can be asserted without reading the copy.
   */
  const STATE_LABELS = FOREGROUND_STATE_LABELS;

  const stateLabel = $derived(STATE_LABELS[status.state]);
  const reasonMessage = $derived(foregroundReasonMessage(disabledReason ?? status.reason));
  const detailMessage = $derived(foregroundDetailMessage(status.detail));
  const outcomeRows = $derived(outcome ? formatOutcome(outcome) : []);
  // The M4 region is additive: the M3 journal, content and application rows keep
  // their own values and the materialization rows never replace them.
  const materializationRows = $derived(formatMaterialization(materialization ?? outcome?.materialization));
</script>

<section class="sync-status" aria-label={syncStrings.statusRegion}>
  <div class="sync-state" role="status" data-sync-state={status.state}>
    <p><strong>{stateLabel}</strong></p>
    {#if reasonMessage}<p class="sync-reason">{reasonMessage}</p>{/if}
    {#if detailMessage}<p class="sync-detail" data-sync-detail={status.detail}>{detailMessage}</p>{/if}
  </div>
  {#if running && progress && progress.captured > 0}
    <p class="sync-progress" data-sync-progress>{syncStrings.synchronizingChanges(progress.captured)}</p>
  {/if}
  {#if outcomeRows.length > 0}
    <dl class="sync-outcomes">
      {#each outcomeRows as row (row.outcome)}
        <div><dt>{row.label}</dt><dd data-sync-outcome={row.outcome}>{row.value}</dd></div>
      {/each}
    </dl>
  {/if}
  <dl class="sync-materialization" data-sync-materialization>
    {#each materializationRows as row (row.row + ':' + (row.bookId ?? '') + ':' + (row.entityKey ?? ''))}
      <div>
        <dt>{row.label}</dt>
        <dd data-sync-materialization-row={row.row} data-sync-materialization-status={row.status}>{row.value}</dd>
      </div>
    {/each}
  </dl>
  {#if status.lastSuccess}
    <p class="sync-last-success" data-sync-last-success>{status.lastSuccess}</p>
  {/if}
  <p class="sync-retention">{LOCAL_RETENTION_COPY}</p>
  {#if running}
    <div class="sync-actions">
      <button class="text-button" onclick={oncancel}>{syncStrings.cancelSynchronization}</button>
    </div>
  {/if}
</section>
