<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The book map (bible §6.3): contents and highlights on one full-screen rail.
     Paper and Night scroll; E-ink pages the list so a page always ends on a
     whole row (§8.2). The rail is decoration: screen readers get a plain list
     of chapters and highlights, with the current chapter marked aria-current. -->
<script lang="ts">
  import { tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from './Icon.svelte';
  import { bookMapRows, mapPages, mapSummary, type MapFilter } from './lib/book-map';
  import type { Highlight, TocItem } from './lib/model';
  import { PressActions } from './lib/press-actions';
  import type { AnnotationStrings } from './lib/strings';
  import { readerStrings } from './lib/reader-strings';

  interface Props {
    title: string;
    author: string;
    toc: TocItem[];
    highlights: Highlight[];
    /** Each chapter's first words by href; empty until they are read. */
    openings: ReadonlyMap<string, string>;
    strings: AnnotationStrings;
    filter: MapFilter;
    currentHref: string | null;
    fraction: number;
    /** Shown under the current chapter, after "You are here": the short form, `12 min left`; empty when unknown. */
    remaining: string;
    activeCfi: string | null;
    paged: boolean;
    onfilter: (filter: MapFilter) => void;
    ongo: (target: string) => void;
    /** A long press, the context menu, the menu key or the focus-only button asks for a card's actions. */
    onactions: (item: Highlight) => void;
    onclose: () => void;
    /** Opens the export sheet over the map (bible §6.3). */
    onexport: () => void;
    /** Another layer (the export sheet) is on top of the map: it is inert until that closes. */
    covered?: boolean;
    /** `motion.controls` fade-out in ms (bible §7); 0 in E-ink and under reduced motion. */
    fadeOut?: number;
  }
  let { title, author, toc, highlights, openings, strings, filter, currentHref, fraction, remaining, activeCfi, paged,
    onfilter, ongo, onactions, onclose, onexport, covered = false, fadeOut = 0 }: Props = $props();

  const FILTERS: readonly MapFilter[] = ['everything', 'chapters', 'highlights'];
  const rows = $derived(bookMapRows(toc, highlights, currentHref, filter, openings));
  const summary = $derived(mapSummary(toc, currentHref, fraction, highlights.length));
  /** The row the map opens on: the active highlight, else the current chapter. */
  const anchor = $derived(Math.max(0, rows.findIndex(row => row.kind === 'highlight'
    ? row.highlight.cfi === activeCfi : activeCfi === null && row.state === 'current')));

  /** The card a press started on; one press is followed at a time. */
  const press = new PressActions(trigger => {
    const item = highlights.find(({ id }) => id === trigger.closest<HTMLElement>('[data-id]')?.dataset.id);
    if (item) onactions(item);
  });
  $effect(() => () => press.cancel());

  let element = $state<HTMLElement>();
  /**
   * The control that opened the map is gone once the map covers the bar, so the focus moves to the
   * map itself, which is named by its label; the next Tab reaches Close (bible §6.3, §9.3). The owner
   * returns it to the opener when the map closes.
   */
  $effect(() => { element?.focus({ preventScroll: true }); });
  let list = $state<HTMLOListElement>();
  let starts = $state([0]);
  let page = $state(0);
  /** The first row of the page the reader turned to. Null until a turn: the pages then follow the anchor. */
  let turnedTo: string | null = null;
  /** While true every row is drawn, so the e-ink pages can be measured from real heights. */
  let measuring = $state(true);
  const first = $derived(paged ? starts[page] ?? 0 : 0);
  const end = $derived(paged ? starts[page + 1] ?? rows.length : rows.length);

  /** Turns the E-ink list by a page, for the volume keys (bible §8.2); past either end nothing moves. */
  export function turnPage(direction: 1 | -1): void {
    if (!paged) return;
    page = Math.min(starts.length - 1, Math.max(0, page + direction));
    turnedTo = rows[starts[page]]?.key ?? null;
  }

  function choose(next: MapFilter) {
    turnedTo = null;
    onfilter(next);
  }

  /** The row that must be on the page shown: a new measure, as when the openings arrive, does not undo a turn. */
  function rowToShow(): number {
    const turned = rows.findIndex(row => row.key === turnedTo);
    return turned === -1 ? anchor : turned;
  }

  async function measure() {
    measuring = true;
    await tick();
    if (!list) return;
    const heights = Array.from(list.children, child => (child as HTMLElement).offsetHeight);
    starts = mapPages(heights, list.clientHeight);
    const row = rowToShow();
    // The page holding a row is the last one starting at or before it.
    page = Math.max(0, starts.filter(start => start <= row).length - 1);
    measuring = false;
  }
  /** Re-measures when the rows, the layout or the window change; scroll layouts show the anchor instead. */
  $effect(() => {
    void rows; void paged;
    if (!paged) {
      measuring = false; starts = [0]; page = 0;
      void tick().then(() => list?.children[anchor]?.scrollIntoView({ block: 'center' }));
      return;
    }
    void measure();
    const resize = () => { void measure(); };
    addEventListener('resize', resize);
    return () => removeEventListener('resize', resize);
  });
</script>

<aside class="book-map" class:paged inert={covered} tabindex="-1" bind:this={element} aria-label={filter === 'highlights' ? readerStrings.highlights : readerStrings.contents} out:fade|global={{ duration: fadeOut, easing: cubicOut }}>
  <header>
    <button class="icon-button leading" aria-label={readerStrings.close} onclick={onclose}><Icon name="close" /></button>
    <h2>{title}</h2>
    {#if author}<p class="author">{author}</p>{/if}
    <p class="summary">{summary}</p>
    <!-- Export acts on the whole book, so it sits opposite Close in the map's header (bible §6.3). -->
    <button class="icon-button trailing" aria-label={readerStrings.exportBook} onclick={onexport}><Icon name="export" /></button>
  </header>
  <div class="filters" role="group" aria-label={readerStrings.show}>
    {#each FILTERS as item (item)}
      <button aria-pressed={filter === item} onclick={() => choose(item)}>{readerStrings.mapFilter[item]}</button>
    {/each}
  </div>
  <ol class="rail" bind:this={list}>
    {#each rows as row, index (row.key)}
      <li class={row.kind === 'chapter' ? 'chapter ' + row.state : row.state === 'read' ? 'quote-row read' : 'quote-row'} hidden={!measuring && (index < first || index >= end)}>
        {#if row.kind === 'chapter'}
          <span class="node" aria-hidden="true"></span>
          {#if row.href !== null}
            {@const href = row.href}
            <button class="toc" style:padding-left={row.depth + 'rem'} aria-current={row.state === 'current' ? 'location' : undefined} onclick={() => ongo(href)}>{row.label}</button>
          {:else}
            <p class="toc">{row.label}</p>
          {/if}
          {#if row.opening}<p class="opening">{row.opening}</p>{/if}
          {#if row.state === 'current'}<p class="here">{readerStrings.youAreHere}{remaining ? ' · ' + remaining : ''}</p>{/if}
        {:else}
          {@const item = row.highlight}
          <span class="node" aria-hidden="true">“</span>
          <section class="highlight" data-id={item.id} class:active={activeCfi === item.cfi}>
            <!-- The whole card is the target: a tap goes to the passage, a long press opens the actions. -->
            <button class="quote" id={'quote-' + item.id} {...press.handlers} onclick={() => { if (press.click()) ongo(item.cfi); }}>
              <span class="passage">{item.text}</span>
              {#if item.note.trim()}<span class="note">{item.note}</span>{/if}
            </button>
            <button class="reveal" aria-haspopup="dialog" aria-describedby={'quote-' + item.id} onclick={() => onactions(item)}>{strings.highlightActions}</button>
          </section>
        {/if}
      </li>
    {:else}
      <li class="empty">{filter === 'highlights' ? readerStrings.noHighlights : readerStrings.noContents}</li>
    {/each}
  </ol>
  <!-- Always drawn in E-ink, so the list's measured height already leaves room for it. -->
  {#if paged}
    <nav class="pager" aria-label={readerStrings.mapPages}>
      <!-- A button that can't be used is hidden with its space kept, never dimmed (bible §8.2). -->
      <button aria-label={readerStrings.previousMapPage} style:visibility={page === 0 ? 'hidden' : 'visible'} onclick={() => turnPage(-1)}>‹</button>
      <span>{readerStrings.pageOf(page + 1, starts.length)}</span>
      <button aria-label={readerStrings.nextMapPage} style:visibility={page === starts.length - 1 ? 'hidden' : 'visible'} onclick={() => turnPage(1)}>›</button>
    </nav>
  {/if}
</aside>
