<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The setup sub-page content (bible §6.8): provider choice, credential fields, the five-category
     disclosure before Connect, Connect, Reauthorize, the provider switch and Cancel while busy.
     The Settings page owns the frame (Back, title, focus) and the single settings read. -->
<script lang="ts">
  import {
    DISCLOSURE_CATEGORIES,
    syncSettings,
    type ProviderKind,
    type ReauthorizeInput,
    type SyncSettingsSnapshot,
    type WebdavCredential,
  } from './lib/sync/provider-session';
  import { settingsStrings } from './lib/strings';
  import { foregroundReasonMessage, type StatusReason } from './lib/sync/foreground-status';
  import {
    BUILT_IN_DROPBOX_APP_KEY,
    CATEGORY_LABELS,
    DROPBOX_ROOT,
    buildSetup,
    consented,
    messageFor,
    validateWebdavCredential,
    validateWebdavDestination,
  } from './lib/sync/settings';

  interface Props {
    /** The one credential-free settings snapshot, read by the application; null until it has been read. */
    snapshot: SyncSettingsSnapshot | null;
    /**
     * Why the explicit foreground action is unavailable, or null when every
     * prerequisite holds. The reason belongs to the application state, so the
     * form never derives a second one.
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
  }

  let { snapshot, foregroundReason, onbeforechange, onchanged }: Props = $props();

  let busy = $state(false);
  let progress = $state('');
  let failure = $state('');
  /** The canonical destination of a pending switch; no credential is kept here. */
  let pendingDestination = $state<string | null>(null);
  let switching = $state(false);

  let provider = $state<ProviderKind>('dropbox');
  // A configured build prefills the public Dropbox app key; the user may still edit it.
  let appKey = $state(BUILT_IN_DROPBOX_APP_KEY);
  let folder = $state('');
  let authMode = $state<'basic' | 'bearer'>('basic');
  let username = $state('');
  let password = $state('');
  let token = $state('');

  /** The stored provider row, or null when no setup exists. */
  const providerRecord = $derived(snapshot?.provider ?? null);
  /** Only an active row can be reauthorized. */
  const providerActive = $derived(providerRecord?.active === true);
  /** The canonical destination the current form targets, or null when unusable. */
  const formDestination = $derived.by<string | null>(() => {
    if (provider === 'dropbox') return DROPBOX_ROOT;
    const destination = validateWebdavDestination(folder);
    return destination.ok ? destination.value : null;
  });
  /** The Dropbox root has no folder name the API exposes, so the disclosure names it by what it is. */
  function destinationLabel(destination: string | null): string | null {
    return destination === DROPBOX_ROOT ? settingsStrings.dropboxFolder : destination;
  }
  /** Why the foreground action is unavailable, as one fixed sentence. */
  const foregroundMessage = $derived(foregroundReasonMessage(foregroundReason));
  /** The one sentence the scoped status region announces: progress, or a pending switch. */
  const statusText = $derived(
    busy ? progress : switching ? 'The new destination needs your approval before the switch continues.' : '',
  );

  // The form opens on the provider that is set up, so the fields shown are the ones in use and not the
  // first choice of an empty form. A later choice in the selector stays until the setup changes kind.
  // A new snapshot object of the same kind (a failed switch re-reads a revoked row) must not overwrite
  // the user's choice, so the last applied kind is remembered and only a change of kind is applied.
  let appliedKind: ProviderKind | undefined;
  $effect(() => {
    const configured = snapshot?.provider?.kind;
    if (configured && configured !== appliedKind) provider = configured;
    appliedKind = configured;
  });

  /**
   * Declines a pending switch for Escape and Back (bible §6.8, one layer at a time).
   * Returns true when there was one, so the caller closes nothing else; nothing is written.
   */
  export function escapeInner(): boolean {
    if (!switching) return false;
    declineSwitch();
    return true;
  }

  async function connect() {
    if (busy) return;
    failure = '';
    const setup = buildSetup({ provider, appKey, folder, authMode, username, password, token });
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
      if (result.status === 'error') failure = messageFor(result.error.code);
    } finally {
      await onchanged();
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
      if (result.status === 'error') failure = messageFor(result.error.code);
    } finally {
      await onchanged();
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
    const setup = buildSetup({ provider, appKey, folder, authMode, username, password, token });
    if (!setup.ok) { failure = messageFor(setup.error.code); return; }
    // Only the destination is picked: the credential stays in the fields and
    // never enters the component state.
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
    // The picked destination leaves the state with the submission, and the
    // setup is rebuilt from the fields, so no credential is kept in the state
    // and the next attempt is an explicit new one.
    pendingDestination = null;
    const setup = buildSetup({ provider, appKey, folder, authMode, username, password, token });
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
        const revoked = await syncSettings.disconnect(current.kind);
        if (revoked.status === 'error') { failure = messageFor(revoked.error.code); return; }
      }
      const connected = await syncSettings.connect(consented(setup.value));
      if (connected.status === 'error') failure = messageFor(connected.error.code);
    } finally {
      // The pending switch is cleared on every terminal: a failed attempt keeps
      // its failure visible over the retained setup.
      switching = false;
      await onchanged();
      busy = false;
      progress = '';
    }
  }

  async function cancel() {
    const result = await syncSettings.cancel();
    if (result.status === 'error') failure = messageFor(result.error.code);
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

<section class="sync-settings" aria-label="Synchronization settings">
  <p>Approve one provider for this device. The native application keeps the credential; this page never stores it.</p>
  {#if statusText}<p role="status">{statusText}</p>{/if}
  {#if foregroundMessage && foregroundMessage !== failure}<p class="sync-foreground-reason" data-sync-foreground-reason>{foregroundMessage}</p>{/if}
  {#if failure}<p role="alert">{failure}</p>{/if}
  <div class="fields">
    <label for="sync-provider">Provider</label>
    <select id="sync-provider" bind:value={provider} disabled={busy || switching}>
      <option value="dropbox">Dropbox</option>
      <option value="webdav">WebDAV</option>
    </select>
    {#if provider === 'dropbox'}
      {#if !BUILT_IN_DROPBOX_APP_KEY}
        <label for="sync-app-key">Dropbox app key</label>
        <input id="sync-app-key" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" bind:value={appKey} disabled={busy || switching} />
      {/if}
    {:else}
      <label for="sync-folder">WebDAV folder</label>
      <input id="sync-folder" type="text" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" bind:value={folder} disabled={busy || switching} />
      <label for="sync-auth-mode">WebDAV authentication</label>
      <select id="sync-auth-mode" bind:value={authMode} disabled={busy || switching}>
        <option value="basic">Basic</option>
        <option value="bearer">Bearer</option>
      </select>
      {#if authMode === 'basic'}
        <label for="sync-username">WebDAV user name</label>
        <input id="sync-username" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" bind:value={username} disabled={busy || switching} />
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
          The next synchronization to <span data-sync-disclosure-destination>{destinationLabel(formDestination)}</span> may send:
        {:else}
          The next synchronization may send, once a valid folder is entered:
        {/if}
      </p>
      <ul class="categories">
        {#each DISCLOSURE_CATEGORIES as category}
          <li data-disclosure-category={category}>{CATEGORY_LABELS[category]}</li>
        {/each}
      </ul>
    </div>
  {/if}
  {#if switching}
    <div class="confirmation" data-switch-confirmation>
      <h3>Approve the new destination</h3>
      <p>The next synchronization to <span data-switch-destination>{destinationLabel(pendingDestination)}</span> may send:</p>
      <ul class="categories">
        {#each DISCLOSURE_CATEGORIES as category}
          <li data-disclosure-category={category}>{CATEGORY_LABELS[category]}</li>
        {/each}
      </ul>
      <p>The former setup is disconnected first, and nothing is sent before you confirm.</p>
      <div class="actions">
        <button class="text-button" onclick={confirmSwitch} disabled={busy}>Confirm switch</button>
        <button class="text-button" onclick={declineSwitch} disabled={busy}>Keep current setup</button>
      </div>
    </div>
  {/if}
  <div class="actions">
    {#if !providerRecord}
      <button class="text-button" onclick={connect} disabled={busy}>Connect</button>
    {:else if providerActive}
      <button class="text-button" onclick={reauthorize} disabled={busy}>Reauthorize</button>
      <button class="text-button" onclick={requestSwitch} disabled={busy}>Switch provider or destination</button>
    {:else}
      <button class="text-button" onclick={requestSwitch} disabled={busy}>Switch provider or destination</button>
    {/if}
    {#if busy}
      <button class="text-button" onclick={cancel}>Cancel</button>
    {/if}
  </div>
</section>

<style>
  section { margin-block: 1rem; }
  .fields { display: grid; gap: .5rem; max-width: 24rem; }
  /* Every control is a 48 px target (bible §5.1, §11); the shared base rule only sets the padding. */
  .fields :is(input, select), .actions button { min-height: var(--minima-touch-target); }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
  p { overflow-wrap: anywhere; }
  .disclosure, .confirmation { margin-top: 1rem; }
  .categories { margin-block: .5rem; padding-inline-start: 1.25rem; }
</style>
