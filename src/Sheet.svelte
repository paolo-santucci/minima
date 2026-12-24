<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  /**
   * The sheet of bible §6.3.1: a modal dialog, at the bottom on a phone and at the trailing
   * edge from 600 px. It opens when mounted; its owner removes it in `onclose` and then
   * restores the focus. The close button and Escape both end in the native `close` event.
   */
  let { title, subtitle = null, closeLabel, onclose, children }: {
    title: string;
    /** An optional line under the title, as the book actions sheet has (bible §6.6). */
    subtitle?: string | null;
    closeLabel: string;
    onclose: () => void;
    children: Snippet;
  } = $props();

  // $props.id() may be called once per component; the subtitle id derives from it.
  const titleId = $props.id();
  const subtitleId = `${titleId}-subtitle`;
  let dialog = $state<HTMLDialogElement>();

  // Modal, so everything behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  /** Escape is this layer's: the window listeners behind must not act on it too (bible §9.3). */
  function onkeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') event.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="sheet" bind:this={dialog} aria-labelledby={titleId} aria-describedby={subtitle ? subtitleId : undefined} {onclose} {onkeydown}>
  <span class="grab-handle" aria-hidden="true"></span>
  <header>
    <h2 id={titleId}>{title}</h2>
    <button class="icon-button" aria-label={closeLabel} onclick={() => dialog?.close()}><Icon name="close" /></button>
  </header>
  {#if subtitle}
    <p class="sheet-subtitle" id={subtitleId}>{subtitle}</p>
  {/if}
  {@render children()}
</dialog>
