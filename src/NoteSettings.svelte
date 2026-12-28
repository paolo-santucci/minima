<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { SettingsModel } from './lib/settings';

  /** The Book note menu of Settings (bible §6.8, spec UX-017): its folders in the vault and its templates. */
  let { form, values, strings }: { form: ExportSettings; values: SettingsModel; strings: ExportStrings } = $props();
</script>

{#if form.vault.supported}
  <SettingsFolder {form} {values} {strings} key="obsidian.notesFolder" label={strings.notesFolder} hint={strings.notesHint} />
  <SettingsFolder {form} {values} {strings} key="obsidian.coversFolder" label={strings.coversFolder} hint={strings.coversHint} />
{/if}
<SettingsTemplates {form} {values} {strings} kind="note" rows={19}
  title={{ key: 'obsidian.noteTitleTemplate', label: strings.noteTitleTemplate }}
  body={{ key: 'obsidian.noteTemplate', label: strings.noteTemplate }}
  highlight={{ key: 'obsidian.highlightTemplate', label: strings.highlightTemplate }} />
