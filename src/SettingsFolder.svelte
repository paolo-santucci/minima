<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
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
    <input {id} type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value={values[key]} disabled={form.vault.name === null}
      aria-invalid={!!form.errors[key]} aria-describedby="{id}-hint {id}-error"
      oninput={event => form.change(key, event.currentTarget.value)} />
    {#if form.vault.folderPicker}
      <button class="text-button" aria-label={strings.chooseFor(label)} onclick={() => form.chooseFolder(key)}>{strings.choose}</button>
    {/if}
  </div>
  <SettingsMessage {id} {hint} error={form.errors[key]} />
</div>
