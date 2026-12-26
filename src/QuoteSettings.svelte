<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';

  /** The Quote export section of Settings (bible §6.8, spec OBS-014). The Obsidian section reads the values it shows. */
  let { form, strings, shared }: {
    form: ExportSettings;
    strings: ExportStrings;
    /** Quotes go to the share sheet, so they have no folder. */
    shared: boolean;
  } = $props();
  const id = $props.id();
</script>

<section class="settings-section" aria-labelledby={id}>
  <h3 class="settings-section-label" {id}>{strings.quoteSection}</h3>
  {#if form.unreadable}
    <p class="settings-note">{strings.unreadable}</p>
  {:else if form.values}
    {@const values = form.values}
    {#if shared}
      <p class="settings-note">{strings.quotesShared}</p>
    {:else if form.vault.supported}
      <SettingsFolder {form} {values} {strings} key="quote.folder" label={strings.quotesFolder} hint={strings.quotesHint} />
    {/if}
    <SettingsTemplates {form} {values} {strings} kind="quote" rows={15}
      title={{ key: 'quote.titleTemplate', label: strings.quoteTitleTemplate }}
      body={{ key: 'quote.template', label: strings.quoteTemplate }} />
  {/if}
</section>
