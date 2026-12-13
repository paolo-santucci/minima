<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- CANON GAP: the canonical UI bible is absent, so this panel traces to the existing
     RemoteCatalog.svelte shape (transient section, own open/busy/message state) and to the
     shared input/select base rule in src/style.css. No traced baseline covers the preview
     disclosure, the panel-scoped alert region, the labelled credential fields or the focus
     move and return: those follow the plan and the accessibility contract, not a token. -->
<script lang="ts">
  import { tick } from 'svelte';
  import { status, syncSettings } from './lib/sync/provider-session';
  import type {
    ConnectInput,
    ProviderKind,
    ReauthorizeInput,
    SyncError,
    SyncSettingsSnapshot,
    WebdavCredential,
  } from './lib/sync/provider-session';
  import { messageFor, validateWebdavCredential, validateWebdavDestination } from './lib/sync/settings';

  /**
   * The Dropbox account root is the only destination this panel offers: the app
   * key is the field the provider needs and the synced folder stays a native
   * policy decision.
   */
  const DROPBOX_ROOT = '/';

  /** One setup input or the sanitized reason why it cannot be built. */
  type Setup = { ok: true; value: ConnectInput } | { ok: false; error: SyncError };

  let open = $state(false);
  let busy = $state(false);
  let loading = $state(false);
  let preview = $state(status().status === 'unavailable');
  let snapshot = $state<SyncSettingsSnapshot | null>(null);
  let progress = $state('');
  let failure = $state('');

  let provider = $state<ProviderKind>('dropbox');
  let appKey = $state('');
  let folder = $state('');
  let authMode = $state<'basic' | 'bearer'>('basic');
  let username = $state('');
  let password = $state('');
  let token = $state('');

  let panel = $state<HTMLElement>();
  let trigger = $state<HTMLButtonElement>();

  const statusText = $derived(busy ? progress : loading ? 'Loading synchronization settings…' : describeSnapshot(snapshot));

  /**
   * One sanitized sentence for the current provider state. The destination is
   * an approved, non-secret folder; no credential ever reaches this text.
   */
  function describeSnapshot(state: SyncSettingsSnapshot | null): string {
    if (!state) return '';
    if (state.secureStorage === 'unavailable') return messageFor('secure-storage-unavailable');
    const record = state.provider;
    if (!record) return 'No provider is connected.';
    const kind = record.kind === 'dropbox' ? 'Dropbox' : 'WebDAV';
    return `${kind} is connected to ${record.destination} (${record.active ? 'active' : record.verification}).`;
  }

  async function openPanel() {
    if (open) return;
    open = true;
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
    failure = '';
    progress = '';
    await tick();
    trigger?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape') return;
    event.preventDefault();
    void closePanel();
  }

  async function refresh() {
    const result = await syncSettings.read();
    if (result.status === 'error') { failure = messageFor(result.error.code); return; }
    if (result.status === 'unavailable') { preview = true; return; }
    snapshot = result.value;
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
      const result = await syncSettings.connect(setup.value);
      if (result.status === 'error') { failure = messageFor(result.error.code); return; }
      if (result.status === 'unavailable') { preview = true; return; }
      await refresh();
    } finally {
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
      const result = await syncSettings.reauthorize(request);
      if (result.status === 'error') { failure = messageFor(result.error.code); return; }
      if (result.status === 'unavailable') { preview = true; return; }
      await refresh();
    } finally {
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
      const result = await syncSettings.disconnect(record.kind);
      if (result.status === 'error') { failure = messageFor(result.error.code); return; }
      if (result.status === 'unavailable') { preview = true; return; }
      snapshot = result.value;
      clearCredential();
      appKey = '';
      folder = '';
    } finally {
      busy = false;
      progress = '';
    }
  }

  async function cancel() {
    const result = await syncSettings.cancel();
    if (result.status === 'error') { failure = messageFor(result.error.code); return; }
    if (result.status === 'unavailable') preview = true;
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

<section class="sync-settings" aria-label="Synchronization settings" tabindex="-1" bind:this={panel}>
  {#if !open}
    <button bind:this={trigger} onclick={openPanel}>Synchronization</button>
  {:else}
    <h2>Synchronization</h2>
    {#if preview}
      <p>Synchronization requires the native application.</p>
      <p>Open the native minima application to connect a provider; this preview cannot store or send a credential.</p>
    {:else}
      <p>Approve one provider for this device. The native application keeps the credential; this page never stores it.</p>
      {#if statusText}<p role="status">{statusText}</p>{/if}
      {#if failure}<p role="alert">{failure}</p>{/if}
      <div class="fields">
        <label for="sync-provider">Provider</label>
        <select id="sync-provider" bind:value={provider} disabled={busy}>
          <option value="dropbox">Dropbox</option>
          <option value="webdav">WebDAV</option>
        </select>
        {#if provider === 'dropbox'}
          <label for="sync-app-key">Dropbox app key</label>
          <input id="sync-app-key" type="text" autocomplete="off" bind:value={appKey} disabled={busy} />
        {:else}
          <label for="sync-folder">WebDAV folder</label>
          <input id="sync-folder" type="text" autocomplete="off" bind:value={folder} disabled={busy} />
          <label for="sync-auth-mode">WebDAV authentication</label>
          <select id="sync-auth-mode" bind:value={authMode} disabled={busy}>
            <option value="basic">Basic</option>
            <option value="bearer">Bearer</option>
          </select>
          {#if authMode === 'basic'}
            <label for="sync-username">WebDAV user name</label>
            <input id="sync-username" type="text" autocomplete="off" bind:value={username} disabled={busy} />
            <label for="sync-password">WebDAV password</label>
            <input id="sync-password" type="password" autocomplete="off" bind:value={password} disabled={busy} />
          {:else}
            <label for="sync-token">WebDAV bearer token</label>
            <input id="sync-token" type="password" autocomplete="off" bind:value={token} disabled={busy} />
          {/if}
        {/if}
      </div>
    {/if}
    <div class="actions">
      {#if !preview}
        <button onclick={connect} disabled={busy}>Connect</button>
        {#if snapshot?.provider}
          <button onclick={reauthorize} disabled={busy}>Reauthorize</button>
          <button onclick={disconnect} disabled={busy}>Disconnect</button>
        {/if}
        {#if busy}
          <button onclick={cancel}>Cancel</button>
        {/if}
      {/if}
      <button onclick={closePanel}>Close</button>
    </div>
  {/if}
</section>

<style>
  section { margin-block: 1rem; }
  .fields { display: grid; gap: .5rem; max-width: 24rem; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
  p { overflow-wrap: anywhere; }
</style>
