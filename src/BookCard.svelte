<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import BookCover from './BookCover.svelte';
  import Icon from './Icon.svelte';
  import type { BookMenuRow } from './lib/book-actions';
  import type { ReadingMark } from './lib/reading-marks';
  import type { CloudCardState } from './lib/sync/cloud-download';
  import type { LibraryStrings } from './lib/strings';
  import { spokenPercent } from './lib/reading-marks';

  /** One library book: the opening control and its actions menu (bible §6.6). */
  let {
    entry,
    availability,
    download,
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
    /** `id` is the shelf key; `author` is the line under the title. */
    entry: { id: string; title: string; author: string; language?: string | null };
    /**
     * Why the book cannot be read from this device; absent for one that is here. Such a card
     * has no book menu (temporary, bible §6.6) and is never disabled.
     */
    availability?: 'not-on-device' | 'unsupported';
    /** The tapped download of a book that is not on this device; its value, never motion, changes. */
    download?: CloudCardState;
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
  const downloading = $derived(download?.kind === 'downloading' ? download : null);
  /** Whole percent received; null while the total is unknown (EC-34). The epsilon absorbs 0.29 * 100. */
  const percent = $derived(downloading === null || downloading.fraction === null ? null
    : Math.floor(downloading.fraction * 100 + 1e-9));
  const statePhrase = $derived(availability === 'unsupported' ? strings.stateUnsupported
    : availability !== 'not-on-device' ? null
    : downloading ? strings.stateDownloading(percent)
    : download?.kind === 'failed' ? strings.stateDownloadFailed
    : strings.stateNotOnDevice);
  const markPhrase = $derived(mark.kind === 'finished' ? strings.markFinished
    : mark.kind === 'progress' ? strings.markRead(spokenPercent(mark.fraction)) : null);

  function startLongPress() {
    if (availability) return;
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
    oncontextmenu={event => { event.preventDefault(); if (!availability) onmenu(true); }}
    onpointerdown={startLongPress} onpointerup={cancelLongPress} onpointerleave={cancelLongPress} onpointercancel={cancelLongPress}
    {disabled}>
    <!-- The slot keeps the bar's 9 px under every cover, so titles stay aligned across a row. -->
    <i class="cover-slot">
      <BookCover title={entry.title} author={entry.author} language={entry.language} src={coverUrl} />
      {#if mark.kind === 'progress'}
        <i class="read-bar" aria-hidden="true"><i style:width={mark.fraction * 100 + '%'}></i></i>
      {:else if mark.kind === 'finished'}
        <i class="read-disc" aria-hidden="true"><Icon name="check" /></i>
      {/if}
      <!-- The signifier in the cover's trailing corner; the whole cover stays the target. -->
      {#if availability === 'not-on-device'}
        <!-- CANON GAP: bible §6.6 draws this disc's edge in page.rule, under the 3:1 that spec
             NFR-08 requires; page.ink-muted (§5) is used. The bundled cloud is the sync icon. -->
        <i class="cloud-disc" class:downloading={downloading !== null} aria-hidden="true">
          {#if download?.kind === 'failed'}
            <i class="download-failed">!</i>
          {:else}
            <Icon name="sync" />
            {#if downloading}<i class="download-percent">{percent === null ? '…' : strings.downloadPercent(percent)}</i>{/if}
          {/if}
        </i>
        <!-- Outside the disc, which it surrounds; E-ink hides it for the percentage. -->
        {#if downloading}
          <svg class="download-ring" viewBox="0 0 32 32" aria-hidden="true">
            <circle class="ring-track" cx="16" cy="16" r="15" />
            {#if percent !== null}
              <circle class="ring-fill" cx="16" cy="16" r="15" pathLength="100" stroke-dasharray={percent + ' 100'} />
            {/if}
          </svg>
        {/if}
      {:else if availability === 'unsupported'}
        <i class="unsupported-label" aria-hidden="true">{strings.unsupportedLabel}</i>
      {/if}
    </i>
    <strong id={availability ? undefined : 'book-title-' + entry.id} lang={language}>{entry.title}</strong>{#if caption === null}<span lang={language}>{entry.author}</span>{:else if caption}<span>{caption}</span>{/if}
    {#if markPhrase}<i class="visually-hidden">{markPhrase}</i>{/if}
    {#if statePhrase}<i class="visually-hidden">{statePhrase}</i>{/if}
  </button>
  <!-- Named by its visible text and described by the book's title, so the title names only the cover. -->
  {#if !availability}
    <button class="reveal book-actions" aria-expanded={menuOpen} aria-describedby={'book-title-' + entry.id} onclick={() => onmenu(!menuOpen)}>Book actions</button>
  {/if}
  {#if menuOpen && !availability}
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
