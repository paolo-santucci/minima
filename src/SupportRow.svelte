<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import type { SettingsStrings } from './lib/strings';
  import { openSupportPage, SUPPORT_ADDRESS } from './lib/support';

  /** A row of Settings that opens the Ko-fi page of minima in the browser (bible §6.8). */
  let { strings }: { strings: SettingsStrings } = $props();

  let failed = $state(false);
  let failure = $state<HTMLElement>();

  async function visit() {
    failed = false;
    failed = !await openSupportPage();
    if (!failed) return;
    // The row is at the foot of the page: its answer would be drawn under the edge of the screen.
    await tick();
    failure?.scrollIntoView({ block: 'nearest' });
  }
</script>

<button class="settings-row" onclick={visit}>
  <span class="settings-row-text"><span>{strings.support}</span><span class="settings-detail">{strings.supportDetail}</span></span>
  <Icon name="forward" />
</button>
{#if failed}<p class="settings-failure" role="alert" bind:this={failure}>{strings.supportFailed(SUPPORT_ADDRESS)}</p>{/if}
