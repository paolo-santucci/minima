<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import { placeCard, type CardAlign, type CardAnchor } from './lib/anchored-card';

  /**
   * The sheet of bible §6.3.1: a modal dialog, at the bottom on a phone and at the trailing
   * edge from 600 px. It opens when mounted; its owner removes it in `onclose` and then
   * restores the focus. The close button and Escape both end in the native `close` event.
   * `compact` fits the height to the content and `lightDismiss` lets a tap on the backdrop close
   * it too (the note sheet, bible §6.4); both default to false, which leaves every other sheet as it was.
   * With an `anchor`, the sheet is from 600 px a small card under it (the View card of bible §6.6, the
   * note and export cards); `align` picks the side edge they share.
   */
  let { title, bookTitle = false, subtitle = null, closeLabel, compact = false, lightDismiss = false, anchor, align = 'end', onclose, children }: {
    title: string;
    /** The title is a book's, set in the page serif as every book title is (bible §4.3). */
    bookTitle?: boolean;
    /** An optional line under the title, as the book actions sheet has (bible §6.6). */
    subtitle?: string | null;
    closeLabel: string;
    compact?: boolean;
    lightDismiss?: boolean;
    anchor?: CardAnchor;
    align?: CardAlign;
    onclose: () => void;
    children: Snippet;
  } = $props();

  // $props.id() may be called once per component; the subtitle id derives from it.
  const titleId = $props.id();
  const subtitleId = `${titleId}-subtitle`;
  let dialog = $state<HTMLDialogElement>();

  // Modal, so everything behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  /**
   * Hands the card's place to the stylesheet, which uses it from 600 px only. The owner calls it when
   * the anchor moved in a way the window does not report, as when a book page is laid out again.
   */
  export function place(): void {
    if (!dialog || !anchor) return;
    const placed = placeCard(anchor.getBoundingClientRect(),
      { width: dialog.offsetWidth, height: dialog.scrollHeight + dialog.offsetHeight - dialog.clientHeight },
      { width: innerWidth, height: innerHeight }, align);
    dialog.style.setProperty('--card-top', `${placed.top}px`);
    dialog.style.setProperty('--card-left', `${placed.left}px`);
    dialog.style.setProperty('--card-max-height', `${placed.maxHeight}px`);
  }
  // The library can still scroll behind the card, and a new grouping can move the button.
  $effect(() => {
    if (!dialog || !anchor) return;
    place();
    const resized = new ResizeObserver(place);
    resized.observe(dialog);
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    return () => { resized.disconnect(); removeEventListener('resize', place); removeEventListener('scroll', place, true); };
  });

  /** Escape is this layer's: the window listeners behind must not act on it too (bible §9.3). */
  function onkeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') event.stopPropagation();
  }

  /**
   * A click on the dialog's own box is its backdrop only when it lands outside the painted sheet:
   * the sheet's padding is also "the dialog" as an event target, so the pointer position decides.
   */
  function onclick(event: MouseEvent) {
    if (!lightDismiss || event.target !== dialog || !dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) dialog.close();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class={compact ? 'sheet compact' : 'sheet'} class:anchored={!!anchor} bind:this={dialog} aria-labelledby={titleId} aria-describedby={subtitle ? subtitleId : undefined} {onclose} {onkeydown} {onclick}>
  <span class="grab-handle" aria-hidden="true"></span>
  <header>
    <h2 id={titleId} class:book-title={bookTitle}>{title}</h2>
    <button class="icon-button" aria-label={closeLabel} onclick={() => dialog?.close()}><Icon name="close" /></button>
  </header>
  {#if subtitle}
    <p class="sheet-subtitle" id={subtitleId}>{subtitle}</p>
  {/if}
  {@render children()}
</dialog>
