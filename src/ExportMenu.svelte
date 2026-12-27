<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import SettingsMessage from './SettingsMessage.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import { canOpenExport, EXPORT_KINDS, type ExportKind } from './lib/export-setup';
  import type { ExportStrings } from './lib/export-strings';
  import type { SettingKey, SettingsModel } from './lib/settings';

  /**
   * The Export section of the Settings page (bible §6.8, spec UX-017): the vault, which every export
   * shares, and one Row for the menu of each export. A menu that writes to the vault waits for it.
   */
  let { form, strings, shared, onopen }: {
    form: ExportSettings; strings: ExportStrings;
    /** Quotes go to the share sheet, so their menu needs no vault. */
    shared: boolean;
    onopen: (kind: ExportKind) => void;
  } = $props();
  const id = $props.id();
  const names: Record<ExportKind, string> = $derived({ note: strings.noteSection, map: strings.mapSection, quote: strings.quoteSection });
  /** Where the settings of each menu are kept. */
  const PREFIX: Record<ExportKind, string> = { note: 'obsidian.', map: 'map.', quote: 'quote.' };
  let heading = $state<HTMLHeadingElement>();

  /** Brings the section to the top and moves the focus to its name, so the next Tab reaches the vault. */
  export function arrive(): void {
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }

  /** What a Row says under its name: what is missing, or where the export goes. */
  function detail(kind: ExportKind, values: SettingsModel): string {
    if (!canOpenExport(kind, form.vault, shared)) return strings.vaultFirst;
    if (Object.entries(form.errors).some(([key, error]) => error && key.startsWith(PREFIX[kind]))) return strings.needsCorrection;
    if (kind === 'quote' && shared) return strings.shareSheet;
    if (form.vault.name === null) return '';
    const folder = (key: SettingKey) => values[key];
    switch (kind) {
      case 'note': return folder('obsidian.notesFolder') || form.vault.name;
      case 'map': return folder('map.canvasFolder') || strings.folderNeeded;
      case 'quote': return folder('quote.folder') || folder('obsidian.notesFolder') || form.vault.name;
    }
  }
</script>

<section class="settings-section" aria-labelledby="{id}-section">
  <h3 class="settings-label" id="{id}-section" tabindex="-1" bind:this={heading}>{strings.section}</h3>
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
    {:else}
      <p class="settings-note">{strings.vaultUnavailable}</p>
    {/if}
    {#each EXPORT_KINDS as kind (kind)}
      {@const line = detail(kind, values)}
      {@const waits = !canOpenExport(kind, form.vault, shared)}
      <button class="settings-row" data-opener={kind} disabled={waits} onclick={() => onopen(kind)}>
        <span class="settings-row-text">
          <span>{names[kind]}</span>
          {#if line}<span class="settings-detail">{line}</span>{/if}
        </span>
        <!-- In E-ink the disabled colour is black too: the missing chevron says that the row opens nothing yet. -->
        {#if !waits}<Icon name="forward" />{/if}
      </button>
    {/each}
  {/if}
</section>
