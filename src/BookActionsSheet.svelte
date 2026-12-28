<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import type { BookActionsModel, BookMenuRow } from './lib/book-actions';
  import type { LibraryStrings } from './lib/strings';

  /**
   * The actions of one library book (bible §6.6), in the shared sheet (§6.3.1). It reads nothing:
   * the rows come from the model, which leaves out what does not apply, so no row is ever disabled.
   * The application removes it in `onclose` and decides what each action does.
   */
  let { model, strings, onaction, onclose, notices }: {
    model: BookActionsModel;
    strings: LibraryStrings;
    /** `trigger` is the pressed row, which the application may keep to return the focus. */
    onaction: (row: Exclude<BookMenuRow, 'divider'>, trigger: HTMLButtonElement) => void;
    onclose: () => void;
    /** The application's notices, which the modal sheet would otherwise make inert. */
    notices: Snippet;
  } = $props();

  const labels = $derived<Record<Exclude<BookMenuRow, 'divider'>, string>>({
    finish: strings.bookMenuFinish, unfinish: strings.bookMenuUnfinish, evict: strings.bookMenuEvict,
    merge: strings.bookMenuMerge(model.copies),
    export: strings.bookMenuExport, edit: strings.bookMenuEdit,
    clear: strings.bookMenuClear, remove: strings.bookMenuRemove,
  });
  /** No icon of its own marks "unfinished": it undoes the check, so it wears it too (bible §6.6, LIB-015). */
  const icons: Record<Exclude<BookMenuRow, 'divider'>, IconName> = {
    finish: 'check', unfinish: 'check', merge: 'merge', evict: 'cloud-off', export: 'export', edit: 'edit', clear: 'clear', remove: 'trash',
  };
  /** What a row keeps, said under its label. */
  const hints: Partial<Record<BookMenuRow, string>> = $derived({ evict: strings.bookMenuEvictHint, merge: strings.bookMenuMergeHint });
  const copyState = $derived(model.state === 'on-device' ? strings.bookStateOnDevice : strings.bookStateNotOnDevice);
  const { highlights, notes } = $derived(model.annotations);
  const subtitle = $derived([model.author, copyState, highlights > 0 && strings.annotationCount(highlights, notes)].filter(Boolean).join(' · '));
</script>

<Sheet title={model.title} bookTitle subtitle={subtitle} closeLabel={strings.close} {onclose}>
  <div class="sheet-rows" role="group" aria-label={strings.bookActions}>
    {#each model.rows as row, index (row === 'divider' ? 'divider-' + index : row)}
      {#if row === 'divider'}
        <hr class="sheet-divider" />
      {:else}
        <!-- The hint describes the row; its name stays the label alone. -->
        <button class="sheet-row" class:danger={row === 'clear' || row === 'remove'}
          aria-label={hints[row] ? labels[row] : undefined} aria-describedby={hints[row] ? row + '-hint' : undefined} onclick={event => onaction(row, event.currentTarget)}>
          <Icon name={icons[row]} />
          {#if hints[row]}
            <span class="settings-row-text"><span>{labels[row]}</span><span class="settings-detail" id={row + '-hint'}>{hints[row]}</span></span>
          {:else}{labels[row]}{/if}
        </button>
      {/if}
    {/each}
  </div>
  {@render notices()}
</Sheet>
