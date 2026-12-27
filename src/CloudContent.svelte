<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { SettingsStrings } from './lib/strings';
  import type { CloudCleanup } from './lib/sync/cloud-cleanup';
  import type { CloudContents } from './lib/sync/cloud-contents';
  import type { RemovedBookRow } from './lib/sync/removed-books';

  /**
   * The Books in the cloud level (bible §6.8, LIB-013, LIB-018, LIB-019), drawn inside the Settings dialog:
   * the books of the sync folder by title, the removed ones with Restore, and the cleanups. It shows what
   * the application already read and reports what was asked for; its owner confirms and runs it, and holds
   * Back meanwhile. Without a cloud only the removed books are left to show.
   */
  let {
    strings, titleId, contents, unread, covers, connected, cleanable, when, restarted, running, restoringId, notice, onask, onrestore, oncancel, onback,
  }: {
    strings: SettingsStrings;
    /** The id of the heading, which labels the Settings dialog while this level is open. */
    titleId: string;
    contents: CloudContents;
    /** The last local read failed: the lists are older, or empty, so nothing is deleted on their word. */
    unread: boolean;
    /** Cover images by book, where the shelf has one. */
    covers: Readonly<Record<string, string | null>>;
    /** A cloud is in use. */
    connected: boolean;
    /** The cloud answers, so its files can be deleted. */
    cleanable: boolean;
    /** The last synchronization, inside a sentence. */
    when: string | null;
    /** The last synchronization found a cloud that another device started over. */
    restarted: boolean;
    /** A cleanup is under way: every control but its Cancel is held. */
    running: boolean;
    /** The book whose Restore is in flight: every control is held until it settles. */
    restoringId: string | null;
    notice: { kind: 'status' | 'alert'; text: string } | null;
    onask: (cleanup: CloudCleanup, trigger: EventTarget | null) => void;
    onrestore: (row: RemovedBookRow) => void;
    oncancel: () => void;
    onback: () => void;
  } = $props();

  let backButton = $state<HTMLButtonElement>();
  let restoreButtons = $state<(HTMLButtonElement | undefined)[]>([]);
  const deletes = $derived(cleanable && !unread);
  const held = $derived(running || restoringId !== null);
  const deletable = $derived(contents.removed.filter(({ deleted }) => !deleted).map(({ row }) => row.bookId));
  const lists = $derived([
    { id: 'only', label: strings.cloudOnly, books: contents.books.filter(({ onDevice }) => !onDevice) },
    { id: 'held', label: strings.cloudOnDevice, books: contents.books.filter(({ onDevice }) => onDevice) },
  ].filter(({ books }) => books.length > 0));

  export function focusBack() {
    backButton?.focus();
  }

  /** Focus goes to the Restore of the removed row at `index`; false when there is no such row. */
  export function focusRestoreAt(index: number): boolean {
    // bind:this leaves the unmounted row's element in the array: only a live row takes the focus.
    const button = index >= 0 && index < contents.removed.length ? restoreButtons[index] : undefined;
    if (!button?.isConnected) return false;
    button.focus();
    return true;
  }
</script>

{#snippet cover(bookId: string, title: string)}
  <!-- Too small for the typographic cover of the shelf: the initial stands for it. -->
  <span class="cloud-cover" aria-hidden="true">{#if covers[bookId]}<img src={covers[bookId]} alt="" />{:else}{[...title.trim()][0]?.toLocaleUpperCase() ?? ''}{/if}</span>
{/snippet}

<header class="settings-title">
  <button class="icon-button folder-back" bind:this={backButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
  <h2 id={titleId}>{connected ? strings.cloudBooks : strings.removedBooks}</h2>
</header>
{#if connected}<p class="folder-subtitle">{strings.cloudAsOf(when)}</p>{/if}
<!-- The status region is always present, so a screen reader announces the sentence put into it. -->
<div role="status">
  {#if running}<p class="settings-note">{strings.cloudWorking}</p>
  {:else if notice?.kind === 'status'}<p class="settings-note">{notice.text}</p>{/if}
</div>
{#if running}<button class="text-button" onclick={oncancel}>{strings.cancel}</button>{/if}
{#if unread}<p class="settings-failure" role="alert">{strings.cloudUnread}</p>{/if}
{#if notice?.kind === 'alert'}<p class="settings-failure" role="alert">{notice.text}</p>{/if}

{#if connected && restarted}
  <section class="settings-section" aria-labelledby="{titleId}-rejoin">
    <h3 class="settings-label" id="{titleId}-rejoin">{strings.cloudRejoin}</h3>
    <p class="settings-note">{strings.cloudRejoinNote}</p>
    <button class="settings-row" disabled={held} onclick={event => onask({ kind: 'rejoin', keep: 'device' }, event.currentTarget)}>
      <span class="settings-row-text"><span>{strings.cloudRejoinDevice}</span><span class="settings-detail">{strings.cloudRejoinDeviceDetail}</span></span>
    </button>
    <button class="settings-row" disabled={held} onclick={event => onask({ kind: 'rejoin', keep: 'cloud' }, event.currentTarget)}>
      <span class="settings-row-text"><span>{strings.cloudRejoinCloud}</span><span class="settings-detail">{strings.cloudRejoinCloudDetail}</span></span>
    </button>
  </section>
{/if}

{#if connected}
  {#each lists as { id, label, books } (id)}
    <section class="settings-section" aria-labelledby="{titleId}-{id}">
      <h3 class="settings-label" id="{titleId}-{id}">{label(books.length)}</h3>
      <div role="list" aria-labelledby="{titleId}-{id}">
        {#each books as book (book.bookId)}
          <div class="settings-row cloud-row" role="listitem">
            {@render cover(book.bookId, book.title)}
            <span class="settings-row-text"><span>{book.title}</span>{#if book.author}<span class="settings-detail">{book.author}</span>{/if}</span>
          </div>
        {/each}
      </div>
    </section>
  {:else}
    {#if !unread}<section class="settings-section"><p class="settings-note">{strings.cloudBooksEmpty}</p></section>{/if}
  {/each}
{/if}

{#if contents.removed.length}
  <section class="settings-section" aria-labelledby={connected ? titleId + '-removed' : titleId}>
    {#if connected}<h3 class="settings-label" id="{titleId}-removed">{strings.cloudRemoved(contents.removed.length)}</h3>{/if}
    <div role="list" aria-labelledby={connected ? titleId + '-removed' : titleId}>
      {#each contents.removed as { row, deleted }, index (row.bookId)}
        <div class="settings-row cloud-row" role="listitem">
          {@render cover(row.bookId, row.title)}
          <span class="settings-row-text">
            <span id="{titleId}-{index}">{row.title}</span>
            {#if row.author}<span class="settings-detail">{row.author}</span>{/if}
            {#if deleted}<span class="settings-detail">{strings.cloudDeleted}</span>{/if}
            <span class="cloud-actions">
              <button class="text-button" bind:this={restoreButtons[index]} aria-describedby="{titleId}-{index}" disabled={held}
                onclick={() => onrestore(row)}>{strings.restore}</button>
              {#if deletes && !deleted}
                <button class="text-button danger" aria-describedby="{titleId}-{index}" disabled={held}
                  onclick={event => onask({ kind: 'purge', bookIds: [row.bookId] }, event.currentTarget)}>{strings.cloudDelete}</button>
              {/if}
            </span>
          </span>
        </div>
      {/each}
    </div>
    {#if deletes && deletable.length > 1}
      <button class="settings-danger" disabled={held}
        onclick={event => onask({ kind: 'purge', bookIds: deletable }, event.currentTarget)}>{strings.cloudDeleteAll(deletable.length)}</button>
    {/if}
  </section>
{:else if !connected && !unread}
  <p class="settings-note">{strings.removedBooksEmpty}</p>
{/if}

{#if deletes}
  <section class="settings-section" aria-labelledby="{titleId}-restart">
    <h3 class="settings-label" id="{titleId}-restart">{strings.cloudWorst}</h3>
    <button class="settings-danger" disabled={held} onclick={event => onask({ kind: 'restart' }, event.currentTarget)}>{strings.cloudRestart}</button>
    <p class="settings-note">{strings.cloudRestartNote}</p>
  </section>
{/if}
