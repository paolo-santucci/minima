<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The connect and sign-in pages of a cloud (bible §6.8): its fields, the five-category disclosure
     before Connect, and the wait for the service, with Cancel. The Settings page owns the frame
     (Back, title) and the single settings read. -->
<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import type { SettingsStrings } from './lib/strings';
  import {
    DISCLOSURE_CATEGORIES, syncSettings,
    type ProviderKind, type ReauthorizeInput, type ProviderRecord, type WebdavCredential,
  } from './lib/sync/provider-session';
  import {
    BUILT_IN_DROPBOX_APP_KEY, CATEGORY_LABELS, buildSetup, consented, messageFor, validateWebdavCredential,
  } from './lib/sync/settings';
  import { syncStrings } from './lib/sync/sync-strings';

  interface Props {
    strings: SettingsStrings;
    kind: ProviderKind;
    /** `connect` approves a destination; `sign-in` only replaces the credential of the one in use. */
    mode: 'connect' | 'sign-in';
    /** The provider row as it is stored, or null when there is none. */
    provider: ProviderRecord | null;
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
    /** The service answered yes. */
    ondone: () => void;
  }

  let { strings, kind, mode, provider, onbeforechange, onchanged, ondone }: Props = $props();

  let busy = $state(false);
  /** One change; `stop` gives the page back at once, whatever the native side is doing. */
  interface Attempt { stopped: boolean; stop: () => void }
  /** The change the page follows: a newer one takes its place, and leaving the page ends it. */
  let current: Attempt | null = null;
  onDestroy(() => { current = null; });
  let failure = $state('');
  // A configured build prefills the public Dropbox app key; the user may still edit it.
  let appKey = $state(BUILT_IN_DROPBOX_APP_KEY);
  let folder = $state('');
  let authMode = $state<'basic' | 'bearer'>('basic');
  let username = $state('');
  let password = $state('');
  let token = $state('');
  let submitButton = $state<HTMLButtonElement>();
  let cancelButton = $state<HTMLButtonElement>();

  const service = $derived(strings.service[kind]);
  /** What the connection would take the place of, said before it happens. */
  const replaces = $derived(mode !== 'connect' || !provider?.active ? null
    : provider.kind === kind ? syncStrings.replacesFolder : syncStrings.replaces(strings.providerName(provider.kind)));

  /** Runs one approved change. The credential has left the fields by now and lives in `change` only. */
  async function submit(change: (attempt: Attempt) => Promise<string | null>) {
    clearCredential();
    const attempt: Attempt = { stopped: false, stop: () => {} };
    const stop = new Promise<string>(resolve => {
      attempt.stop = () => { attempt.stopped = true; resolve(messageFor('cancelled')); };
    });
    current = attempt;
    busy = true;
    void tick().then(() => cancelButton?.focus());
    const work = settle(attempt, change);
    let refused: string | null = null;
    try {
      refused = await Promise.race([work, stop]);
    } finally {
      if (attempt.stopped) void followStopped(attempt, work);
      else await onchanged();
      busy = false;
    }
    if (refused === null) { ondone(); return; }
    failure = refused;
    await tick();
    submitButton?.focus();
  }

  /**
   * The application gates the foreground action and settles the admitted run before the native
   * operation changes the configuration. What has not begun when Cancel is tapped does not begin.
   */
  async function settle(attempt: Attempt, change: (attempt: Attempt) => Promise<string | null>) {
    await onbeforechange();
    return attempt.stopped ? messageFor('cancelled') : change(attempt);
  }

  /** The page is free already. The settings are read again when the native side ends, since it may have connected first. */
  async function followStopped(attempt: Attempt, work: Promise<string | null>) {
    await onchanged();
    const refused = await work.catch(() => messageFor('cancelled'));
    // The end of a newer change reads the settings itself.
    if (current !== null && current !== attempt) return;
    await onchanged();
    if (refused === null && current === attempt) ondone();
  }

  /**
   * Connects with the approval of the disclosure on screen. A setup that is already there is disconnected
   * first: a destination is never changed in place, and the former grant is not restored on a failure.
   */
  function connect() {
    if (busy) return;
    failure = '';
    const setup = buildSetup({ provider: kind, appKey, folder, authMode, username, password, token });
    if (!setup.ok) { failure = messageFor(setup.error.code); return; }
    void submit(async attempt => {
      if (provider) {
        const revoked = await syncSettings.disconnect(provider.kind);
        if (revoked.status === 'error') return messageFor(revoked.error.code);
        // The native side has no setup to cancel yet, so the tap is honoured here, before the browser opens.
        if (attempt.stopped) return messageFor('cancelled');
      }
      const connected = await syncSettings.connect(consented(setup.value));
      return connected.status === 'error' ? messageFor(connected.error.code) : null;
    });
  }

  /** A reauthorization replaces a credential: it never carries and never infers a destination approval. */
  function signIn() {
    if (busy) return;
    failure = '';
    let request: ReauthorizeInput;
    if (kind === 'dropbox') request = { kind };
    else {
      const credential = validateWebdavCredential(credentialFromFields());
      if (!credential.ok) { failure = messageFor(credential.error.code); return; }
      request = { kind, credential: credential.value };
    }
    void submit(async () => {
      const result = await syncSettings.reauthorize(request);
      return result.status === 'error' ? messageFor(result.error.code) : null;
    });
  }

  async function cancel() {
    current?.stop();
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

<section class="settings-section sync-connect" aria-label={syncStrings.setupRegion}>
  {#if busy}
    <div class="sync-wait">
      <div role="status">
        <Icon name="sync" mark="syncing" />
        <p class="sync-title">{service.waiting}</p>
        <p>{service.waitingText}</p>
      </div>
      {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
      <button class="text-button" bind:this={cancelButton} onclick={cancel}>{syncStrings.cancel}</button>
    </div>
  {:else}
    {#if replaces}<p data-sync-replaces>{replaces}</p>{/if}
    {#if service.connectText}<p>{service.connectText}</p>{/if}
    {#if kind === 'dropbox'}
      {#if mode === 'connect' && !BUILT_IN_DROPBOX_APP_KEY}
        <div class="settings-field">
          <label for="sync-app-key">{syncStrings.dropboxAppKey}</label>
          <input id="sync-app-key" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" bind:value={appKey} />
        </div>
      {/if}
    {:else}
      {#if mode === 'connect'}
        <div class="settings-field">
          <label for="sync-folder">{syncStrings.webdavFolder}</label>
          <input id="sync-folder" type="text" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="sync-folder-hint" bind:value={folder} />
          <p class="settings-note" id="sync-folder-hint">{syncStrings.webdavFolderHint}</p>
        </div>
      {/if}
      {#if authMode === 'basic'}
        <div class="settings-field">
          <label for="sync-username">{syncStrings.webdavUser}</label>
          <input id="sync-username" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" bind:value={username} />
        </div>
        <div class="settings-field">
          <label for="sync-password">{syncStrings.webdavPassword}</label>
          <input id="sync-password" type="password" autocomplete="off" bind:value={password} />
        </div>
      {:else}
        <div class="settings-field">
          <label for="sync-token">{syncStrings.webdavToken}</label>
          <input id="sync-token" type="password" autocomplete="off" bind:value={token} />
        </div>
      {/if}
      <button class="text-button settings-action" onclick={() => { clearCredential(); authMode = authMode === 'basic' ? 'bearer' : 'basic'; }}>
        {authMode === 'basic' ? syncStrings.useToken : syncStrings.usePassword}</button>
    {/if}
    {#if mode === 'connect'}
      <div data-sync-disclosure>
        <h3>{syncStrings.disclosureTitle}</h3>
        <p class="settings-note">{service.sends}</p>
        <ul class="sync-categories">
          {#each DISCLOSURE_CATEGORIES as category (category)}
            <li data-disclosure-category={category}>{CATEGORY_LABELS[category]}</li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
    <button class="filled-button sync-action" bind:this={submitButton} onclick={mode === 'connect' ? connect : signIn}>{mode === 'connect' ? syncStrings.connect : syncStrings.signIn}</button>
    {#if mode === 'connect'}<p class="settings-note sync-nothing-yet">{syncStrings.nothingYet}</p>{/if}
  {/if}
</section>
