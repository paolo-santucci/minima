<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import BookCover from './BookCover.svelte';
  import Icon from './Icon.svelte';
  import type { ReadingMark } from './lib/reading-marks';
  import type { CloudCardState } from './lib/sync/cloud-download';
  import type { LibraryStrings } from './lib/strings';
  import { spokenPercent } from './lib/reading-marks';

  /**
   * One library book: the opening control and the gestures that ask for its actions (bible §6.6).
   * The card owns no menu: the application renders the one book-actions sheet and decides what
   * it shows, so a local and a cloud card behave alike.
   */
  let {
    entry,
    availability,
    download,
    coverUrl,
    caption,
    mark,
    strings,
    disabled,
    actionsOpen,
    onactions,
    onopen,
    element = $bindable(),
  }: {
    /** `id` is the shelf key; `author` is the line under the title. */
    entry: { id: string; title: string; author: string; language?: string | null };
    /** Why the book cannot be read from this device; absent for one that is here. Such a card is never disabled. */
    availability?: 'not-on-device';
    /** The tapped download of a book that is not on this device; its value, never motion, changes. */
    download?: CloudCardState;
    coverUrl: string | undefined;
    /** Null in the grid, which shows the author; a folder's caption replaces it, empty when unknown. */
    caption: string | null;
    /** Reading progress or finished (bible §6.6); drawn on the cover and said in its name, never as a number. */
    mark: ReadingMark;
    strings: LibraryStrings;
    disabled: boolean;
    /** This book's actions sheet is open: the expanded state of the trigger. */
    actionsOpen: boolean;
    /**
     * A long press, the context-menu gesture, the menu key or the Actions button asks for this
     * book's actions. Several gestures may report one request, so the application's answer must
     * be idempotent. `trigger` is the control that asked, where the focus returns.
     */
    onactions: (trigger: HTMLElement) => void;
    onopen: () => void;
    /** The cover button, so the application can return the focus to this book. */
    element?: HTMLElement;
  } = $props();

  /** How long a press must hold to ask for the actions (bible §6.6). */
  const LONG_PRESS_MS = 500;
  /** Movement, in CSS px, past which a press is a scroll or a drag and no longer a long press. */
  const MOVE_SLOP = 10;
  type Gesture<E extends Event> = E & { currentTarget: HTMLElement };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressStart = { x: 0, y: 0 };
  /** A primary press is down; a context-menu event during it comes from that press, not from the keyboard. */
  let pressed = false;
  /** Set when the actions were asked for by the press, so its release does not also open the book. */
  let longPressed = false;
  const language = $derived(entry.language ?? undefined);
  const downloading = $derived(download?.kind === 'downloading' ? download : null);
  /** Whole percent received; null while the total is unknown (EC-34). The epsilon absorbs 0.29 * 100. */
  const percent = $derived(downloading === null || downloading.fraction === null ? null
    : Math.floor(downloading.fraction * 100 + 1e-9));
  const statePhrase = $derived(availability !== 'not-on-device' ? null
    : downloading ? strings.stateDownloading(percent)
    : download?.kind === 'failed' ? strings.stateDownloadFailed
    : strings.stateNotOnDevice);
  const markPhrase = $derived(mark.kind === 'finished' ? strings.markFinished
    : mark.kind === 'progress' ? strings.markRead(spokenPercent(mark.fraction)) : null);

  function startLongPress(event: Gesture<PointerEvent>) {
    if (event.button !== 0) return;
    // A release swallowed by the sheet must not carry over to this gesture.
    longPressed = false;
    pressed = true;
    pressStart = { x: event.clientX, y: event.clientY };
    const trigger = event.currentTarget;
    clearTimeout(timer);
    timer = setTimeout(() => { longPressed = true; onactions(trigger); }, LONG_PRESS_MS);
  }
  /** A press that drifts past the slop is a scroll: it asks for nothing. */
  function movePress(event: PointerEvent) {
    if (Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > MOVE_SLOP) cancelLongPress();
  }
  function cancelLongPress() { clearTimeout(timer); }
  function endPress() { pressed = false; cancelLongPress(); }
  $effect(() => cancelLongPress);

  function openFromContextMenu(event: Gesture<MouseEvent>) {
    event.preventDefault();
    cancelLongPress();
    // On touch the long press raises this event too; its release must still open nothing.
    longPressed = pressed;
    onactions(event.currentTarget);
  }
  /** The menu key and Shift+F10, which not every platform turns into a context-menu event. */
  function onKeydown(event: Gesture<KeyboardEvent>) {
    longPressed = false;
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    onactions(event.currentTarget);
  }
  function onBookClick() {
    if (longPressed) { longPressed = false; return; }
    onopen();
  }
</script>

<li class="library-row">
  <!-- Book actions open on a long press, right-click or the menu key (bible §6.6); keyboards
       and screen readers reach them through the focus-only Actions button. A tap only opens. -->
  <button class="book" bind:this={element}
    onclick={onBookClick} oncontextmenu={openFromContextMenu} onkeydown={onKeydown}
    onpointerdown={startLongPress} onpointermove={movePress} onpointerup={endPress}
    onpointerleave={endPress} onpointercancel={endPress}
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
        <!-- The 28 px disc (bible §6.6) draws its 1 px page.ink-muted edge in CSS; the cloud is the sync icon. -->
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
      {/if}
    </i>
    <strong id={'book-title-' + entry.id} lang={language}>{entry.title}</strong>{#if caption === null}<span lang={language}>{entry.author}</span>{:else if caption}<span>{caption}</span>{/if}
    {#if markPhrase}<i class="visually-hidden">{markPhrase}</i>{/if}
    {#if statePhrase}<i class="visually-hidden">{statePhrase}</i>{/if}
  </button>
  <!-- Named by its visible text and described by the book's title, so the title names only the cover. -->
  <button class="reveal book-actions" aria-haspopup="dialog" aria-expanded={actionsOpen} aria-describedby={'book-title-' + entry.id}
    onclick={event => onactions(event.currentTarget)}>{strings.bookActions}</button>
</li>
