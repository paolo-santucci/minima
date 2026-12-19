<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  /**
   * The sheet of bible §6.3.1: a modal dialog, at the bottom on a phone and at the trailing
   * edge from 600 px. It opens when mounted; its owner removes it in `onclose` and then
   * restores the focus. The close button and Escape both end in the native `close` event.
   */
  let { title, closeLabel, onclose, children }: {
    title: string;
    closeLabel: string;
    onclose: () => void;
    children: Snippet;
  } = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();

  // Modal, so everything behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  /** Escape is this layer's: the window listeners behind must not act on it too (bible §9.3). */
  function onkeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') event.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="sheet" bind:this={dialog} aria-labelledby={titleId} {onclose} {onkeydown}>
  <span class="grab-handle" aria-hidden="true"></span>
  <header>
    <h2 id={titleId}>{title}</h2>
    <button class="icon-button" aria-label={closeLabel} onclick={() => dialog?.close()}><Icon name="close" /></button>
  </header>
  {@render children()}
</dialog>
