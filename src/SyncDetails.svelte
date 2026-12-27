<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import SyncState from './SyncState.svelte';
  import type { SyncDisplayState } from './lib/sync/foreground-status';
  import type { SyncMark } from './lib/sync/sync-line';
  import type { OverviewAction, SyncFact, SyncOverview } from './lib/sync/sync-overview';
  import { syncStrings } from './lib/sync/sync-strings';

  /**
   * The sync details of the library and the reader (bible §6.2, §6.6): the state in words, what can be
   * done about it, the facts, and the way to the Synchronization page. It starts no run: the cloud does.
   */
  let { state, mark, overview, facts, running, choices, oncancel, onaction, onmanage }: {
    state: SyncDisplayState;
    mark: SyncMark;
    overview: SyncOverview;
    facts: readonly SyncFact[];
    /** A run is under way: Cancel takes the place of the way to Settings. */
    running: boolean;
    /** The choices that wait for the reader, drawn between the state and the facts. */
    choices?: Snippet;
    oncancel: () => void;
    /** Absent in the reader, which leads to no setup. */
    onaction?: (action: OverviewAction) => void;
    onmanage?: () => void;
  } = $props();
</script>

<section class="sync-details" aria-label={syncStrings.statusRegion}>
  <SyncState {state} {mark} title={overview.title} text={overview.text} />
  {#if overview.action && onaction}
    {@const action = overview.action}
    <button class="filled-button sync-action" onclick={() => onaction(action)}>{syncStrings.overview.actions[action]}</button>
  {/if}
  {@render choices?.()}
  {#if facts.length}
    <dl class="sync-facts">
      {#each facts as { fact, label, value } (fact)}
        <div><dt>{label}</dt><dd data-sync-fact={fact}>{value}</dd></div>
      {/each}
    </dl>
  {/if}
  {#if running}
    <button class="text-button sync-cancel" onclick={oncancel}>{syncStrings.cancelSynchronization}</button>
  {:else if onmanage}
    <button class="settings-row sync-manage" onclick={onmanage}>
      <span class="settings-row-text"><span>{syncStrings.manage}</span></span>
      <Icon name="forward" />
    </button>
  {/if}
</section>
