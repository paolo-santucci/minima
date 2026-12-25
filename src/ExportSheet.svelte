<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { VaultState } from './lib/vault';

  export type ExportAction = 'vault' | 'map' | 'dialog' | 'download' | 'update-copy';

  /**
   * The export sheet over the book map or the library (bible §6.3.1). It lists only the destinations this
   * platform supports and reports the one chosen; the application exports.
   */
  let { strings, native, vault, notesFolder, canvasFolder, busy, onaction, onclose, notices }: {
    strings: ExportStrings;
    /** A note can be written to a file the reader chooses. */
    native: boolean;
    /** Null while the grant is read: no row is drawn, so none changes its meaning under the pointer. */
    vault: VaultState | null;
    /** Vault-relative folder new notes go to; empty is the vault itself. */
    notesFolder: string;
    /** The same for new maps. */
    canvasFolder: string;
    busy: boolean;
    onaction: (action: ExportAction) => void;
    onclose: () => void;
    /** The application's notices, which the modal sheet would otherwise make inert. */
    notices: Snippet;
  } = $props();

  interface Row { action: ExportAction; icon: IconName; label: string; detail: string }
  const rows = $derived.by((): Row[] => {
    if (!vault) return [];
    if (vault.name !== null) return [
      { action: 'vault', icon: 'obsidian', label: strings.saveToVault, detail: notesFolder || vault.name },
      { action: 'map', icon: 'obsidian', label: strings.exportMap, detail: strings.canvasIn(canvasFolder || vault.name) },
      { action: 'dialog', icon: 'export', label: strings.exportMarkdownTo, detail: strings.chooseDestination },
    ];
    // The copy actions deliver by browser download, which the native WebView ignores.
    if (native) return [{ action: 'dialog', icon: 'obsidian', label: strings.saveToVault, detail: strings.chooseDestination }];
    return [
      { action: 'download', icon: 'export', label: strings.exportMarkdown, detail: strings.downloadNote },
      { action: 'update-copy', icon: 'export', label: strings.updateMarkdown, detail: strings.updateMarkdownDetail },
    ];
  });
  const footer = $derived(vault?.name ? strings.vaultFooter(vault.name) : vault?.supported ? strings.noVaultFooter : '');
</script>

<Sheet title={strings.sheetTitle} closeLabel={strings.close} {onclose}>
  <div class="sheet-rows">
    {#each rows as row (row.action)}
      <button class="sheet-row" onclick={() => onaction(row.action)} disabled={busy}>
        <Icon name={row.icon} />
        <span class="settings-row-text">
          <span>{row.label}</span>
          <span class="settings-detail">{row.detail}</span>
        </span>
      </button>
    {/each}
  </div>
  {#if footer}<p class="settings-note">{footer}</p>{/if}
  {@render notices()}
</Sheet>
