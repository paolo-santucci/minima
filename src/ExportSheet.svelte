<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import type { CardAlign, CardAnchor } from './lib/anchored-card';
  import { sectionToSetUp } from './lib/export-setup';
  import type { ExportStrings } from './lib/export-strings';
  import type { NoteDelivery } from './lib/obsidian-export';
  import type { VaultState } from './lib/vault';

  export type ExportAction = 'vault' | 'map' | 'dialog' | 'share' | 'download' | 'update-copy';

  /**
   * The export sheet over the book map or the library (bible §6.3.1), on a wide window a card under what
   * opened it. It lists only the destinations this platform supports and reports the one chosen; the
   * application exports, or opens Settings when the destination still has to be set up, which its row says.
   */
  let { strings, delivery, vault, notesFolder, canvasFolder, busy, anchor, align, onaction, onclose, notices }: {
    strings: ExportStrings;
    /** Where a note goes outside the vault. Null while it is read, like `vault`. */
    delivery: NoteDelivery | null;
    /** Null while the grant is read: no row is drawn, so none changes its meaning under the pointer. */
    vault: VaultState | null;
    /** Vault-relative folder new notes go to; empty is the vault itself. */
    notesFolder: string;
    /** The same for new maps; empty is not set up yet. */
    canvasFolder: string;
    busy: boolean;
    /** The map's Export button or the library book, and the edge the card shares with it. */
    anchor?: CardAnchor;
    align?: CardAlign;
    onaction: (action: ExportAction) => void;
    onclose: () => void;
    /** The application's notices, which the modal sheet would otherwise make inert. */
    notices: Snippet;
  } = $props();

  interface Row { action: ExportAction; icon: IconName; label: string; detail: string }
  const rows = $derived.by((): Row[] => {
    if (!vault || !delivery) return [];
    const share: Row = { action: 'share', icon: 'export', label: strings.shareNote, detail: strings.shareNoteDetail };
    if (vault.supported) return [
      { action: 'vault', icon: 'obsidian', label: strings.saveToVault,
        detail: sectionToSetUp('vault', vault, canvasFolder) ? strings.setUpInSettings : notesFolder || (vault.name ?? '') },
      { action: 'map', icon: 'obsidian', label: strings.exportMap,
        detail: sectionToSetUp('map', vault, canvasFolder) ? strings.setUpInSettings : strings.canvasIn(canvasFolder) },
      delivery === 'share' ? share : { action: 'dialog', icon: 'export', label: strings.exportMarkdownTo, detail: strings.chooseDestination },
    ];
    if (delivery === 'share') return [share];
    // The copy actions deliver by browser download, which the native WebView ignores.
    if (delivery === 'dialog') return [{ action: 'dialog', icon: 'obsidian', label: strings.saveToVault, detail: strings.chooseDestination }];
    return [
      { action: 'download', icon: 'export', label: strings.exportMarkdown, detail: strings.downloadNote },
      { action: 'update-copy', icon: 'export', label: strings.updateMarkdown, detail: strings.updateMarkdownDetail },
    ];
  });
  const footer = $derived(vault?.name ? strings.vaultFooter(vault.name) : '');
</script>

<Sheet title={strings.sheetTitle} closeLabel={strings.close} compact lightDismiss {anchor} {align} {onclose}>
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
