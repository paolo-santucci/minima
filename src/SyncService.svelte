<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import type { SettingsStrings } from './lib/strings';
  import { DISCLOSURE_CATEGORIES, type ProviderKind } from './lib/sync/provider-session';
  import { CATEGORY_LABELS } from './lib/sync/settings';
  import { syncStrings } from './lib/sync/sync-strings';

  /** The page of the cloud in use (bible §6.8): where it is, what passes through it, and the way out of it. */
  let { strings, titleId, kind, place, when, disconnecting, failure, onsignin, onfolder, ondisconnect }: {
    strings: SettingsStrings;
    titleId: string;
    kind: ProviderKind;
    place: string;
    /** The last success, in words. */
    when: string;
    disconnecting: boolean;
    failure: string;
    onsignin: () => void;
    onfolder: () => void;
    ondisconnect: () => void;
  } = $props();
</script>

<section class="settings-section" aria-labelledby="{titleId}-use">
  <h3 class="settings-label" id="{titleId}-use">{strings.inUse}</h3>
  <dl class="sync-facts">
    <div><dt>{strings.folder}</dt><dd>{place}</dd></div>
    <div><dt>{strings.lastSynchronizedTitle}</dt><dd data-last-synchronized>{when}</dd></div>
  </dl>
  <button class="settings-row" data-opener="sign-in" onclick={onsignin}>
    <span class="settings-row-text"><span>{strings.signInAgain}</span><span class="settings-detail">{strings.signInAgainDetail}</span></span>
    <Icon name="forward" />
  </button>
  <!-- Dropbox gives minima one folder; a server address can change. -->
  {#if kind === 'webdav'}
    <button class="settings-row" data-opener="folder" onclick={onfolder}>
      <span class="settings-row-text"><span>{strings.changeFolder}</span><span class="settings-detail">{strings.changeFolderDetail}</span></span>
      <Icon name="forward" />
    </button>
  {/if}
</section>
<section class="settings-section" aria-labelledby="{titleId}-passes">
  <h3 class="settings-label" id="{titleId}-passes">{strings.passesHere}</h3>
  <ul class="sync-categories">
    {#each DISCLOSURE_CATEGORIES as category (category)}<li>{CATEGORY_LABELS[category]}</li>{/each}
  </ul>
</section>
<section class="settings-section">
  <button class="settings-danger" data-opener="disconnect" disabled={disconnecting} onclick={ondisconnect}>{strings.disconnect(strings.providerName(kind))}</button>
  <!-- The failure line sits under Disconnect (bible §6.8): muted-danger text, no box. -->
  {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
  <p class="settings-note">{strings.disconnectNote}</p>
</section>
