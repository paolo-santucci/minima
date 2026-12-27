<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { lifecycleRowActions } from './lib/sync/catalog-actions';
  import type { CatalogAvailability, CatalogAvailabilityEntry } from './lib/sync/catalog-availability';
  import { formatMaterialization, formatOutcome, type ForegroundOutcomeView } from './lib/sync/foreground-status';
  import type { MaterializationReport } from './lib/sync/materialization-contract';
  import { syncStrings } from './lib/sync/sync-strings';

  /**
   * What the protocol did, for who wants it (bible §6.8): closed at first, at the foot of the Synchronization
   * page. The outcomes stay separate, so a synchronized journal never claims that files were checked.
   */
  let { outcome, materialization, lastSuccess, catalog, disabled, message, onverify }: {
    /** The terminal result of the last run, or null before the first one. */
    outcome: ForegroundOutcomeView | null;
    /** The latest report of a run or of a lifecycle action; it never replaces the outcome rows. */
    materialization: MaterializationReport | null;
    /** The last journal success as one sentence. */
    lastSuccess: string | null;
    catalog: CatalogAvailability | null;
    disabled: boolean;
    /** How the last lifecycle action ended. */
    message: string;
    onverify: (entry: CatalogAvailabilityEntry, trigger: HTMLElement) => void;
  } = $props();

  /** An older message belongs to an action of the library, so only the answer to a check asked here is shown. */
  let asked = $state(false);
  const outcomes = $derived(outcome ? formatOutcome(outcome) : []);
  const rows = $derived(formatMaterialization(materialization ?? outcome?.materialization));
  const unverified = $derived(catalog?.entries.filter((entry) => lifecycleRowActions(entry).verify) ?? []);
</script>

<details class="sync-technical">
  <summary><span>{syncStrings.technicalDetails}</span><Icon name="forward" /></summary>
  <dl class="sync-facts">
    {#each outcomes as row (row.outcome)}
      <div><dt>{row.label}</dt><dd data-sync-outcome={row.outcome}>{row.value}</dd></div>
    {/each}
    {#each rows as row (row.row + ':' + (row.bookId ?? '') + ':' + (row.entityKey ?? ''))}
      <div><dt>{row.label}</dt><dd data-sync-materialization-row={row.row} data-sync-materialization-status={row.status}>{row.value}</dd></div>
    {/each}
  </dl>
  {#if lastSuccess}<p class="settings-note" data-sync-last-success>{lastSuccess}</p>{/if}
  <p class="settings-note">{syncStrings.retention}</p>
  <div role="status">{#if asked && message}<p class="settings-note">{message}</p>{/if}</div>
  {#if unverified.length}
    <p class="sync-technical-label">{syncStrings.copiesToVerify}</p>
    {#each unverified as entry (entry.bookId)}
      <div class="settings-row removed-row" data-unverified={entry.bookId}>
        <span class="settings-row-text" id="unverified-{entry.bookId}">{entry.localMetadata?.title || entry.localMetadata?.filename}</span>
        <button class="text-button" aria-describedby="unverified-{entry.bookId}" {disabled}
          onclick={(event) => { asked = true; onverify(entry, event.currentTarget); }}>{syncStrings.verifyCopy}</button>
      </div>
    {/each}
  {/if}
</details>
