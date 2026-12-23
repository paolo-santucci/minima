<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import SyncSettings from './SyncSettings.svelte';
  import { settingsBack } from './lib/back-stack';
  import { lastSynchronized, providerRow, type ShelfCounts } from './lib/sync/sync-section';
  import { strings as libraryStrings, type SettingsStrings } from './lib/strings';
  import { syncSettings, type SyncSettingsSnapshot } from './lib/sync/provider-session';
  import type { JournalSuccessView, StatusReason } from './lib/sync/foreground-status';

  /**
   * The Settings page (bible §6.8, slice 1): one full-screen modal in the Folder screen pattern
   * (§6.6) with two local levels, the page and the setup sub-page, never two nested dialogs. It
   * opens when mounted; its owner removes it in `onclose` and then restores the focus to the
   * gear. It owns Disconnect (behind a Dialog) and nothing else that touches the provider: the
   * snapshot, the lifecycle hooks and the transition flag belong to the application.
   */
  let {
    strings, preview, ready, unreadable = false, snapshot, lastSuccess, counts, now, transition,
    foregroundReason, onbeforechange, onchanged, onclose, notices,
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
  } = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let backButton = $state<HTMLButtonElement>();
  let subBackButton = $state<HTMLButtonElement>();
  let providerButton = $state<HTMLButtonElement>();
  let disconnectButton = $state<HTMLButtonElement>();
  let setup = $state<ReturnType<typeof SyncSettings>>();

  let level = $state<'page' | 'sync-setup'>('page');
  let confirming = $state(false);
  let disconnecting = $state(false);
  let failure = $state('');

  // Modal, so the library behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  const row = $derived(ready && snapshot !== null ? providerRow(snapshot, strings) : null);
  /** Only a provider that is set up can be disconnected; recovery of the others goes through the row. */
  const canDisconnect = $derived(
    row !== null && (row.state === 'connected' || row.state === 'needs-authorization' || row.state === 'needs-approval'),
  );
  const providerName = $derived(snapshot?.provider ? strings.providerName(snapshot.provider.kind) : '');

  // A failed re-read replaces the form by the unreadable sentence: the focus must not be left on nothing.
  $effect(() => {
    if (level === 'sync-setup' && !ready) void tick().then(() => subBackButton?.focus());
  });

  /**
   * The one step Back or Escape takes (spec 4.4). Returns true when it closed or held something,
   * false when the step is leaving the page, which the caller does by closing the dialog.
   */
  export function back(): boolean {
    const step = settingsBack({ level, confirming, transition: transition || disconnecting });
    if (step === 'leave') return false;
    if (step === 'hold') return true;
    if (step === 'close-confirmation') {
      closeConfirmation();
      return true;
    }
    if (!setup?.escapeInner()) void toPage();
    return true;
  }

  async function toSetup() {
    level = 'sync-setup';
    await tick();
    subBackButton?.focus();
  }

  async function toPage() {
    level = 'page';
    await tick();
    providerButton?.focus();
  }

  async function closeConfirmation() {
    confirming = false;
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
    if (!confirming && back()) event.preventDefault();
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
    confirming = false;
    if (disconnecting || kind === undefined) return;
    failure = '';
    disconnecting = true;
    let disconnected = false;
    try {
      await onbeforechange();
      const result = await syncSettings.disconnect(kind);
      if (result.status === 'error') failure = strings.disconnectFailed;
      disconnected = result.status === 'ok';
    } finally {
      await onchanged();
      disconnecting = false;
    }
    await tick();
    if (!disconnected) disconnectButton?.focus();
    else if (ready) providerButton?.focus();
    else backButton?.focus();
  }
</script>

<svelte:document {onkeydown} />

<!-- CANON GAP: bible §6.8 places the failure line under Disconnect but sets no alert anatomy; it is
     muted-danger text at the row's inline edge, with no box. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="settings-page" bind:this={dialog} aria-labelledby={titleId} {onclose} {oncancel}>
  <div class="folder-page">
    {#if level === 'page'}
      <button class="icon-button folder-back" bind:this={backButton} aria-label={libraryStrings.back} onclick={onback}><Icon name="back" /></button>
      <h2 id={titleId}>{strings.pageTitle}</h2>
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
          {#if canDisconnect}
            <button class="settings-danger" bind:this={disconnectButton} disabled={disconnecting} onclick={() => { confirming = true; }}>{strings.disconnect}</button>
          {/if}
          {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
        {:else if unreadable}
          <p class="settings-note">{strings.unreadable}</p>
        {/if}
      </section>
    {:else}
      <button class="icon-button folder-back" bind:this={subBackButton} aria-label={libraryStrings.back} onclick={onback}><Icon name="back" /></button>
      <h2 id={titleId}>{strings.syncTitle}</h2>
      {#if ready}
        <SyncSettings bind:this={setup} {snapshot} {foregroundReason} {onbeforechange} {onchanged} />
      {:else if unreadable}
        <p class="settings-note">{strings.unreadable}</p>
      {/if}
    {/if}
  </div>
  {@render notices()}
</dialog>

{#if confirming}
  <ConfirmDialog title={strings.disconnectTitle(providerName)} body={strings.disconnectBody}
    cancelLabel={strings.cancel} confirmLabel={strings.disconnect} oncancel={closeConfirmation} onconfirm={disconnect} />
{/if}
