<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import RemovedBooks from './RemovedBooks.svelte';
  import SyncSettings from './SyncSettings.svelte';
  import { settingsBack } from './lib/back-stack';
  import { lastSynchronized, providerRow, type ShelfCounts } from './lib/sync/sync-section';
  import type { SettingsStrings } from './lib/strings';
  import type { RemovedBookRow } from './lib/sync/removed-books';
  import { syncSettings, type SyncSettingsSnapshot } from './lib/sync/provider-session';
  import type { JournalSuccessView, StatusReason } from './lib/sync/foreground-status';

  /**
   * The Settings page (bible §6.8): one full-screen modal in the Folder screen pattern (§6.6)
   * with three local levels, the page, the setup sub-page and Removed books, never two nested
   * dialogs. It opens when mounted; its owner removes it in `onclose` and then restores the
   * focus to the gear. It owns Disconnect (behind a Dialog, §6.7) and the in-flight Restore of
   * a removed book (which holds Back); the snapshot, the lifecycle hooks, the transition flag
   * and the Restore itself belong to the application. The Obsidian section is the
   * application's `obsidian` snippet, which owns its settings; the Book map and Quote export
   * sections are inert: a heading and one note each, no control, no stored setting, no read.
   */
  let {
    strings, preview, ready, unreadable = false, snapshot, lastSuccess, counts, now, transition,
    foregroundReason, onbeforechange, onchanged, onclose, notices, obsidian, removed, onrestore,
  }: {
    strings: SettingsStrings;
    /** Browser preview: the section shows the preview sentence only; no row, no Disconnect, no setup, no call. */
    preview: boolean;
    /** The application's snapshot has been read. False: no row is drawn, so `Not connected` never flashes first. */
    ready: boolean;
    /** The last read failed: the section says so instead of showing rows. Only meaningful while not ready. */
    unreadable?: boolean;
    snapshot: SyncSettingsSnapshot | null;
    /** The last success, already scoped to the current configuration. */
    lastSuccess: JournalSuccessView | null;
    counts: ShelfCounts;
    now: Date;
    /** A connect, switch or disconnect is in flight: Back and Escape hold. */
    transition: boolean;
    /** Passed through to the setup form, unchanged. */
    foregroundReason: StatusReason | null;
    onbeforechange: () => void | Promise<void>;
    onchanged: () => void | Promise<void>;
    /** The native dialog closed (Back at page level, Escape, or the owner closing it). */
    onclose: () => void;
    /** The application's notices, which the modal would otherwise make inert. */
    notices: Snippet;
    /** The Obsidian section, after Synchronization. */
    obsidian: Snippet;
    /** The removed books, built by the application from the catalog and journal it already loaded. */
    removed: readonly RemovedBookRow[];
    /**
     * Restores one row. `applied` says whether the row left the list; `message` is the sentence to
     * announce, a status when applied and an alert when not. The list is already refreshed when it resolves.
     */
    onrestore: (row: RemovedBookRow) => Promise<{ applied: boolean; message: string }>;
  } = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let backButton = $state<HTMLButtonElement>();
  let subBackButton = $state<HTMLButtonElement>();
  let providerButton = $state<HTMLButtonElement>();
  let disconnectButton = $state<HTMLButtonElement>();
  let removedButton = $state<HTMLButtonElement>();
  let setup = $state<ReturnType<typeof SyncSettings>>();
  let removedLevel = $state<ReturnType<typeof RemovedBooks>>();

  let level = $state<'page' | 'sync-setup' | 'removed-books'>('page');
  let confirming = $state<'disconnect' | null>(null);
  let disconnecting = $state(false);
  let failure = $state('');
  /** The book whose Restore is in flight; any value holds Back and Escape. */
  let restoringId = $state<string | null>(null);
  let restoreNotice = $state<{ kind: 'status' | 'alert'; text: string } | null>(null);

  // Modal, so the library behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  const row = $derived(ready && snapshot !== null ? providerRow(snapshot, strings) : null);
  /** Only a provider that is set up can be disconnected; recovery of the others goes through the row. */
  const canDisconnect = $derived(
    row !== null && (row.state === 'connected' || row.state === 'needs-authorization' || row.state === 'needs-approval'),
  );
  const providerName = $derived(snapshot?.provider ? strings.providerName(snapshot.provider.kind) : '');
  const removedCount = $derived(strings.removedBookCount(removed.length));
  /** In this order (bible §6.8); each is a heading and one note, nothing to focus or store. */
  const placeholders = $derived([strings.placeholderBookMap, strings.placeholderQuoteExport]);

  // A failed re-read replaces the form by the unreadable sentence: the focus must not be left on nothing.
  $effect(() => {
    if (level === 'sync-setup' && !ready) void tick().then(() => subBackButton?.focus());
  });

  /**
   * The one step Back or Escape takes (spec 4.4). Returns true when it closed or held something,
   * false when the step is leaving the page, which the caller does by closing the dialog.
   */
  export function back(): boolean {
    const step = settingsBack({ level, confirming, transition: transition || disconnecting, restoring: restoringId !== null });
    if (step === 'leave') return false;
    if (step === 'hold') return true;
    if (step === 'close-confirmation') {
      closeConfirmation();
      return true;
    }
    if (step === 'removed-books') {
      void toPage('removed');
      return true;
    }
    if (!setup?.escapeInner()) void toPage('provider');
    return true;
  }

  async function toSetup() {
    // A failure line belongs to the page it was drawn on; it must not wait under a later row.
    failure = '';
    level = 'sync-setup';
    await tick();
    subBackButton?.focus();
  }

  async function toRemoved() {
    restoreNotice = null;
    level = 'removed-books';
    await tick();
    removedLevel?.focusBack();
  }

  /**
   * Back to the page, with the focus on the Row that opened the level just left. The Row is named,
   * not passed as a reference: while a sub-level is open the page is unmounted and its bound
   * buttons are undefined, so they are read only after the page has been mounted again.
   */
  async function toPage(opener: 'provider' | 'removed') {
    restoreNotice = null;
    level = 'page';
    await tick();
    (opener === 'provider' ? providerButton : removedButton)?.focus();
  }

  async function closeConfirmation() {
    confirming = null;
    await tick();
    disconnectButton?.focus();
  }

  /**
   * Escape is this layer's: the window listeners behind must not act on it too (bible §9.3). It
   * listens on the document because a removed or disabled control drops the focus to the body.
   * Only the step that leaves the page is left to the native dialog.
   */
  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (confirming === null && back()) event.preventDefault();
  }

  /** A close request that did not come from a key (a system Back gesture) takes the same single step. */
  function oncancel(event: Event) {
    if (back()) event.preventDefault();
  }

  function onback() {
    if (!back()) dialog?.close();
  }

  /**
   * Disconnects after the Dialog's confirmation. The lifecycle stays here, at the call site: the
   * application settles the run, the native command revokes the setup, and the re-read runs on
   * every terminal. A second confirm while one is in flight sends nothing.
   */
  async function disconnect() {
    const kind = snapshot?.provider?.kind;
    confirming = null;
    if (disconnecting || kind === undefined) return;
    failure = '';
    disconnecting = true;
    let disconnected = false;
    try {
      await onbeforechange();
      const result = await syncSettings.disconnect(kind);
      if (result.status === 'error') {
        // Native revokes the setup before it deletes the stored credential, so a secure-storage
        // code means the provider is already disconnected and only the credential is left; any
        // other error comes before the revocation and nothing was changed.
        const credentialKept = result.error.code === 'secure-storage-error';
        failure = credentialKept ? strings.disconnectCredentialKept : strings.disconnectFailed;
        disconnected = credentialKept;
      } else {
        disconnected = result.status === 'ok';
      }
    } finally {
      await onchanged();
      disconnecting = false;
    }
    await tick();
    if (!disconnected) disconnectButton?.focus();
    else if (ready) providerButton?.focus();
    else backButton?.focus();
  }

  /**
   * Restores one removed book with no confirmation (bible §6.8: the action is undoable by removing
   * it again). The pending state holds Back and every other Restore. On success the row has left
   * the list, so the focus goes to the row that took its place, or to Back when none did; on a
   * failure the row stays and takes the focus back. A rejected callback is shown as the fixed failure.
   */
  async function restore(row: RemovedBookRow) {
    if (restoringId !== null) return;
    const index = removed.findIndex((candidate) => candidate.bookId === row.bookId);
    restoreNotice = null;
    restoringId = row.bookId;
    let result: { applied: boolean; message: string };
    try {
      result = await onrestore(row);
    } catch {
      result = { applied: false, message: strings.restoreFailed };
    } finally {
      restoringId = null;
    }
    restoreNotice = { kind: result.applied ? 'status' : 'alert', text: result.message };
    await tick();
    if (!result.applied) removedLevel?.focusRestoreOf(row.bookId);
    else if (!removedLevel?.focusRestoreAt(index)) removedLevel?.focusBack();
  }
</script>

<svelte:document {onkeydown} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="settings-page" bind:this={dialog} aria-labelledby={titleId} {onclose} {oncancel}>
  <div class="folder-page">
    {#if level === 'page'}
      <header class="settings-title">
        <button class="icon-button folder-back" bind:this={backButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
        <h2 id={titleId}>{strings.pageTitle}</h2>
      </header>
      <p class="folder-subtitle">{strings.deviceLocal}</p>
      <section class="settings-section" aria-labelledby="{titleId}-sync">
        <h3 class="settings-section-label" id="{titleId}-sync">{strings.syncSection}</h3>
        {#if preview}
          <p class="settings-note">{strings.previewUnavailable}</p>
        {:else if row}
          <button class="settings-row" bind:this={providerButton} data-provider-state={row.state} onclick={toSetup}>
            <span class="settings-row-text">
              <span>{row.title}</span>
              {#if row.detail}<span class="settings-detail">{row.detail}</span>{/if}
            </span>
            <Icon name="forward" />
          </button>
          <div class="settings-row" data-last-synchronized>
            <span class="settings-row-text">
              <span>{strings.lastSynchronizedTitle}</span>
              <span class="settings-detail">{lastSynchronized(lastSuccess, counts, now, strings, undefined)}</span>
            </span>
          </div>
        {:else if unreadable}
          <p class="settings-note">{strings.unreadable}</p>
        {/if}
        <!-- Removed books needs no provider and no snapshot: it is drawn in the preview, before the
             settings are read and after a failed read (bible §6.8). -->
        <button class="settings-row" bind:this={removedButton} onclick={toRemoved}>
          <span class="settings-row-text">
            <span>{strings.removedBooks}</span>
            {#if removedCount}<span class="settings-detail">{removedCount}</span>{/if}
          </span>
          <Icon name="forward" />
        </button>
        {#if row}
          {#if canDisconnect}
            <button class="settings-danger" bind:this={disconnectButton} disabled={disconnecting} onclick={() => { confirming = 'disconnect'; }}>{strings.disconnect}</button>
          {/if}
          <!-- The failure line sits under Disconnect (bible §6.8): muted-danger text, no box. -->
          {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
        {/if}
      </section>
      {@render obsidian()}
      {#each placeholders as name (name)}
        <section class="settings-section" aria-labelledby="{titleId}-{name}">
          <h3 class="settings-section-label" id="{titleId}-{name}">{name}</h3>
          <p class="settings-note">{strings.placeholderNote}</p>
        </section>
      {/each}
    {:else if level === 'sync-setup'}
      <header class="settings-title">
        <button class="icon-button folder-back" bind:this={subBackButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
        <h2 id={titleId}>{strings.syncTitle}</h2>
      </header>
      {#if ready}
        <SyncSettings bind:this={setup} {snapshot} {foregroundReason} {onbeforechange} {onchanged} />
      {:else if unreadable}
        <p class="settings-note">{strings.unreadable}</p>
      {/if}
    {:else if level === 'removed-books'}
      <RemovedBooks bind:this={removedLevel} {strings} {titleId} rows={removed} {restoringId} notice={restoreNotice}
        onrestore={restore} onback={onback} />
    {/if}
  </div>
  {@render notices()}
</dialog>

{#if confirming === 'disconnect'}
  <ConfirmDialog title={strings.disconnectTitle(providerName)} body={strings.disconnectBody}
    cancelLabel={strings.cancel} confirmLabel={strings.disconnect} oncancel={closeConfirmation} onconfirm={disconnect} />
{/if}
