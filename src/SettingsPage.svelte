<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import RemovedBooks from './RemovedBooks.svelte';
  import CloudContent from './CloudContent.svelte';
  import SyncSettings from './SyncSettings.svelte';
  import { settingsBack } from './lib/back-stack';
  import type { ExportKind } from './lib/export-setup';
  import { lastSynchronized, providerRow, type ShelfCounts } from './lib/sync/sync-section';
  import type { SettingsStrings } from './lib/strings';
  import type { CloudCleanup } from './lib/sync/cloud-cleanup';
  import type { CloudContents } from './lib/sync/cloud-contents';
  import type { RemovedBookRow } from './lib/sync/removed-books';
  import { syncSettings, type SyncSettingsSnapshot } from './lib/sync/provider-session';
  import type { JournalSuccessView, StatusReason } from './lib/sync/foreground-status';

  /**
   * The Settings page (bible §6.8): one full-screen modal in the Folder screen pattern (§6.6)
   * with five local levels, the page, the setup sub-page, Removed books, Cloud content and the menu of an export, never two nested
   * dialogs. It opens when mounted; its owner removes it in `onclose` and then restores the
   * focus to the gear. It owns Disconnect (behind a Dialog, §6.7) and the in-flight Restore of
   * a removed book or cleanup of the cloud (which hold Back); the snapshot, the lifecycle hooks, the transition flag
   * and the Restore and cleanups themselves belong to the application. The Export section and
   * the form of each export are the application's snippets, which own their settings.
   */
  let {
    strings, preview, ready, unreadable = false, snapshot, lastSuccess, counts, now, transition,
    foregroundReason, onbeforechange, onchanged, onclose, notices, exports, exportForm, exportTitles, removed, onrestore,
    cloud, cloudRestarted, oncloudopen, oncleanup, oncleanupcancel,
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
    /** The Export section, after Synchronization: it opens the menu of an export, and its Rows carry `data-opener`. */
    exports: Snippet<[(kind: ExportKind) => void]>;
    /** What the menu of an export holds under its title. */
    exportForm: Snippet<[ExportKind]>;
    exportTitles: Readonly<Record<ExportKind, string>>;
    /** The removed books, built by the application from the catalog and journal it already loaded. */
    removed: readonly RemovedBookRow[];
    /**
     * Restores one row. `applied` says whether the row left the list; `message` is the sentence to
     * announce, a status when applied and an alert when not. The list is already refreshed when it resolves.
     */
    onrestore: (row: RemovedBookRow) => Promise<{ applied: boolean; message: string }>;
    /** The books of the sync folder, from the journal the application loaded. */
    cloud: CloudContents;
    /** The last synchronization found a cloud with another history. */
    cloudRestarted: boolean;
    /** Rereads what `cloud` is built from; local. */
    oncloudopen: () => void;
    /** Runs one confirmed cleanup, with the answer of `onrestore`. */
    oncleanup: (cleanup: CloudCleanup) => Promise<{ applied: boolean; message: string }>;
    oncleanupcancel: () => void;
  } = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let backButton = $state<HTMLButtonElement>();
  let subBackButton = $state<HTMLButtonElement>();
  let providerButton = $state<HTMLButtonElement>();
  let disconnectButton = $state<HTMLButtonElement>();
  let removedButton = $state<HTMLButtonElement>();
  let setup = $state<ReturnType<typeof SyncSettings>>();
  let cloudButton = $state<HTMLButtonElement>();
  let cloudLevel = $state<ReturnType<typeof CloudContent>>();
  let removedLevel = $state<ReturnType<typeof RemovedBooks>>();

  let level = $state<'page' | 'sync-setup' | 'removed-books' | 'cloud-content' | 'export'>('page');
  /** The export whose menu is, or was last, open. */
  let exportKind = $state<ExportKind>('note');
  let confirming = $state<'disconnect' | 'cleanup' | null>(null);
  /** The cleanup being confirmed, and the control that asked for it. */
  let cleanup = $state.raw<{ action: CloudCleanup; trigger: EventTarget | null } | null>(null);
  let cleaning = $state(false);
  let cleanupNotice = $state<{ kind: 'status' | 'alert'; text: string } | null>(null);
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

  // A failed re-read replaces the form by the unreadable sentence: the focus must not be left on nothing.
  $effect(() => {
    if (level === 'sync-setup' && !ready) void tick().then(() => subBackButton?.focus());
  });

  /**
   * The one step Back or Escape takes (spec 4.4). Returns true when it closed or held something,
   * false when the step is leaving the page, which the caller does by closing the dialog.
   */
  export function back(): boolean {
    const step = settingsBack({ level, confirming, transition: transition || disconnecting, restoring: restoringId !== null || cleaning });
    if (step === 'leave') return false;
    if (step === 'hold') return true;
    if (step === 'close-confirmation') {
      closeConfirmation();
      return true;
    }
    if (step === 'removed-books' || step === 'cloud-content') {
      void toPage(step === 'removed-books' ? 'removed' : 'cloud');
      return true;
    }
    if (step === 'export') {
      void toPage(exportKind);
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

  async function toCloud() {
    cleanupNotice = null;
    level = 'cloud-content';
    oncloudopen();
    await tick();
    cloudLevel?.focusBack();
  }

  /** Opens the menu of an export, from its Row or straight from an export that is not set up. */
  export async function openExport(kind: ExportKind): Promise<void> {
    failure = '';
    exportKind = kind;
    level = 'export';
    await tick();
    if (dialog) dialog.scrollTop = 0; // the page may have been scrolled down to the Row
    subBackButton?.focus();
  }

  function askCleanup(action: CloudCleanup, trigger: EventTarget | null) {
    if (cleaning) return;
    cleanup = { action, trigger };
    confirming = 'cleanup';
  }

  /** What the Dialog says for the cleanup it confirms. */
  const question = $derived.by(() => {
    if (!cleanup) return null;
    const { action } = cleanup;
    switch (action.kind) {
      case 'purge': {
        const title = cloud.removed.find(({ row }) => row.bookId === action.bookIds[0])?.row.title ?? '';
        const count = action.bookIds.length;
        return { title: strings.cloudDeleteTitle(count, title), body: strings.cloudDeleteBody(count), confirm: strings.cloudDelete, tone: 'danger' as const };
      }
      case 'restart': {
        const body = strings.cloudRestartBody(cloud.books.filter(({ onDevice }) => !onDevice).length, cloud.removed.length);
        return { title: strings.cloudRestartTitle, body, confirm: strings.cloudRestartConfirm, tone: 'danger' as const };
      }
      case 'rejoin': return action.keep === 'cloud'
        ? { title: strings.cloudRejoinCloudTitle, body: strings.cloudRejoinCloudBody, confirm: strings.cloudRejoinCloudConfirm, tone: 'danger' as const }
        : { title: strings.cloudRejoinDeviceTitle, body: strings.cloudRejoinDeviceBody, confirm: strings.cloudRejoinDeviceConfirm, tone: 'primary' as const };
    }
  });

  /** Runs the confirmed cleanup. The controls may have gone with it, so the focus goes to Back. */
  async function runCleanup() {
    const action = cleanup?.action;
    confirming = null;
    cleanup = null;
    if (!action || cleaning) return;
    cleanupNotice = null;
    cleaning = true;
    let result: { applied: boolean; message: string };
    try {
      result = await oncleanup(action);
    } catch {
      result = { applied: false, message: strings.cloudFailed(null) };
    } finally {
      cleaning = false;
    }
    cleanupNotice = { kind: result.applied ? 'status' : 'alert', text: result.message };
    await tick();
    cloudLevel?.focusBack();
  }

  /**
   * Back to the page, with the focus on the Row that opened the level just left. The Row is named,
   * not passed as a reference: while a sub-level is open the page is unmounted and its bound
   * buttons are undefined, so they are read only after the page has been mounted again.
   */
  async function toPage(opener: 'provider' | 'removed' | 'cloud' | ExportKind) {
    restoreNotice = null;
    level = 'page';
    await tick();
    switch (opener) {
      case 'provider': providerButton?.focus(); break;
      case 'removed': removedButton?.focus(); break;
      case 'cloud': cloudButton?.focus(); break;
      default: dialog?.querySelector<HTMLElement>(`[data-opener="${opener}"]`)?.focus();
    }
  }

  async function closeConfirmation() {
    // The Dialog also closes when it is confirmed; the action has the focus then.
    if (confirming === null) return;
    const trigger = confirming === 'cleanup' ? cleanup?.trigger : disconnectButton;
    confirming = null;
    cleanup = null;
    await tick();
    if (trigger instanceof HTMLElement) trigger.focus();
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
        <!-- Only a connected provider has a cloud to look into. -->
        {#if row?.state === 'connected'}
          <button class="settings-row" bind:this={cloudButton} onclick={toCloud}>
            <span class="settings-row-text"><span>{strings.cloudContent}</span></span>
            <Icon name="forward" />
          </button>
        {/if}
        {#if row}
          {#if canDisconnect}
            <button class="settings-danger" bind:this={disconnectButton} disabled={disconnecting} onclick={() => { confirming = 'disconnect'; }}>{strings.disconnect}</button>
          {/if}
          <!-- The failure line sits under Disconnect (bible §6.8): muted-danger text, no box. -->
          {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
        {/if}
      </section>
      {@render exports(openExport)}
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
    {:else if level === 'cloud-content'}
      <CloudContent bind:this={cloudLevel} {strings} {titleId} contents={cloud} restarted={cloudRestarted} running={cleaning}
        notice={cleanupNotice} onask={askCleanup} oncancel={oncleanupcancel} onback={onback} />
    {:else if level === 'export'}
      <header class="settings-title">
        <button class="icon-button folder-back" bind:this={subBackButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
        <h2 id={titleId}>{exportTitles[exportKind]}</h2>
      </header>
      <div class="settings-section settings-form">{@render exportForm(exportKind)}</div>
    {/if}
  </div>
  {@render notices()}
</dialog>

{#if confirming === 'disconnect'}
  <ConfirmDialog title={strings.disconnectTitle(providerName)} body={strings.disconnectBody}
    cancelLabel={strings.cancel} confirmLabel={strings.disconnect} oncancel={closeConfirmation} onconfirm={disconnect} />
{:else if confirming === 'cleanup' && question}
  <ConfirmDialog title={question.title} body={question.body} tone={question.tone}
    cancelLabel={strings.cancel} confirmLabel={question.confirm} oncancel={closeConfirmation} onconfirm={runCleanup} />
{/if}
