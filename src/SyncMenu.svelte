<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import SyncState from './SyncState.svelte';
  import type { SettingsStrings } from './lib/strings';
  import type { SyncDisplayState } from './lib/sync/foreground-status';
  import type { ProviderKind } from './lib/sync/provider-session';
  import type { SyncMark } from './lib/sync/sync-line';
  import type { OverviewAction, SyncOverview } from './lib/sync/sync-overview';
  import type { ServiceRow } from './lib/sync/sync-services';
  import { syncStrings } from './lib/sync/sync-strings';

  /**
   * The Synchronization page (bible §6.8): how it is going, the books, the clouds, and the technical details
   * last. It only shows what it is given and says which row was chosen; no run starts here.
   */
  let { strings, titleId, state, mark, overview, invite, services, books, removed, failure, technical, onaction, onservice, oncloud }: {
    strings: SettingsStrings;
    titleId: string;
    state: SyncDisplayState;
    mark: SyncMark;
    /** Null while the settings are being read. */
    overview: SyncOverview | null;
    /** No cloud is set up: the page says what one is for, instead of what is off. */
    invite: boolean;
    /** Null while the settings have not been read, so no cloud is offered before the one in use is known. */
    services: readonly ServiceRow[] | null;
    /** The books in the cloud in use, in words; null without one. */
    books: string | null;
    /** The removed books, in words, when they are the only list there is; null when there are none. */
    removed: string | null;
    failure: string;
    technical: Snippet;
    onaction: (action: OverviewAction) => void;
    onservice: (row: ServiceRow) => void;
    oncloud: () => void;
  } = $props();

  const chosen = $derived(services?.some(({ inUse }) => inUse) ?? false);
  const opener = (kind: ProviderKind) => 'service-' + kind;
</script>

{#if overview}
<section class="settings-section sync-overview">
  <SyncState {state} {mark} title={invite ? strings.invite : overview.title} text={invite ? strings.inviteText : overview.text} />
  <!-- The clouds to connect are listed below, so the state needs no button for it. -->
  {#if overview.action && overview.action !== 'connect'}
    {@const action = overview.action}
    <button class="filled-button sync-action" data-opener="action" onclick={() => onaction(action)}>{syncStrings.overview.actions[action]}</button>
  {/if}
</section>
{/if}

{#if books !== null || removed !== null}
  <section class="settings-section" aria-labelledby="{titleId}-books">
    <h3 class="settings-label" id="{titleId}-books">{strings.books}</h3>
    <button class="settings-row" data-opener="cloud" onclick={oncloud}>
      <span class="settings-row-text"><span>{books === null ? strings.removedBooks : strings.cloudBooks}</span><span class="settings-detail">{books ?? removed}</span></span>
      <Icon name="forward" />
    </button>
  </section>
{/if}

{#if services}
  <section class="settings-section" aria-labelledby="{titleId}-services">
    <h3 class="settings-label" id="{titleId}-services">{chosen ? strings.services : strings.chooseService}</h3>
    {#each services as service (service.kind)}
      <button class="settings-row service-row" class:service-in-use={service.inUse} data-opener={opener(service.kind)} data-service={service.kind}
        aria-current={service.inUse ? 'true' : undefined} onclick={() => onservice(service)}>
        {#if chosen}<span class="service-mark">{#if service.inUse}<Icon name="check" />{/if}</span>{/if}
        <span class="settings-row-text"><span class="service-name">{service.name}</span><span class="settings-detail">{service.detail}</span></span>
        <Icon name="forward" />
      </button>
    {/each}
    {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
    {#if chosen}<p class="settings-note">{strings.oneAtATime}</p>{/if}
  </section>
{/if}

{#if chosen}<section class="settings-section">{@render technical()}</section>{/if}
