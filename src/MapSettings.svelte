<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';

  /** The Book map section of Settings (bible §6.8, spec OBS-012). The Obsidian section reads the values it shows. */
  let { form, strings }: { form: ExportSettings; strings: ExportStrings } = $props();
  const id = $props.id();
</script>

<section class="settings-section" aria-labelledby={id}>
  <h3 class="settings-section-label" {id}>{strings.mapSection}</h3>
  {#if form.unreadable}
    <p class="settings-note">{strings.unreadable}</p>
  {:else if form.values}
    {@const values = form.values}
    {#if form.vault.supported}
      <SettingsFolder {form} {values} {strings} key="map.canvasFolder" label={strings.canvasFolder} hint={strings.canvasHint} />
      <SettingsFolder {form} {values} {strings} key="map.coversFolder" label={strings.coversFolder} hint={strings.mapCoversHint} />
    {/if}
    <SettingsTemplates {form} {values} {strings} kind="canvas"
      title={{ key: 'map.canvasTitleTemplate', label: strings.canvasTitleTemplate }} />
  {/if}
</section>
