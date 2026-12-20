<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import type { LibraryBook } from './lib/library-view';
  import type { ShelfEntry, ShelfKey } from './lib/shelf';
  import type { LibraryStrings } from './lib/strings';

  /**
   * One opened series folder (bible §6.6): a full-screen modal list in the grid style. It opens
   * when mounted; its owner removes it in `onclose` and then restores the focus. Back and
   * Escape both end in the native `close` event.
   */
  let { name, books, entries, strings, onclose, escapeInner, book, flows, notices }: {
    /** The series name shown as the title. */
    name: string;
    /** The members, already in series order; the first is the lead book. */
    books: LibraryBook[];
    /** The shelf entry of every member, by shelf key. */
    entries: ReadonlyMap<ShelfKey, ShelfEntry>;
    strings: LibraryStrings;
    onclose: () => void;
    /** The application's inner-layer Escape route: true when it closed a menu or cancelled a flow. */
    escapeInner: () => boolean;
    /** Renders one card as a list item. */
    book: Snippet<[entry: ShelfEntry, caption: string | null]>;
    /** The application's pending questions and results, which the modal folder would otherwise make inert. */
    flows: Snippet;
    /** The application's notices, for the same reason. */
    notices: Snippet;
  } = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let backButton = $state<HTMLButtonElement>();

  // Modal, so the library behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  /**
   * A new list keeps the focused card focused. Moving its node can drop the focus, and only a
   * card that left the folder hands it to Back (EC-14).
   */
  $effect.pre(() => {
    void books;
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !dialog?.contains(focused) || !focused.closest('.library-row')) return;
    void tick().then(() => {
      if (!focused.isConnected) {
        if (dialog?.isConnected) backButton?.focus({ preventScroll: true });
      } else if (document.activeElement !== focused && document.activeElement === document.body) {
        focused.focus({ preventScroll: true });
      }
    });
  });

  /**
   * Escape is this layer's: the window listeners behind must not act on it too (bible §9.3).
   * It listens on the document because a control that is disabled or removed drops the focus
   * to the body, outside the dialog. An inner layer that consumed the key has already closed;
   * otherwise the one `escapeInner` closes keeps the folder, and with none the dialog cancels.
   */
  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (!event.defaultPrevented && escapeInner()) event.preventDefault();
  }

  const lead = $derived(books[0]);
  /** The series name is in the lead book's language, known only when it is on this device. */
  const language = $derived.by(() => {
    const listed = entries.get(lead.id);
    return listed?.origin === 'local' ? listed.entry.language ?? undefined : undefined;
  });
  const subtitle = $derived([lead.authors[0]?.name, strings.booksInLibrary(books.length)].filter(Boolean).join(' · '));

  /** `Book N · year`, without the parts that are unknown; empty, not null, when both are (bible §6.6). */
  function caption({ seriesIndex, published }: LibraryBook): string {
    const parts = [seriesIndex === null ? null : strings.bookNumber(seriesIndex), published?.slice(0, 4)];
    return parts.filter(Boolean).join(' · ');
  }
</script>

<svelte:document {onkeydown} />

<!-- CANON GAP: bible §6.6 defines no folder subtitle or book captions, and no back glyph; the
     series-folder mockups are followed (spec O-24). -->
<dialog class="series-folder" bind:this={dialog} aria-labelledby={titleId} {onclose}>
  <div class="folder-page">
    <button class="icon-button folder-back" bind:this={backButton} aria-label={strings.back} onclick={() => dialog?.close()}><Icon name="back" /></button>
    <h2 id={titleId} lang={language}>{name}</h2>
    <p class="folder-subtitle">{subtitle}</p>
    <ul aria-labelledby={titleId}>
      {#each books as member (member.id)}
        {@const entry = entries.get(member.id)}
        {#if entry}{@render book(entry, caption(member))}{/if}
      {/each}
    </ul>
    <!-- CANON GAP: bible §6.6 does not place a confirmation, review or status over a folder; they
         stay at its foot, in view however far the list is scrolled. -->
    <div class="folder-flows">{@render flows()}</div>
  </div>
  {@render notices()}
</dialog>
