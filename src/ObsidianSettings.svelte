<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { onMount } from 'svelte';
  import SettingsFolder from './SettingsFolder.svelte';
  import SettingsMessage from './SettingsMessage.svelte';
  import SettingsTemplates from './SettingsTemplates.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';

  /**
   * The Obsidian section of Settings (bible §6.8, spec UX-017): the vault, the note and cover
   * folders and the note templates. It is the first export section, so it reads what they share.
   */
  let { form, strings, onloaded }: {
    form: ExportSettings; strings: ExportStrings;
    /** The export sections have their values, or say that they cannot be read. */
    onloaded: () => void;
  } = $props();
  const id = $props.id();
  onMount(() => { void form.load().then(onloaded); });
  let heading = $state<HTMLHeadingElement>();
  /** Brings the section to the top and moves the focus to its name, so the next Tab reaches its first control. */
  export function arrive(): void {
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }
</script>

<section class="settings-section" aria-labelledby="{id}-section">
  <h3 class="settings-section-label" id="{id}-section" tabindex="-1" bind:this={heading}>{strings.section}</h3>
  {#if form.unreadable}
    <p class="settings-note">{strings.unreadable}</p>
  {:else if form.values}
    {@const values = form.values}
    {#if form.vault.supported}
      <div class="settings-field">
        <label for="{id}-vault">{strings.vaultFolder}</label>
        <div class="settings-control">
          <input id="{id}-vault" type="text" readonly value={form.vault.name ?? strings.notChosen} aria-describedby="{id}-vault-hint {id}-vault-error" />
          <button class="text-button" aria-label={strings.chooseFor(strings.vaultFolder)} onclick={() => form.chooseVault()}>{strings.choose}</button>
        </div>
        <SettingsMessage id="{id}-vault" hint={strings.vaultHint} error={form.errors.vault} />
        {#if form.vault.name !== null && !form.vault.reachable}<p class="settings-failure" role="alert">{strings.vaultUnreachable}</p>{/if}
      </div>
      <SettingsFolder {form} {values} {strings} key="obsidian.notesFolder" label={strings.notesFolder} hint={strings.notesHint} />
      <SettingsFolder {form} {values} {strings} key="obsidian.coversFolder" label={strings.coversFolder} hint={strings.coversHint} />
    {:else}
      <p class="settings-note">{strings.vaultUnavailable}</p>
    {/if}
    <SettingsTemplates {form} {values} {strings} kind="note" rows={19}
      title={{ key: 'obsidian.noteTitleTemplate', label: strings.noteTitleTemplate }}
      body={{ key: 'obsidian.noteTemplate', label: strings.noteTemplate }} />
  {/if}
</section>
