<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';

  /** The Book map section of Settings (bible §6.8, spec OBS-012). The Obsidian section reads the values it shows. */
  let { form, strings }: { form: ExportSettings; strings: ExportStrings } = $props();
  const id = $props.id();
  let heading = $state<HTMLHeadingElement>();
  /** Brings the section to the top and moves the focus to its name, so the next Tab reaches its first control. */
  export function arrive(): void {
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }
</script>

<section class="settings-section" aria-labelledby={id}>
  <h3 class="settings-section-label" {id} tabindex="-1" bind:this={heading}>{strings.mapSection}</h3>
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
