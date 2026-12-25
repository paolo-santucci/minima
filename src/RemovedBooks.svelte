<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { SettingsStrings } from './lib/strings';
  import type { RemovedBookRow } from './lib/sync/removed-books';

  /**
   * The Removed books level (bible §6.8, increment S): the third level of the Settings dialog,
   * drawn inside it and never as a dialog of its own. It only shows the rows it is given and
   * reports a tap on Restore; the list was built from the catalog and journal the shelf had
   * already loaded, so opening the level reads nothing. Its owner runs the Restore, holds Back
   * while it is pending and decides where the focus goes, through the three focus targets below.
   */
  let {
    strings, titleId, rows, restoringId, notice, onrestore, onback,
  }: {
    strings: SettingsStrings;
    /** The id of the heading, which labels the Settings dialog while this level is open. */
    titleId: string;
    rows: readonly RemovedBookRow[];
    /** The book whose Restore is in flight: every Restore is held until it settles. */
    restoringId: string | null;
    /** The last outcome: a status sentence after a Restore, or an alert that keeps its row. */
    notice: { kind: 'status' | 'alert'; text: string } | null;
    onrestore: (row: RemovedBookRow) => void;
    onback: () => void;
  } = $props();

  let backButton = $state<HTMLButtonElement>();
  let restoreButtons = $state<(HTMLButtonElement | undefined)[]>([]);

  /** Focus goes to Back on entry and when no row is left to take it. */
  export function focusBack() {
    backButton?.focus();
  }

  /** Focus goes to the Restore of the row at `index`; false when there is no such row. */
  export function focusRestoreAt(index: number): boolean {
    // bind:this leaves the unmounted row's element in the array: only a live row takes the focus.
    const button = index >= 0 && index < rows.length ? restoreButtons[index] : undefined;
    if (!button?.isConnected) return false;
    button.focus();
    return true;
  }

  /** Focus returns to the Restore of `bookId` after a failure; false when the row is gone. */
  export function focusRestoreOf(bookId: string): boolean {
    return focusRestoreAt(rows.findIndex((row) => row.bookId === bookId));
  }
</script>

<header class="settings-title">
  <button class="icon-button folder-back" bind:this={backButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
  <h2 id={titleId}>{strings.removedBooks}</h2>
</header>
<!-- The status region is always present so that a screen reader announces the sentence put into it;
     an alert is announced as it is inserted. -->
<div role="status">
  {#if notice?.kind === 'status'}<p class="settings-note">{notice.text}</p>{/if}
</div>
{#if notice?.kind === 'alert'}<p class="settings-failure" role="alert">{notice.text}</p>{/if}
{#if rows.length === 0}
  <p class="settings-note">{strings.removedBooksEmpty}</p>
{:else}
  <!-- A div list: a bare list would show bullets, and the canon has no list reset for this page. -->
  <div class="settings-section" role="list" aria-labelledby={titleId}>
    {#each rows as row, index (row.bookId)}
      <div class="settings-row removed-row" role="listitem">
        <span class="settings-row-text">
          <span id="{titleId}-{index}">{row.title}</span>
          {#if row.author}<span class="settings-detail">{row.author}</span>{/if}
        </span>
        <button class="text-button" bind:this={restoreButtons[index]} aria-describedby="{titleId}-{index}"
          disabled={restoringId !== null} onclick={() => onrestore(row)}>{strings.restore}</button>
      </div>
    {/each}
  </div>
{/if}
