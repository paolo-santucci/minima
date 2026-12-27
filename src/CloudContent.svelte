<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { SettingsStrings } from './lib/strings';
  import type { CloudCleanup } from './lib/sync/cloud-cleanup';
  import type { CloudContents } from './lib/sync/cloud-contents';

  /**
   * The Cloud content level (bible §6.8, LIB-018 and LIB-019), drawn inside the Settings dialog: the
   * books of the sync folder by title, and the cleanups. It shows what the application already read
   * and reports which cleanup was asked for; its owner confirms and runs it, and holds Back meanwhile.
   */
  let {
    strings, titleId, contents, restarted, running, notice, onask, oncancel, onback,
  }: {
    strings: SettingsStrings;
    /** The id of the heading, which labels the Settings dialog while this level is open. */
    titleId: string;
    contents: CloudContents;
    /** The last synchronization found a cloud that another device started over. */
    restarted: boolean;
    /** A cleanup is under way: every control but its Cancel is held. */
    running: boolean;
    notice: { kind: 'status' | 'alert'; text: string } | null;
    onask: (cleanup: CloudCleanup, trigger: EventTarget | null) => void;
    oncancel: () => void;
    onback: () => void;
  } = $props();

  let backButton = $state<HTMLButtonElement>();
  const deletable = $derived(contents.removed.filter(({ deleted }) => !deleted).map(({ row }) => row.bookId));

  export function focusBack() {
    backButton?.focus();
  }
</script>

<header class="settings-title">
  <button class="icon-button folder-back" bind:this={backButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
  <h2 id={titleId}>{strings.cloudContent}</h2>
</header>
<p class="folder-subtitle">{strings.cloudAsOf}</p>
<div role="status">
  {#if running}<p class="settings-note">{strings.cloudWorking}</p>
  {:else if notice?.kind === 'status'}<p class="settings-note">{notice.text}</p>{/if}
</div>
{#if running}<button class="text-button" onclick={oncancel}>{strings.cancel}</button>{/if}
{#if notice?.kind === 'alert'}<p class="settings-failure" role="alert">{notice.text}</p>{/if}

{#if restarted}
  <section class="settings-section" aria-labelledby="{titleId}-rejoin">
    <h3 class="settings-section-label" id="{titleId}-rejoin">{strings.cloudRejoin}</h3>
    <p class="settings-note">{strings.cloudRejoinNote}</p>
    <button class="settings-row" disabled={running} onclick={event => onask({ kind: 'rejoin', keep: 'device' }, event.currentTarget)}>
      <span class="settings-row-text"><span>{strings.cloudRejoinDevice}</span><span class="settings-detail">{strings.cloudRejoinDeviceDetail}</span></span>
    </button>
    <button class="settings-row" disabled={running} onclick={event => onask({ kind: 'rejoin', keep: 'cloud' }, event.currentTarget)}>
      <span class="settings-row-text"><span>{strings.cloudRejoinCloud}</span><span class="settings-detail">{strings.cloudRejoinCloudDetail}</span></span>
    </button>
  </section>
{/if}

<section class="settings-section" aria-labelledby="{titleId}-books">
  <h3 class="settings-section-label" id="{titleId}-books">{strings.cloudBooks}</h3>
  {#if contents.books.length === 0}
    <p class="settings-note">{strings.cloudBooksEmpty}</p>
  {:else}
    <div role="list" aria-labelledby="{titleId}-books">
      {#each contents.books as book (book.bookId)}
        <div class="settings-row" role="listitem">
          <span class="settings-row-text">
            <span>{book.title}</span>
            <span class="settings-detail">{book.author ? book.author + ' · ' : ''}{book.onDevice ? strings.cloudOnDevice : strings.cloudOnly}</span>
          </span>
        </div>
      {/each}
    </div>
  {/if}
</section>

{#if contents.removed.length}
  <section class="settings-section" aria-labelledby="{titleId}-removed">
    <h3 class="settings-section-label" id="{titleId}-removed">{strings.removedBooks}</h3>
    <div role="list" aria-labelledby="{titleId}-removed">
      {#each contents.removed as { row, deleted }, index (row.bookId)}
        <div class="settings-row removed-row" role="listitem">
          <span class="settings-row-text">
            <span id="{titleId}-{index}">{row.title}</span>
            {#if row.author}<span class="settings-detail">{row.author}</span>{/if}
            {#if deleted}<span class="settings-detail">{strings.cloudDeleted}</span>{/if}
          </span>
          {#if !deleted}
            <button class="text-button" aria-describedby="{titleId}-{index}" disabled={running}
              onclick={event => onask({ kind: 'purge', bookIds: [row.bookId] }, event.currentTarget)}>{strings.cloudDelete}</button>
          {/if}
        </div>
      {/each}
    </div>
    {#if deletable.length > 1}
      <button class="settings-danger" disabled={running}
        onclick={event => onask({ kind: 'purge', bookIds: deletable }, event.currentTarget)}>{strings.cloudDeleteAll(deletable.length)}</button>
    {/if}
  </section>
{/if}

<section class="settings-section" aria-labelledby="{titleId}-restart">
  <h3 class="settings-section-label" id="{titleId}-restart">{strings.cloudWorst}</h3>
  <p class="settings-note">{strings.cloudRestartNote}</p>
  <button class="settings-danger" disabled={running} onclick={event => onask({ kind: 'restart' }, event.currentTarget)}>{strings.cloudRestart}</button>
</section>
