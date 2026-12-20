<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import BookCover from './BookCover.svelte';
  import Icon from './Icon.svelte';
  import type { BookMenuRow } from './lib/book-actions';
  import type { BookMetadata } from './lib/model';
  import type { ReadingMark } from './lib/reading-marks';
  import type { LibraryStrings } from './lib/strings';
  import { spokenPercent } from './lib/reading-marks';

  /** One library book: the opening control and its actions menu (bible §6.6). */
  let {
    entry,
    coverUrl,
    caption,
    mark,
    strings,
    rows,
    disabled,
    actionsDisabled,
    menuOpen,
    onmenu,
    onopen,
    onaction,
    element = $bindable(),
  }: {
    entry: BookMetadata & { language?: string | null };
    coverUrl: string | undefined;
    /** Null in the grid, which shows the author; a folder's caption replaces it, empty when unknown. */
    caption: string | null;
    /** Reading progress or finished (bible §6.6); drawn on the cover and said in its name, never as a number. */
    mark: ReadingMark;
    strings: LibraryStrings;
    /** The menu's rows in order, from `bookMenuRows`. */
    rows: BookMenuRow[];
    disabled: boolean;
    actionsDisabled: boolean;
    menuOpen: boolean;
    /** The application holds the one open menu; the card only asks. */
    onmenu: (open: boolean) => void;
    onopen: () => void;
    onaction: (action: Exclude<BookMenuRow, 'divider'>, trigger: HTMLElement) => void;
    /** The cover button, so the application can return the focus to this book. */
    element?: HTMLElement;
  } = $props();

  /** The distance the menu keeps from every viewport edge: space.4. */
  const MARGIN = 16;
  let row = $state<HTMLElement>();
  let menu = $state<HTMLElement>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Set when a long press opened the menu, so its release does not also open the book. */
  let longPressed = false;
  const language = $derived(entry.language ?? undefined);
  /** Visible labels; the lifecycle two are older app strings, not yet in the catalog. */
  const labels = $derived<Record<Exclude<BookMenuRow, 'divider'>, string>>({
    finish: strings.bookMenuFinish, unfinish: strings.bookMenuUnfinish, clear: strings.bookMenuClear,
    evict: 'Remove downloaded copy', remove: 'Remove from library',
  });
  const markPhrase = $derived(mark.kind === 'finished' ? strings.markFinished
    : mark.kind === 'progress' ? strings.markRead(spokenPercent(mark.fraction)) : null);

  function startLongPress() {
    // A release swallowed by the menu must not carry over to this gesture.
    longPressed = false;
    cancelLongPress();
    timer = setTimeout(() => { longPressed = true; onmenu(true); }, 500);
  }
  function cancelLongPress() { clearTimeout(timer); }
  $effect(() => cancelLongPress);

  function dismiss() {
    onmenu(false);
    element?.focus({ preventScroll: true });
  }
  function act(action: Exclude<BookMenuRow, 'divider'>) {
    onmenu(false);
    if (!element) return;
    // A mark asks nothing, so the focus goes back to the cover; a removal moves it to its confirmation.
    if (action === 'finish' || action === 'unfinish') element.focus({ preventScroll: true });
    onaction(action, element);
  }
  function onMenuKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  }

  /** Aligns to the card's start, or its end, opens downwards, or upwards, then clamps to the viewport. */
  function place(card: HTMLElement, box: HTMLElement) {
    const around = card.getBoundingClientRect();
    const { width, height } = box.getBoundingClientRect();
    const rtl = getComputedStyle(card).direction === 'rtl';
    const maxLeft = window.innerWidth - MARGIN - width;
    const maxTop = window.innerHeight - MARGIN - height;
    let left = rtl ? around.right - width : around.left;
    if (rtl ? left < MARGIN : left > maxLeft) left = rtl ? around.left : around.right - width;
    let top = around.top + MARGIN;
    if (top > maxTop) top = around.bottom - height;
    box.style.left = Math.max(MARGIN, Math.min(left, maxLeft)) + 'px';
    box.style.top = Math.max(MARGIN, Math.min(top, maxTop)) + 'px';
  }

  /**
   * Stops the click that ends an outside gesture. It outlives the menu, which closes on
   * the pointer down, and ends with that click or with the next gesture or key.
   */
  function swallowClick() {
    const stop = (event: Event) => { event.preventDefault(); event.stopPropagation(); done(); };
    const done = () => {
      document.removeEventListener('click', stop, true);
      document.removeEventListener('pointerdown', done, true);
      document.removeEventListener('keydown', done, true);
    };
    document.addEventListener('click', stop, true);
    document.addEventListener('pointerdown', done, true);
    document.addEventListener('keydown', done, true);
  }

  // The open menu's placement, focus, outside dismissal and following of the viewport.
  $effect(() => {
    const card = row;
    const box = menu;
    if (!menuOpen || !card || !box) return;
    place(card, box);
    // The first enabled action; Cancel is last, so it takes the focus when all are disabled.
    box.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (box.contains(target) || element?.contains(target)) return;
      // Another row's explicit lifecycle control opens no book and closes no layer: it acts at once.
      if (target.closest('.lifecycle-actions')) { onmenu(false); return; }
      event.preventDefault();
      swallowClick();
      dismiss();
    };
    let frame = 0;
    const follow = () => { frame ||= requestAnimationFrame(() => { frame = 0; place(card, box); }); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  });
</script>

<li class="library-row" bind:this={row}>
  <!-- Book actions open on a long press or right-click (bible §6.6); keyboards
       and screen readers reach them through the focus-only Actions button. -->
  <button class="book" bind:this={element}
    onclick={() => { if (longPressed) { longPressed = false; return; } onopen(); }}
    oncontextmenu={event => { event.preventDefault(); onmenu(true); }}
    onpointerdown={startLongPress} onpointerup={cancelLongPress} onpointerleave={cancelLongPress} onpointercancel={cancelLongPress}
    {disabled}>
    <!-- The slot keeps the bar's 9 px under every cover, so titles stay aligned across a row. -->
    <i class="cover-slot">
      <BookCover title={entry.title} author={entry.author} src={coverUrl} />
      {#if mark.kind === 'progress'}
        <i class="read-bar" aria-hidden="true"><i style:width={mark.fraction * 100 + '%'}></i></i>
      {:else if mark.kind === 'finished'}
        <i class="read-disc" aria-hidden="true"><Icon name="check" /></i>
      {/if}
    </i>
    <strong id={'book-title-' + entry.id} lang={language}>{entry.title}</strong>{#if caption === null}<span lang={language}>{entry.author}</span>{:else if caption}<span>{caption}</span>{/if}
    {#if markPhrase}<i class="visually-hidden">{markPhrase}</i>{/if}
  </button>
  <!-- Named by its visible text and described by the book's title, so the title names only the cover. -->
  <button class="reveal book-actions" aria-expanded={menuOpen} aria-describedby={'book-title-' + entry.id} onclick={() => onmenu(!menuOpen)}>Book actions</button>
  {#if menuOpen}
    <!-- CANON GAP: bible §6.6 describes a book actions sheet; this anchored menu is the existing
         one, kept until the sheet is built, and the bible sets no anatomy or placement for it. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="book-menu" bind:this={menu} onkeydown={onMenuKeydown}>
      <div class="lifecycle-actions" role="group" aria-label="Book actions" aria-describedby={'book-title-' + entry.id}>
        {#each rows as action (action)}
          {#if action === 'divider'}
            <hr />
          {:else}
            <button class="text-button" class:danger={action === 'clear' || action === 'remove'} onclick={() => act(action)} disabled={actionsDisabled}>{labels[action]}</button>
          {/if}
        {/each}
      </div>
      <button class="text-button" onclick={dismiss}>Cancel</button>
    </div>
  {/if}
</li>
