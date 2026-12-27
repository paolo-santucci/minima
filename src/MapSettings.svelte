<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { SettingsModel } from './lib/settings';

  /** The Book map menu of Settings (bible §6.8, spec OBS-012). */
  let { form, values, strings }: { form: ExportSettings; values: SettingsModel; strings: ExportStrings } = $props();
</script>

{#if form.vault.supported}
  <SettingsFolder {form} {values} {strings} key="map.canvasFolder" label={strings.canvasFolder} hint={strings.canvasHint} />
  <SettingsFolder {form} {values} {strings} key="map.coversFolder" label={strings.coversFolder} hint={strings.mapCoversHint} />
{/if}
<SettingsTemplates {form} {values} {strings} kind="canvas"
  title={{ key: 'map.canvasTitleTemplate', label: strings.canvasTitleTemplate }} />
