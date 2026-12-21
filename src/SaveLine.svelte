<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The durability of the reading position as one quiet line (bible §6.7). It is drawn inside the
     controls' position row, on the controls' own opaque surface, so it can never sit over the
     book's text. A failed save is not shown here: it is a banner (ReaderNotices). -->
<script lang="ts">
  import type { SaveStatus } from './lib/reader-session';

  let { saveStatus }: { saveStatus: SaveStatus } = $props();

  const SAVE_LINES = { idle: 'Not saved yet', saving: 'Saving…', saved: 'Saved' } as const;
</script>

{#if saveStatus.kind !== 'failed'}
  <p class="save-line">{SAVE_LINES[saveStatus.kind]}</p>
{/if}
