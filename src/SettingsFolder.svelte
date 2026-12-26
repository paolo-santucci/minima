<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import FolderInput from './FolderInput.svelte';
  import SettingsMessage from './SettingsMessage.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { SettingKey, SettingsModel } from './lib/settings';

  /** A folder inside the vault, typed or chosen; it waits for a vault (bible §6.8). */
  let { form, values, strings, key, label, hint }: {
    form: ExportSettings; values: SettingsModel; strings: ExportStrings; key: SettingKey; label: string; hint: string;
  } = $props();
  const id = $props.id();
</script>

<div class="settings-field">
  <label for={id}>{label}</label>
  <div class="settings-control">
    <FolderInput {id} value={values[key]} label={strings.vaultFolders} disabled={form.vault.name === null}
      invalid={!!form.errors[key]} onchange={value => form.change(key, value)} />
    {#if form.vault.folderPicker}
      <button class="text-button" aria-label={strings.chooseFor(label)} onclick={() => form.chooseFolder(key)}>{strings.choose}</button>
    {/if}
  </div>
  <SettingsMessage {id} {hint} error={form.errors[key]} />
</div>
