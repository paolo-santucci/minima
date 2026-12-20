<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- CANON GAP: the canonical UI bible is absent, so this surface traces to the existing
     SyncSettings.svelte shape (a section with its own accessible name, a role="status"
     announcement region, a labelled action row) and to the shared button and text rules in
     src/style.css. No traced baseline covers the nine-state label set, the three separately
     labelled outcome rows, the additive M4 materialization rows, the scoped last-success
     line or the foreground action: those follow the approved foreground status contract,
     not a token. -->
<script lang="ts">
  import { tick } from 'svelte';
  import type { CataloguePhase } from './lib/sync/catalogue-run';
  import type { DiscoveryStage } from './lib/sync/discovery-cycle';
  import {
    formatListing,
    formatReading,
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

  interface Props {
    /** The single derived state of the library; an unknown outcome is displayed as error. */
    status: ForegroundStatusView;
    /** The terminal result of the last explicit action, or null before the first run. */
    outcome: ForegroundOutcomeView | null;
    /** Cumulative capture progress of the current action. */
    progress: { batches: number; captured: number; pending: boolean } | null;
    /** A run is admitted: cancellation is offered and a duplicate start coalesces. */
    running: boolean;
    /** Why the explicit action is unavailable; null when every prerequisite holds. */
    disabledReason: StatusReason | null;
    /**
     * The latest additive M4 report (synchronization projection or lifecycle action).
     * It is independent of the M3 outcome rows and never replaces them.
     */
    materialization?: MaterializationReport | null;
    /** How the folder listing of the last action went; absent before one ran. */
    discovery?: DiscoveryStage;
    /** The phase in which titles and covers of listed files are read. */
    reading?: CataloguePhase;
    /** The reader closed the Banner of this listing. */
    bannerDismissed?: boolean;
    ondismissbanner?: () => void;
    onstart: () => void;
    oncancel: () => void;
  }

  let { status, outcome, progress, running, disabledReason, materialization = null, discovery,
    reading = { kind: 'idle' }, bannerDismissed = false, ondismissbanner, onstart, oncancel }: Props = $props();

  const listing = $derived(formatListing(discovery));
  const readingRow = $derived(formatReading(reading));
  const folderRows = $derived([
    ...(listing?.presentation === 'row' ? [{ row: 'listing', label: listing.label, value: listing.value }] : []),
    ...(readingRow ? [{ row: 'reading', ...readingRow }] : []),
  ]);
  let startButton = $state<HTMLButtonElement>();

  async function dismissBanner(): Promise<void> {
    ondismissbanner?.();
    await tick();
    startButton?.focus();
  }

  /**
   * One visible label per displayed state. The state itself stays machine readable on
   * the live region, so the surface can be asserted without reading the copy.
   */
  const STATE_LABELS = FOREGROUND_STATE_LABELS;

  const stateLabel = $derived(STATE_LABELS[status.state]);
  const reasonMessage = $derived(foregroundReasonMessage(status.reason));
  const detailMessage = $derived(foregroundDetailMessage(status.detail));
  const outcomeRows = $derived(outcome ? formatOutcome(outcome) : []);
  // The M4 region is additive: the M3 journal, content and application rows keep
  // their own values and the materialization rows never replace them.
  const materializationRows = $derived(formatMaterialization(materialization ?? outcome?.materialization));
</script>

<section class="sync-status" aria-label="Synchronization status">
  <div class="sync-state" role="status" data-sync-state={status.state}>
    <p><strong>{stateLabel}</strong></p>
    {#if reasonMessage}<p class="sync-reason" id="sync-status-reason">{reasonMessage}</p>{/if}
    {#if detailMessage}<p class="sync-detail" data-sync-detail={status.detail}>{detailMessage}</p>{/if}
  </div>
  {#if running && progress && progress.captured > 0}
    <p class="sync-progress" data-sync-progress>Synchronizing {progress.captured === 1 ? '1 change' : progress.captured + ' changes'}.</p>
  {/if}
  {#if outcomeRows.length > 0}
    <dl class="sync-outcomes">
      {#each outcomeRows as row (row.outcome)}
        <div><dt>{row.label}</dt><dd data-sync-outcome={row.outcome}>{row.value}</dd></div>
      {/each}
    </dl>
  {/if}
  <!-- The folder's own rows, apart from the three outcomes (bible §6.8). Always present, so that
       what appears in it is announced; text only, with no spinner or bar (bible §7). -->
  <div aria-live="polite" data-sync-folder>
    {#if listing?.presentation === 'banner' && !bannerDismissed}
      <!-- CANON GAP: §6.7 names the Banner but gives no anatomy; this follows the result line. -->
      <div class="sync-banner" role="status" data-sync-banner>
        <p>{listing.value}</p>
        <button class="text-button" onclick={dismissBanner}>Dismiss</button>
      </div>
    {/if}
    {#if folderRows.length > 0}
      <dl class="sync-outcomes">
        {#each folderRows as row (row.row)}
          <div data-sync-folder-row={row.row}><dt>{row.label}</dt> <dd>{row.value}</dd></div>
        {/each}
      </dl>
    {/if}
  </div>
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
  <div class="sync-actions">
    <!-- The action stays enabled while a run is admitted: the application-owned
         session coalesces a duplicate start instead of queueing a second run. -->
    <button class="filled-button" bind:this={startButton} onclick={onstart} disabled={disabledReason !== null} aria-describedby={reasonMessage ? 'sync-status-reason' : undefined}>Synchronize now</button>
    {#if running}<button class="text-button" onclick={oncancel}>Cancel synchronization</button>{/if}
  </div>
</section>

<style>
  /* The Banner and the folder rows keep the section's own space.2 between them. */
  [data-sync-folder] { display: grid; gap: .5rem; }
  .sync-banner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; padding: .75rem 1rem; background: var(--page-card); border: var(--page-edge); border-radius: var(--radius-control); }
  .sync-banner p { flex: 1 1 12rem; }
</style>
