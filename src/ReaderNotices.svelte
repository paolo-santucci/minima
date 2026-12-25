<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- Reader notices (bible §6.7): a failed save is a banner (role="alert") because data is at risk, and
     a lost position is a status banner. They share the .notice surface and the text button. The quiet
     "Saved" line lives in the controls (SaveLine.svelte), not over the page. -->
<script lang="ts">
  import type { SaveStatus } from './lib/reader-session';
  import { readerStrings } from './lib/reader-strings';

  interface Props {
    /** Durability of the newest captured reading position. */
    saveStatus: SaveStatus;
    /** True from a 'fallback' resume plan until the user dismisses the notice. */
    resumeFallback: boolean;
    onretry: () => void;
    ondismissFallback: () => void;
  }

  let { saveStatus, resumeFallback, onretry, ondismissFallback }: Props = $props();
</script>

<!-- A pending data loss outranks the minimal view, so a failed save shows even with the
     controls hidden. No notice takes focus: they are reachable by Tab only. -->
{#if saveStatus.kind === 'failed'}
  <div class="notice reader-notice error" role="alert">
    <span>{readerStrings.positionNotSaved}</span>
    <button class="text-button" type="button" onclick={onretry}>{readerStrings.retry}</button>
  </div>
{/if}
{#if resumeFallback}
  <div class="notice reader-notice" role="status">
    <span>{readerStrings.positionNotRestored}</span>
    <button class="text-button" type="button" onclick={ondismissFallback}>{readerStrings.dismiss}</button>
  </div>
{/if}
