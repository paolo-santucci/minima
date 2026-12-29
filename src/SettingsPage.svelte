<!-- SPDX-License-Identifier: MPL-2.0 -->
<script module lang="ts">
  import type { ExportKind } from './lib/export-setup';
  import type { OverviewAction } from './lib/sync/sync-overview';

  /** Where Settings opens: its first page, the menu of an export, the Synchronization page, or the step that answers its state. */
  export type SettingsEntry = 'page' | ExportKind | 'sync' | OverviewAction;
</script>

<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import CloudContent from './CloudContent.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import FeedbackRow from './FeedbackRow.svelte';
  import Icon from './Icon.svelte';
  import SupportRow from './SupportRow.svelte';
  import SyncConnect from './SyncConnect.svelte';
  import SyncMenu from './SyncMenu.svelte';
  import SyncService from './SyncService.svelte';
  import { settingsBack } from './lib/back-stack';
  import { EXPORT_KINDS } from './lib/export-setup';
  import type { SettingsStrings } from './lib/strings';
  import type { CloudCleanup } from './lib/sync/cloud-cleanup';
  import type { CloudContents } from './lib/sync/cloud-contents';
  import type { JournalSuccessView, SyncDisplayState } from './lib/sync/foreground-status';
  import { syncSettings, type ProviderKind, type SyncSettingsSnapshot } from './lib/sync/provider-session';
  import type { RemovedBookRow } from './lib/sync/removed-books';
  import type { SyncMark } from './lib/sync/sync-line';
  import { lastTime, type SyncOverview } from './lib/sync/sync-overview';
  import { setupState } from './lib/sync/sync-section';
  import { serviceInUse, servicePlace, serviceRows, type ServiceRow } from './lib/sync/sync-services';
  import { syncStrings } from './lib/sync/sync-strings';

  /**
   * The Settings page (bible §6.8): one full-screen modal in the Folder screen pattern (§6.6) with
   * local levels, never two nested dialogs. The first page has one row for synchronization, which
   * opens the Synchronization page; the books in the cloud and the page of each service open from there. Each export has one too.
   * It opens when mounted; its owner removes it in `onclose` and then restores the
   * focus to what opened it. It owns Disconnect (behind a Dialog, §6.7) and the in-flight Restore of
   * a removed book or cleanup of the cloud (which hold Back); the snapshot, the lifecycle hooks, the transition flag
   * and the Restore and cleanups themselves belong to the application. The Export section and
   * the form of each export are the application's snippets, which own their settings.
   */
  let {
    strings, entry = 'page', eink, oneink, preview, ready, unreadable = false, snapshot, state: syncState, mark, overview, lastSuccess, now, transition,
    onbeforechange, onchanged, onclose, notices, exports, exportForm, exportTitles, technical, onrestore,
    cloud, cloudUnread, covers, cloudRestarted, onsyncopen, oncleanup, oncleanupcancel,
  }: {
    strings: SettingsStrings;
    entry?: SettingsEntry;
    /** Whether minima draws for an e-ink screen, and the reader's change of it (bible §8.1). */
    eink: boolean;
    oneink: (on: boolean) => void;
    /** Browser preview: the row says so and opens nothing; no setup, no call. */
    preview: boolean;
    /** The application's snapshot has been read. False: no service is drawn, so `Not connected` never flashes first. */
    ready: boolean;
    /** The last read failed: the Synchronization page says so. Only meaningful while not ready. */
    unreadable?: boolean;
    snapshot: SyncSettingsSnapshot | null;
    /** The state of synchronization, its mark and its words, as the library shows them. */
    state: SyncDisplayState;
    mark: SyncMark;
    overview: SyncOverview;
    /** The last success, already scoped to the current configuration. */
    lastSuccess: JournalSuccessView | null;
    now: Date;
    /** A connect, switch or disconnect is in flight: Back and Escape hold. */
    transition: boolean;
    onbeforechange: () => void | Promise<void>;
    onchanged: () => void | Promise<void>;
    /** The native dialog closed (Back at the first level, Escape, or the owner closing it). */
    onclose: () => void;
    /** The application's notices, which the modal would otherwise make inert. */
    notices: Snippet;
    /** The Export section, after the Synchronization row: it opens the menu of an export, and its Rows carry the export as `data-opener`. */
    exports: Snippet<[(kind: ExportKind) => void]>;
    /** What the menu of an export holds under its title. */
    exportForm: Snippet<[ExportKind]>;
    exportTitles: Readonly<Record<ExportKind, string>>;
    /** The technical details, at the foot of the Synchronization page. */
    technical: Snippet;
    /**
     * Restores one row. `applied` says whether the row left the list; `message` is the sentence to
     * announce, a status when applied and an alert when not. The list is already refreshed when it resolves.
     */
    onrestore: (row: RemovedBookRow) => Promise<{ applied: boolean; message: string }>;
    /** The books of the sync folder and the removed ones, from the journal the application loaded. */
    cloud: CloudContents;
    /** The last local read of those lists failed. */
    cloudUnread: boolean;
    /** Cover images by book, where the shelf has one. */
    covers: Readonly<Record<string, string | null>>;
    /** The last synchronization found a cloud with another history. */
    cloudRestarted: boolean;
    /** The Synchronization page or the books in the cloud open: rereads what they show; local. */
    onsyncopen: () => void;
    /** Runs one confirmed cleanup, with the answer of `onrestore`. */
    oncleanup: (cleanup: CloudCleanup) => Promise<{ applied: boolean; message: string }>;
    oncleanupcancel: () => void;
  } = $props();

  /** One level, and the control that opened it: `data-opener` finds it again once its page is drawn. */
  type Level =
    | { id: 'page' | 'sync' | 'service' | 'cloud'; opener: string }
    | { id: 'export'; opener: string; kind: ExportKind }
    | { id: 'connect'; opener: string; kind: ProviderKind; mode: 'connect' | 'sign-in' };

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let backButton = $state<HTMLButtonElement>();
  let cloudLevel = $state<ReturnType<typeof CloudContent>>();

  /** The levels from the one Settings was opened at; the last one is on screen. */
  let trail = $state.raw<readonly Level[]>(openedAt());
  const level = $derived(trail[trail.length - 1]);
  let confirming = $state<'disconnect' | 'cleanup' | null>(null);
  /** The cleanup being confirmed, and the control that asked for it. */
  let cleanup = $state.raw<{ action: CloudCleanup; trigger: EventTarget | null } | null>(null);
  let cleaning = $state(false);
  let disconnecting = $state(false);
  let failure = $state('');
  /** The book whose Restore is in flight; any value holds Back and Escape. */
  let restoringId = $state<string | null>(null);
  /** How the last Restore or cleanup ended. */
  let cloudNotice = $state<{ kind: 'status' | 'alert'; text: string } | null>(null);

  // Modal, so the library behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  const setup = $derived(ready && snapshot !== null ? setupState(snapshot) : null);
  const inUse = $derived(setup !== null && snapshot?.provider && serviceInUse(setup, snapshot.provider) ? snapshot.provider : null);
  const providerName = $derived(snapshot?.provider ? strings.providerName(snapshot.provider.kind) : '');
  const when = $derived(lastTime(lastSuccess, now, undefined));
  /** The state says no more than when the last run was, so the lines may name it. */
  const settled = $derived(overview.action === null && (syncState === 'idle' || syncState === 'pending'));
  const rowDetail = $derived(preview ? strings.previewUnavailable
    : setup === null ? (unreadable ? strings.unreadable : '')
    : setup === 'none' || setup === 'inactive' ? strings.notConnected
    : settled ? strings.syncRow(providerName, when) : overview.title);
  const menuOverview = $derived(settled && overview.text === null && when !== null
    ? { ...overview, text: strings.syncedWith(when[0].toLocaleUpperCase() + when.slice(1), providerName) } : overview);
  const services = $derived(setup === null ? null
    : serviceRows(inUse, overview.action ? overview.title[0].toLocaleLowerCase() + overview.title.slice(1) : null, strings));
  const cloudCounts = $derived(cloudUnread ? strings.unreadable : strings.shelfCounts(cloud.books.length, cloud.books.filter(({ onDevice }) => !onDevice).length));
  const heading = $derived(level.id === 'page' ? strings.pageTitle : level.id === 'export' ? exportTitles[level.kind] : level.id === 'sync' ? strings.syncSection
    : level.id === 'connect' ? (level.mode === 'connect' ? strings.connectTitle : strings.signInTitle)(strings.providerName(level.kind))
    : providerName);

  function openedAt(): readonly Level[] {
    const page: Level = { id: 'page', opener: '' };
    if (entry === 'page') return [page];
    const kind = EXPORT_KINDS.find(kind => kind === entry);
    if (kind) return [page, exportLevel(kind)];
    const menu: Level = { id: 'sync', opener: '' };
    const step = levelOf(entry);
    return step ? [menu, step] : [menu];
  }

  function exportLevel(kind: ExportKind): Level {
    return { id: 'export', opener: kind, kind };
  }

  /** The level that answers a state; null when the Synchronization page itself does. */
  function levelOf(action: SettingsEntry): Level | null {
    const kind = snapshot?.provider?.kind;
    if (action === 'rejoin') return { id: 'cloud', opener: 'action' };
    if (kind && (action === 'sign-in' || action === 'approve')) {
      return { id: 'connect', opener: 'action', kind, mode: action === 'approve' ? 'connect' : 'sign-in' };
    }
    return null;
  }

  // A failed re-read replaces the page of a service by the unreadable sentence: the focus must not be left on nothing.
  $effect(() => {
    if ((level.id === 'service' || level.id === 'connect') && !ready) void tick().then(() => backButton?.focus());
  });

  /**
   * The one step Back or Escape takes (spec 4.4). Returns true when it closed or held something,
   * false when the step is leaving Settings, which the caller does by closing the dialog.
   */
  export function back(): boolean {
    const step = settingsBack({ nested: trail.length > 1, confirming, transition: transition || disconnecting, restoring: restoringId !== null || cleaning });
    switch (step) {
      case 'leave': return false;
      case 'hold': return true;
      case 'close-confirmation': void closeConfirmation(); return true;
      case 'up': void up(); return true;
    }
  }

  async function open(next: Level) {
    // A line about the last action belongs to the page it was drawn on; it must not wait under a later one.
    failure = '';
    cloudNotice = null;
    trail = [...trail, next];
    if (next.id === 'sync' || next.id === 'cloud') onsyncopen();
    dialog?.scrollTo(0, 0);
    await tick();
    focusBack();
  }

  function focusBack() {
    if (level.id === 'cloud') cloudLevel?.focusBack();
    else backButton?.focus();
  }

  /** Closes the level on screen, with the focus on the control that had opened it. */
  async function up() {
    const { opener } = level;
    failure = '';
    trail = trail.slice(0, -1);
    await focusOpener(opener);
  }

  /** Back to the Synchronization page after a service was connected or disconnected, on its row. */
  async function toService(kind: ProviderKind) {
    trail = trail.slice(0, trail.findIndex(({ id }) => id === 'sync') + 1);
    await focusOpener('service-' + kind);
  }

  async function focusOpener(opener: string) {
    await tick();
    const control = dialog?.querySelector<HTMLElement>(`[data-opener="${opener}"]`);
    if (control) control.focus();
    else focusBack();
  }

  function answer(action: OverviewAction) {
    const step = levelOf(action);
    if (step) void open(step);
  }

  function chooseService(row: ServiceRow) {
    const opener = 'service-' + row.kind;
    void open(row.inUse ? { id: 'service', opener } : { id: 'connect', opener, kind: row.kind, mode: 'connect' });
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
    cloudNotice = null;
    cleaning = true;
    let result: { applied: boolean; message: string };
    try {
      result = await oncleanup(action);
    } catch {
      result = { applied: false, message: strings.cloudFailed(null) };
    } finally {
      cleaning = false;
    }
    cloudNotice = { kind: result.applied ? 'status' : 'alert', text: result.message };
    await tick();
    cloudLevel?.focusBack();
  }

  async function closeConfirmation() {
    // The Dialog also closes when it is confirmed; the action has the focus then.
    if (confirming === null) return;
    const trigger = confirming === 'cleanup' ? cleanup?.trigger : null;
    confirming = null;
    cleanup = null;
    if (!trigger) { await focusOpener('disconnect'); return; }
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
    if (disconnected) await toService(kind);
    else await focusOpener('disconnect');
  }

  /**
   * Restores one removed book with no confirmation (bible §6.8: the action is undoable by removing
   * it again). The pending state holds Back and every other Restore. On success the row has left
   * the list, so the focus goes to the row that took its place, or to Back when none did; on a
   * failure the row stays and takes the focus back. A rejected callback is shown as the fixed failure.
   */
  async function restore(row: RemovedBookRow) {
    if (restoringId !== null) return;
    const index = cloud.removed.findIndex((candidate) => candidate.row.bookId === row.bookId);
    cloudNotice = null;
    restoringId = row.bookId;
    let result: { applied: boolean; message: string };
    try {
      result = await onrestore(row);
    } catch {
      result = { applied: false, message: strings.restoreFailed };
    } finally {
      restoringId = null;
    }
    cloudNotice = { kind: result.applied ? 'status' : 'alert', text: result.message };
    await tick();
    // A row that stayed keeps its place, so one index finds it or the row after it.
    if (!cloudLevel?.focusRestoreAt(index)) cloudLevel?.focusBack();
  }
</script>

<svelte:document {onkeydown} />

{#snippet syncRow()}
  <Icon name="sync" mark={preview ? 'none' : mark} />
  <span class="settings-row-text"><span>{strings.syncSection}</span>{#if rowDetail}<span class="settings-detail">{rowDetail}</span>{/if}</span>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="settings-page" bind:this={dialog} aria-labelledby={titleId} {onclose} {oncancel}>
  <div class="folder-page">
    {#if level.id === 'cloud'}
      <CloudContent bind:this={cloudLevel} {strings} {titleId} contents={cloud} unread={cloudUnread} {covers} connected={inUse !== null} cleanable={setup === 'connected'} {when}
        restarted={cloudRestarted} running={cleaning} {restoringId} notice={cloudNotice}
        onask={askCleanup} onrestore={restore} oncancel={oncleanupcancel} {onback} />
    {:else}
      <header class="settings-title">
        <button class="icon-button folder-back" bind:this={backButton} aria-label={strings.back} onclick={onback}><Icon name="back" /></button>
        <h2 id={titleId}>{heading}</h2>
      </header>
      {#if level.id === 'page'}
        <p class="folder-subtitle">{strings.deviceLocal}</p>
        <section class="settings-section settings-entry">
          {#if preview}
            <div class="settings-row">{@render syncRow()}</div>
          {:else}
            <button class="settings-row" data-opener="sync" data-provider-state={setup} onclick={() => open({ id: 'sync', opener: 'sync' })}>
              {@render syncRow()}
              <Icon name="forward" />
            </button>
          {/if}
        </section>
        {@render exports(kind => open(exportLevel(kind)))}
        <section class="settings-section" aria-labelledby="{titleId}-display">
          <h3 class="settings-label" id="{titleId}-display">{strings.displaySection}</h3>
          <label class="settings-row">
            <span class="settings-row-text"><span id="{titleId}-eink">{strings.einkMode}</span><span class="settings-detail" id="{titleId}-eink-detail">{strings.einkModeDetail}</span></span>
            <input type="checkbox" checked={eink} aria-labelledby="{titleId}-eink" aria-describedby="{titleId}-eink-detail" onchange={e => oneink(e.currentTarget.checked)} />
          </label>
        </section>
        <!-- The preview has no native side to open an email or a page with. -->
        {#if !preview}<section class="settings-section settings-entry"><FeedbackRow {strings} /><SupportRow {strings} /></section>{/if}
      {:else if level.id === 'export'}
        <div class="settings-section settings-form">{@render exportForm(level.kind)}</div>
      {:else if level.id === 'sync'}
        <SyncMenu {strings} {titleId} state={syncState} {mark} overview={setup !== null || unreadable ? menuOverview : null}
          invite={setup === 'none' || setup === 'inactive'} {services} {failure} {technical}
          books={inUse ? cloudCounts : null} removed={strings.removedBookCount(cloud.removed.length) || null}
          onaction={answer} onservice={chooseService} oncloud={() => open({ id: 'cloud', opener: 'cloud' })} />
      {:else if !ready}
        {#if unreadable}<p class="settings-note">{strings.unreadable}</p>{/if}
      {:else if level.id === 'connect'}
        {@const { kind, mode } = level}
        <SyncConnect {strings} {kind} {mode} provider={snapshot?.provider ?? null} {onbeforechange} {onchanged} ondone={() => toService(kind)} />
      {:else if inUse}
        {@const { kind } = inUse}
        <SyncService {strings} {titleId} {kind} place={kind === 'dropbox' ? strings.dropboxFolderFact : servicePlace(inUse, strings)}
          when={when ?? syncStrings.facts.never} {disconnecting} {failure}
          onsignin={() => open({ id: 'connect', opener: 'sign-in', kind, mode: 'sign-in' })}
          onfolder={() => open({ id: 'connect', opener: 'folder', kind, mode: 'connect' })}
          ondisconnect={() => { confirming = 'disconnect'; }} />
      {/if}
    {/if}
  </div>
  {@render notices()}
</dialog>

{#if confirming === 'disconnect'}
  <ConfirmDialog title={strings.disconnectTitle(providerName)} body={strings.disconnectBody}
    cancelLabel={strings.cancel} confirmLabel={strings.disconnectConfirm} oncancel={closeConfirmation} onconfirm={disconnect} />
{:else if confirming === 'cleanup' && question}
  <ConfirmDialog title={question.title} body={question.body} tone={question.tone}
    cancelLabel={strings.cancel} confirmLabel={question.confirm} oncancel={closeConfirmation} onconfirm={runCleanup} />
{/if}
