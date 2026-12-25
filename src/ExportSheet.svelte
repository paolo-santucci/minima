<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { cubicOut } from 'svelte/easing';
  import { fade } from 'svelte/transition';
  import Icon, { type IconName } from './Icon.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { VaultState } from './lib/vault';

  export type ExportAction = 'vault' | 'dialog' | 'download' | 'update-copy';

  /**
   * The export sheet over the book map (bible §6.3.1). It lists only the destinations this
   * platform supports and reports the one chosen; the application exports.
   */
  let { strings, native, vault, notesFolder, busy, fadeOut, onaction, onclose }: {
    strings: ExportStrings;
    /** A note can be written to a file the reader chooses. */
    native: boolean;
    /** Null while the grant is read: no row is drawn, so none changes its meaning under the pointer. */
    vault: VaultState | null;
    /** Vault-relative folder new notes go to; empty is the vault itself. */
    notesFolder: string;
    busy: boolean;
    fadeOut: number;
    onaction: (action: ExportAction) => void;
    onclose: () => void;
  } = $props();

  interface Row { action: ExportAction; icon: IconName; label: string; detail: string }
  const rows = $derived.by((): Row[] => {
    if (!vault) return [];
    if (vault.name !== null) return [
      { action: 'vault', icon: 'obsidian', label: strings.saveToVault, detail: notesFolder || vault.name },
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

  let sheet: HTMLElement;
  // Takes the focus when it opens; the map under it is inert while it is the topmost layer.
  $effect(() => { sheet.focus({ preventScroll: true }); });
</script>

<aside class="panel over-map" aria-label={strings.sheetTitle} tabindex="-1" bind:this={sheet} out:fade={{ duration: fadeOut, easing: cubicOut }}>
  <header><h2>{strings.sheetTitle}</h2><button class="icon-button" aria-label={strings.close} onclick={onclose}><Icon name="close" /></button></header>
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
</aside>
