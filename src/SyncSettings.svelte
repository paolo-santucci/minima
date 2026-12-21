<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- CANON GAP: the canonical UI bible is absent, so this panel traces to the existing
     RemoteCatalog.svelte shape (transient section, own open/busy/message state) and to the
     shared input/select base rule in src/style.css. No traced baseline covers the preview
     disclosure, the panel-scoped alert region, the labelled credential fields, the focus
     move and return, the destination disclosure or the switch confirmation: those follow the
     plan and the accessibility contract, not a token. -->
<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import {
    DISCLOSURE_CATEGORIES,
    DISCLOSURE_VERSION,
    status,
    syncSettings,
    type ConnectInput,
    type DisclosureCategories,
    type DisclosureConsent,
    type ProviderKind,
    type ReauthorizeInput,
    type SyncError,
    type SyncSettingsSnapshot,
    type WebdavCredential,
  } from './lib/sync/provider-session';
  import { foregroundReasonMessage, type StatusReason } from './lib/sync/foreground-status';
  import { messageFor, validateWebdavCredential, validateWebdavDestination } from './lib/sync/settings';
  import { strings } from './lib/strings';

  interface Props {
    /**
     * Why the explicit foreground action is unavailable, or null when every
     * prerequisite holds. The reason belongs to the application state, so the
     * panel never derives a second one.
     */
    foregroundReason: StatusReason | null;
    /**
     * Begins a settings lifecycle change. The application gates the foreground
     * action, detaches the status and cancels and settles the admitted run
     * before the native operation revokes or replaces the configuration.
     */
    onbeforechange: () => void | Promise<void>;
    /**
     * Ends a settings lifecycle change. The application re-reads the native
     * settings and clears its transition on every terminal, including a native
     * error, so a revoked setup is never left on the surface.
     */
    onchanged: () => void | Promise<void>;
    /** The control that opens and closes this panel: the library header's sync icon (bible §6.6). Focus returns to it on close. */
    trigger?: HTMLElement;
    /** Reports the panel opening or closing, so the trigger can show its expanded state. */
    onopenchange?: (open: boolean) => void;
  }

  let { foregroundReason, onbeforechange, onchanged, trigger, onopenchange }: Props = $props();

  /**
   * The Dropbox account root is the only destination this panel offers: the app
   * key is the field the provider needs and the synced folder stays a native
   * policy decision.
   */
  const DROPBOX_ROOT = '/';

  /** The category that is read and kept on this device, never sent: disclosed in its own sentence. */
  const DISCOVERY_CATEGORY = 'remote-library-discovery';
  const DISCOVERY_SENTENCE =
    'It also looks through your sync folder to find EPUB files and keeps their titles and covers on this device.';

  /** Human label of every category that may be sent; the identifier stays the contract. */
  const SENT_CATEGORIES = DISCLOSURE_CATEGORIES.filter(
    (category): category is Exclude<DisclosureCategories[number], typeof DISCOVERY_CATEGORY> =>
      category !== DISCOVERY_CATEGORY,
  );
  const CATEGORY_LABELS: Record<(typeof SENT_CATEGORIES)[number], string> = {
    'library-metadata': 'Library metadata',
    'highlights-and-notes': 'Highlights and notes',
    'per-device-progress': 'Per-device reading progress',
    'referenced-epub-files': 'Referenced EPUB files',
  };

  /** One setup input or the sanitized reason why it cannot be built. */
  type Setup = { ok: true; value: ConnectInput } | { ok: false; error: SyncError };

  let open = $state(false);
  let busy = $state(false);
  let loading = $state(false);
  let preview = $state(status().status === 'unavailable');
  let snapshot = $state<SyncSettingsSnapshot | null>(null);
  let progress = $state('');
  let failure = $state('');
  /** The canonical destination of a pending switch; no credential is kept here. */
  let pendingDestination = $state<string | null>(null);
  let switching = $state(false);

  let provider = $state<ProviderKind>('dropbox');
  let appKey = $state('');
  let folder = $state('');
  let authMode = $state<'basic' | 'bearer'>('basic');
  let username = $state('');
  let password = $state('');
  let token = $state('');

  let panel = $state<HTMLElement>();

  /** The stored provider row, or null when no setup exists. */
  const providerRecord = $derived(snapshot?.provider ?? null);
  /** Only an active row can be reauthorized or disconnected. */
  const providerActive = $derived(providerRecord?.active === true);
  /** The canonical destination the current form targets, or null when unusable. */
  const formDestination = $derived.by<string | null>(() => {
    if (provider === 'dropbox') return DROPBOX_ROOT;
    const destination = validateWebdavDestination(folder);
    return destination.ok ? destination.value : null;
  });
  /** Why the foreground action is unavailable, as one fixed sentence. */
  const foregroundMessage = $derived(foregroundReasonMessage(foregroundReason));

  /**
   * The one sentence the scoped status region announces. A pending switch
   * announces itself here, so every state change reaches the same region.
   */
  function statusSentence(): string {
    if (busy) return progress;
    if (loading) return 'Loading synchronization settings…';
    if (switching) return 'The new destination needs your approval before the switch continues.';
    return describeSnapshot(snapshot);
  }

  const statusText = $derived(statusSentence());

  /**
   * One sanitized sentence for the current provider state. The destination is
   * an approved, non-secret folder; no credential ever reaches this text. A
   * retained inactive row, an unverified setup and a failed verification are
   * distinct states and none of them is described as connected.
   */
  function describeSnapshot(state: SyncSettingsSnapshot | null): string {
    if (!state) return '';
    if (state.secureStorage === 'unavailable') return messageFor('secure-storage-unavailable');
    const record = state.provider;
    if (!record) return 'No provider is connected.';
    const kind = providerLabel(record.kind);
    if (record.verification === 'failed') {
      return `${kind} setup for ${record.destination} failed verification; reconnect the provider.`;
    }
    if (record.verification === 'unverified') {
      return `${kind} is set up for ${record.destination} but not verified yet; finish the setup.`;
    }
    if (!record.active) {
      return `${kind} is inactive for ${record.destination}; reconnect it to synchronize.`;
    }
    return `${kind} is connected to ${record.destination} (active).`;
  }

  function providerLabel(kind: ProviderKind): string {
    return kind === 'dropbox' ? 'Dropbox' : 'WebDAV';
  }

  // Leaving the library (opening a book) unmounts the panel: report it closed so the
  // header icon's expanded state never outlives it.
  onDestroy(() => { if (open) onopenchange?.(false); });

  /** Opens or closes the panel; the header's sync icon calls this. */
  export function toggle(): Promise<void> {
    return open ? closePanel() : openPanel();
  }

  async function openPanel() {
    if (open) return;
    open = true;
    onopenchange?.(true);
    failure = '';
    progress = '';
    await tick();
    panel?.focus();
    // The browser preview never reaches a native command.
    if (preview) return;
    loading = true;
    try { await refresh(); }
    finally { loading = false; }
  }

  async function closePanel() {
    if (!open) return;
    open = false;
    onopenchange?.(false);
    failure = '';
    progress = '';
    // A pending switch was never confirmed: closing discards it and writes nothing.
    switching = false;
    pendingDestination = null;
    await tick();
    trigger?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    void closePanel();
  }

  /**
   * Re-reads the credential-free snapshot.
   *
   * `reportFailure` is false for the lifecycle handoff: a read must never
   * replace the displayed lifecycle failure with a read result.
   */
  async function refresh(reportFailure = true): Promise<void> {
    const result = await syncSettings.read();
    if (result.status === 'error') {
      if (reportFailure) failure = messageFor(result.error.code);
      return;
    }
    if (result.status === 'unavailable') { preview = true; return; }
    // The form opens on the provider that is set up, so the fields shown are the ones in use and not
    // the first choice of an empty form. A later choice in the selector stays until the setup changes kind.
    const configured = result.value.provider?.kind;
    if (configured && configured !== snapshot?.provider?.kind) provider = configured;
    snapshot = result.value;
  }

  /**
   * Ends one lifecycle operation.
   *
   * The native settings are re-read on every terminal, so a failed operation
   * cannot leave a revoked setup displayed as an active one, and a read never
   * replaces the displayed lifecycle failure.
   */
  async function endLifecycle(): Promise<void> {
    await refresh(failure === '');
    await onchanged();
  }

  async function connect() {
    if (busy) return;
    failure = '';
    const setup = buildSetup();
    if (!setup.ok) { failure = messageFor(setup.error.code); return; }
    // The credential lives in this frame only: the fields are cleared before the
    // request is sent and the frame ends with the response, so no credential
    // state survives the submit.
    clearCredential();
    busy = true;
    progress = 'Connecting to the provider…';
    try {
      // The application gates the foreground action and settles the admitted
      // run before the native operation changes the configuration.
      await onbeforechange();
      // The approval travels with the setup: the disclosure is on screen before
      // the user asks for the connection.
      const result = await syncSettings.connect(consented(setup.value));
      if (result.status === 'error') { failure = messageFor(result.error.code); return; }
      if (result.status === 'unavailable') { preview = true; return; }
    } finally {
      await endLifecycle();
      busy = false;
      progress = '';
    }
  }

  async function reauthorize() {
    const record = snapshot?.provider;
    if (busy || !record) return;
    failure = '';
    let request: ReauthorizeInput;
    if (record.kind === 'dropbox') {
      request = { kind: 'dropbox' };
    } else {
      const credential = validateWebdavCredential(credentialFromFields());
      if (!credential.ok) { failure = messageFor(credential.error.code); return; }
      request = { kind: 'webdav', credential: credential.value };
    }
    clearCredential();
    busy = true;
    progress = 'Reauthorizing the provider…';
    try {
      // The application gates the foreground action and settles the admitted
      // run before the credential of the configuration is replaced.
      await onbeforechange();
      // A reauthorization replaces a credential: it never carries and never
      // infers a destination approval.
      const result = await syncSettings.reauthorize(request);
      if (result.status === 'error') { failure = messageFor(result.error.code); return; }
      if (result.status === 'unavailable') { preview = true; return; }
    } finally {
      await endLifecycle();
      busy = false;
      progress = '';
    }
  }

  async function disconnect() {
    const record = snapshot?.provider;
    if (busy || !record) return;
    failure = '';
    busy = true;
    progress = 'Disconnecting the provider…';
    try {
      // The application gates the foreground action and settles the admitted
      // run before the native operation revokes the configuration.
      await onbeforechange();
      const result = await syncSettings.disconnect(record.kind);
      if (result.status === 'error') { failure = messageFor(result.error.code); return; }
      if (result.status === 'unavailable') { preview = true; return; }
      snapshot = result.value;
      clearCredential();
      appKey = '';
      folder = '';
    } finally {
      await endLifecycle();
      busy = false;
      progress = '';
    }
  }

  /**
   * Opens the switch confirmation. Nothing is written and no command is sent
   * before the user confirms: the former setup stays in place while the new
   * destination and the disclosed categories are shown.
   */
  function requestSwitch() {
    if (busy) return;
    failure = '';
    const setup = buildSetup();
    if (!setup.ok) { failure = messageFor(setup.error.code); return; }
    // Only the destination is picked: the credential stays in the fields and
    // never enters the panel state.
    pendingDestination = setup.value.destination;
    switching = true;
  }

  /** Declines the switch: the former setup is preserved and nothing is written. */
  function declineSwitch() {
    switching = false;
    pendingDestination = null;
  }

  /**
   * Confirms the switch: the former provider is disconnected and a fresh
   * consented setup replaces it. It is never an in-place mutation of the
   * destination, and the former grant is never restored on a failure.
   */
  async function confirmSwitch() {
    if (busy || pendingDestination === null) return;
    failure = '';
    // The picked destination leaves the panel state with the submission, and
    // the setup is rebuilt from the fields, so no credential is kept in the
    // state and the next attempt is an explicit new one.
    pendingDestination = null;
    const setup = buildSetup();
    if (!setup.ok) {
      failure = messageFor(setup.error.code);
      switching = false;
      return;
    }
    clearCredential();
    busy = true;
    progress = 'Switching the provider…';
    try {
      // The application gates the foreground action and settles the admitted
      // run before the former provider is revoked.
      await onbeforechange();
      const current = snapshot?.provider;
      if (current) {
        const result = await syncSettings.disconnect(current.kind);
        if (result.status === 'error') { failure = messageFor(result.error.code); return; }
        if (result.status === 'unavailable') { preview = true; return; }
        snapshot = result.value;
      }
      const connected = await syncSettings.connect(consented(setup.value));
      if (connected.status === 'error') { failure = messageFor(connected.error.code); return; }
      if (connected.status === 'unavailable') { preview = true; return; }
    } finally {
      // The pending switch is cleared on every terminal: a failed attempt keeps
      // its failure visible over the retained setup.
      switching = false;
      await endLifecycle();
      busy = false;
      progress = '';
    }
  }

  async function cancel() {
    const result = await syncSettings.cancel();
    if (result.status === 'error') { failure = messageFor(result.error.code); return; }
    if (result.status === 'unavailable') preview = true;
  }

  /**
   * Adds the exact disclosure to one setup. The approval is recorded only by a
   * connect: a reauthorization never carries or infers one, and a destination
   * change is a fresh consented connect rather than a mutation.
   */
  function consented(setup: ConnectInput): ConnectInput {
    const consent: DisclosureConsent = {
      destination: setup.destination,
      disclosureVersion: DISCLOSURE_VERSION,
      categories: DISCLOSURE_CATEGORIES,
    };
    if (setup.kind === 'dropbox') {
      return { kind: 'dropbox', destination: setup.destination, appKey: setup.appKey, consent };
    }
    return { kind: 'webdav', destination: setup.destination, credential: setup.credential, consent };
  }

  function buildSetup(): Setup {
    if (provider === 'dropbox') {
      const key = appKey.trim();
      if (key === '') {
        return { ok: false, error: { code: 'invalid-app-key', message: messageFor('invalid-app-key') } };
      }
      return { ok: true, value: { kind: 'dropbox', destination: DROPBOX_ROOT, appKey: key } };
    }
    const destination = validateWebdavDestination(folder);
    if (!destination.ok) return { ok: false, error: destination.error };
    const credential = validateWebdavCredential(credentialFromFields());
    if (!credential.ok) return { ok: false, error: credential.error };
    return { ok: true, value: { kind: 'webdav', destination: destination.value, credential: credential.value } };
  }

  function credentialFromFields(): WebdavCredential {
    return authMode === 'basic' ? { mode: 'basic', username, password } : { mode: 'bearer', token };
  }

  function clearCredential() {
    username = '';
    password = '';
    token = '';
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
<section id="sync-settings" class="sync-settings" aria-label="Synchronization settings" tabindex="-1" bind:this={panel}>
    <h2>Synchronization</h2>
    {#if preview}
      <p>Synchronization requires the native application.</p>
      <p>Open the native minima application to connect a provider; this preview cannot store or send a credential.</p>
    {:else}
      <p>Approve one provider for this device. The native application keeps the credential; this page never stores it.</p>
      {#if statusText}<p role="status">{statusText}</p>{/if}
      {#if foregroundMessage}<p class="sync-foreground-reason" data-sync-foreground-reason>{foregroundMessage}</p>{/if}
      {#if failure}<p role="alert">{failure}</p>{/if}
      <div class="fields">
        <label for="sync-provider">Provider</label>
        <select id="sync-provider" bind:value={provider} disabled={busy || switching}>
          <option value="dropbox">Dropbox</option>
          <option value="webdav">WebDAV</option>
        </select>
        {#if provider === 'dropbox'}
          <label for="sync-app-key">Dropbox app key</label>
          <input id="sync-app-key" type="text" autocomplete="off" bind:value={appKey} disabled={busy || switching} />
        {:else}
          <label for="sync-folder">WebDAV folder</label>
          <input id="sync-folder" type="text" autocomplete="off" bind:value={folder} disabled={busy || switching} />
          <label for="sync-auth-mode">WebDAV authentication</label>
          <select id="sync-auth-mode" bind:value={authMode} disabled={busy || switching}>
            <option value="basic">Basic</option>
            <option value="bearer">Bearer</option>
          </select>
          {#if authMode === 'basic'}
            <label for="sync-username">WebDAV user name</label>
            <input id="sync-username" type="text" autocomplete="off" bind:value={username} disabled={busy || switching} />
            <label for="sync-password">WebDAV password</label>
            <input id="sync-password" type="password" autocomplete="off" bind:value={password} disabled={busy || switching} />
          {:else}
            <label for="sync-token">WebDAV bearer token</label>
            <input id="sync-token" type="password" autocomplete="off" bind:value={token} disabled={busy || switching} />
          {/if}
        {/if}
      </div>
      {#if !providerRecord}
        <div class="disclosure" data-sync-disclosure>
          <h3>What the next synchronization may send</h3>
          <p>
            {#if formDestination}
              The next synchronization to <span data-sync-disclosure-destination>{formDestination}</span> may send:
            {:else}
              The next synchronization may send, once a valid folder is entered:
            {/if}
          </p>
          <ul class="categories">
            {#each SENT_CATEGORIES as category}
              <li data-disclosure-category={category}>{CATEGORY_LABELS[category]}</li>
            {/each}
          </ul>
          <p data-disclosure-category={DISCOVERY_CATEGORY}>{DISCOVERY_SENTENCE}</p>
          <p data-disclosure-reupload>{strings.disclosureReupload}</p>
        </div>
      {/if}
      {#if switching}
        <div class="confirmation" data-switch-confirmation>
          <h3>Approve the new destination</h3>
          <p>
            The next synchronization to <span data-switch-destination>{pendingDestination}</span> may send:
          </p>
          <ul class="categories">
            {#each SENT_CATEGORIES as category}
              <li data-disclosure-category={category}>{CATEGORY_LABELS[category]}</li>
            {/each}
          </ul>
          <p data-disclosure-category={DISCOVERY_CATEGORY}>{DISCOVERY_SENTENCE}</p>
          <p data-disclosure-reupload>{strings.disclosureReupload}</p>
          <p>The former setup is disconnected first, and nothing is sent before you confirm.</p>
          <div class="actions">
            <button class="text-button" onclick={confirmSwitch} disabled={busy}>Confirm switch</button>
            <button class="text-button" onclick={declineSwitch} disabled={busy}>Keep current setup</button>
          </div>
        </div>
      {/if}
    {/if}
    <div class="actions">
      {#if !preview}
        {#if !providerRecord}
          <button class="text-button" onclick={connect} disabled={busy}>Connect</button>
        {:else if providerActive}
          <button class="text-button" onclick={reauthorize} disabled={busy}>Reauthorize</button>
          <button class="text-button" onclick={disconnect} disabled={busy}>Disconnect</button>
          <button class="text-button" onclick={requestSwitch} disabled={busy}>Switch provider or destination</button>
        {:else}
          <button class="text-button" onclick={requestSwitch} disabled={busy}>Switch provider or destination</button>
        {/if}
        {#if busy}
          <button class="text-button" onclick={cancel}>Cancel</button>
        {/if}
      {/if}
      <button class="text-button" onclick={closePanel}>Close</button>
    </div>
</section>
{/if}

<style>
  section { margin-block: 1rem; }
  .fields { display: grid; gap: .5rem; max-width: 24rem; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
  p { overflow-wrap: anywhere; }
  .disclosure, .confirmation { margin-top: 1rem; }
  .categories { margin-block: .5rem; padding-inline-start: 1.25rem; }
</style>
