<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- CANON GAP: the canonical UI bible is absent, so these notices reuse the existing
     .notice/.error surface, the shared button rules and the palette of src/style.css. -->
<script lang="ts">
  import type { SaveStatus } from './lib/reader-session';

  interface Props {
    /** Durability of the newest captured reading position. */
    saveStatus: SaveStatus;
    /** True from a 'fallback' resume plan until the user dismisses the notice. */
    resumeFallback: boolean;
    /** The saved/unsaved line renders only inside the temporary controls. */
    controlsVisible: boolean;
    onretry: () => void;
    ondismissFallback: () => void;
  }

  let { saveStatus, resumeFallback, controlsVisible, onretry, ondismissFallback }: Props = $props();

  const SAVE_LINES = { idle: 'Not saved yet', saving: 'Saving…', saved: 'Saved' } as const;
</script>

<!-- A pending data loss outranks the minimal view, so a failed save shows even with the
     controls hidden. No notice takes focus: they are reachable by Tab only. -->
{#if saveStatus.kind === 'failed'}
  <div class="notice reader-notice error" role="alert">
    <span>Reading position could not be saved.</span>
    <button type="button" onclick={onretry}>Retry</button>
  </div>
{:else if controlsVisible}
  <p class="save-line">{SAVE_LINES[saveStatus.kind]}</p>
{/if}
{#if resumeFallback}
  <div class="notice reader-notice" role="status">
    <span>Your saved position could not be restored. The book opened at a nearby position.</span>
    <button type="button" onclick={ondismissFallback}>Dismiss</button>
  </div>
{/if}
