<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { SettingsModel } from './lib/settings';

  /** The Quotes menu of Settings (bible §6.8, spec OBS-014). */
  let { form, values, strings, shared }: {
    form: ExportSettings; values: SettingsModel; strings: ExportStrings;
    /** Quotes go to the share sheet, so they have no folder. */
    shared: boolean;
  } = $props();
</script>

{#if shared}
  <p class="settings-note">{strings.quotesShared}</p>
{:else if form.vault.supported}
  <SettingsFolder {form} {values} {strings} key="quote.folder" label={strings.quotesFolder} hint={strings.quotesHint} />
{/if}
<SettingsTemplates {form} {values} {strings} kind="quote" rows={15}
  title={{ key: 'quote.titleTemplate', label: strings.quoteTitleTemplate }}
  body={{ key: 'quote.template', label: strings.quoteTemplate }} />
