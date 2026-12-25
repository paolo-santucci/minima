<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The durability of the reading position (bible §6.2, §6.7), for assistive technology only: saving
     is the normal case, so the controls draw nothing for it. A failed save is a banner (ReaderNotices). -->
<script lang="ts">
  import type { SaveStatus } from './lib/reader-session';
  import { readerStrings } from './lib/reader-strings';

  let { saveStatus }: { saveStatus: SaveStatus } = $props();

  const SAVE_LINES = { idle: readerStrings.saveIdle, saving: readerStrings.saving, saved: readerStrings.saved } as const;
</script>

{#if saveStatus.kind !== 'failed'}
  <p class="save-line visually-hidden">{SAVE_LINES[saveStatus.kind]}</p>
{/if}
