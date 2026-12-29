<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { FEEDBACK_ADDRESS, openFeedbackEmail } from './lib/feedback';
  import type { SettingsStrings } from './lib/strings';

  /** A row of Settings that opens an email to minima (bible §6.8). */
  let { strings }: { strings: SettingsStrings } = $props();

  let failed = $state(false);
  let failure = $state<HTMLElement>();

  async function write() {
    failed = false;
    failed = !await openFeedbackEmail({ subject: strings.feedbackSubject, note: strings.feedbackNote });
    if (!failed) return;
    // The row is at the foot of the page: its answer would be drawn under the edge of the screen.
    await tick();
    failure?.scrollIntoView({ block: 'nearest' });
  }
</script>

<button class="settings-row" onclick={write}>
  <span class="settings-row-text"><span>{strings.feedback}</span><span class="settings-detail">{strings.feedbackDetail(FEEDBACK_ADDRESS)}</span></span>
  <Icon name="forward" />
</button>
{#if failed}<p class="settings-failure" role="alert" bind:this={failure}>{strings.feedbackFailed(FEEDBACK_ADDRESS)}</p>{/if}
