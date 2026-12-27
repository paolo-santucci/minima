<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { SyncDisplayState } from './lib/sync/foreground-status';
  import type { SyncMark } from './lib/sync/sync-line';

  /** The state of synchronization: the cloud with its mark, one sentence and what it means (bible §6.6, §6.8). */
  let { state, mark, title, text }: {
    /** Machine-readable, for tests; never shown. */
    state: SyncDisplayState;
    mark: SyncMark;
    title: string;
    text: string | null;
  } = $props();
</script>

<div class="sync-state" role="status" data-sync-state={state}>
  <Icon name="sync" {mark} />
  <div>
    <p class="sync-title">{title}</p>
    {#if text}<p class="sync-text">{text}</p>{/if}
  </div>
</div>
