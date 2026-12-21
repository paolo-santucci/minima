<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import BookCover from './BookCover.svelte';
  import Icon from './Icon.svelte';
  import type { GroupBy, LibraryBook, LibraryGroup } from './lib/library-view';
  import type { ShelfEntry, ShelfKey } from './lib/shelf';
  import type { LibraryStrings } from './lib/strings';

  /** The library grid: the counted heading and one headed list of covers per group (bible §6.6). */
  let {
    groups,
    groupBy,
    count,
    unread,
    entries,
    strings,
    book,
    onview,
    viewDisabled,
    viewButton = $bindable(),
    coverUrls,
    onfolder,
    folderDisabled,
    folderCards,
  }: {
    groups: LibraryGroup[];
    /** Names the unlabelled group and tells whether a heading is an author's name. */
    groupBy: GroupBy;
    /** Books, not cards. */
    count: number;
    /** Found files whose title is not read yet; no line at zero. */
    unread: number;
    /** The shelf entry of every arranged book, by shelf key. */
    entries: ReadonlyMap<ShelfKey, ShelfEntry>;
    strings: LibraryStrings;
    /** Renders one card as a list item. */
    book: Snippet<[entry: ShelfEntry, caption: string | null]>;
    /** Asks for the View sheet, which the application owns. */
    onview: () => void;
    /** True while a decision is pending under the shelf, so the sheet never hides it. */
    viewDisabled: boolean;
    /** So the application can return the focus here when the sheet closes. */
    viewButton?: HTMLButtonElement;
    /** Cover images by shelf key; a folder shows its first book's. */
    coverUrls: Readonly<Record<string, string | null | undefined>>;
    /** Asks for the folder of this series key, which the application owns. */
    onfolder: (key: string) => void;
    /** True while a folder's books could not be opened either. */
    folderDisabled: boolean;
    /** Filled with the folder cards by series key, so the application can return the focus to one. */
    folderCards: Map<string, HTMLButtonElement>;
  } = $props();

  /** A book's language is known only when it is on this device. */
  function languageOf(key: ShelfKey): string | undefined {
    const listed = entries.get(key);
    return listed?.origin === 'local' ? listed.entry.language ?? undefined : undefined;
  }

  const sections = $derived.by(() => {
    const seen = new Map<string, number>();
    return groups.map(group => {
      const lead: LibraryBook = group.cards[0].kind === 'series' ? group.cards[0].books[0] : group.cards[0].book;
      const unknown = groupBy === 'year' ? strings.unknownYear : strings.unknownAuthor;
      // Two sort names can share one displayed name, so a repeated label is numbered in the key.
      const name = group.label ?? '';
      const repeat = seen.get(name) ?? 0;
      seen.set(name, repeat + 1);
      return {
        key: repeat + ':' + name,
        heading: group.label ?? unknown,
        // An author's name is shown in the book's language (bible §10).
        language: groupBy === 'author' && group.label !== null ? languageOf(lead.id) : undefined,
        cards: group.cards,
      };
    });
  });
</script>

<!-- The list is named "Library"; the count is for sighted readers. -->
<div class="shelf-header">
  <div class="shelf-title">
    <p class="shelf-heading" aria-hidden="true">{strings.libraryHeading(count)}</p>
    {#if unread > 0}<p class="catalogue-line">{strings.stillToCatalogue(unread)}</p>{/if}
  </div>
  <button class="view-button" bind:this={viewButton} onclick={onview} disabled={viewDisabled}><Icon name="view" />{strings.view}</button>
</div>
<ul class="shelf" aria-label="Library">
  {#each sections as section, index (section.key)}
    <li class="library-group">
      <h2 id={'library-group-' + index} lang={section.language}>{section.heading}</h2>
      <ul aria-labelledby={'library-group-' + index}>
        {#each section.cards as card (card.kind === 'series' ? 'series:' + card.key : card.book.id)}
          {#if card.kind === 'series'}
            {@const first = entries.get(card.books[0].id)?.book}
            {@const language = languageOf(card.books[0].id)}
            <!-- CANON GAP: bible §6.6 gives no offset for the two frames; 4 px each, from the
                 library-grouped mockups. No long press and no actions on a folder. -->
            <li class="library-row">
              <button class="book series-card" aria-label={card.name + ', ' + strings.books(card.books.length)}
                bind:this={() => folderCards.get(card.key), element => { if (element) folderCards.set(card.key, element); }}
                onclick={() => onfolder(card.key)} oncontextmenu={event => event.preventDefault()} disabled={folderDisabled}>
                <!-- A folder shows no progress (bible §6.6); the slot only keeps its title level. -->
                <i class="cover-slot">
                  <i class="folder-stack" aria-hidden="true">
                    <i class="folder-frame"></i><i class="folder-frame"></i>
                    <BookCover title={first?.title ?? card.name} author={first?.authors[0]?.name ?? ''} {language} src={coverUrls[card.books[0].id]} />
                  </i>
                </i>
                <strong lang={language}>{card.name}</strong><span>{strings.books(card.books.length)}</span>
              </button>
            </li>
          {:else}
            {@const entry = entries.get(card.book.id)}
            {#if entry}{@render book(entry, null)}{/if}
          {/if}
        {/each}
      </ul>
    </li>
  {/each}
</ul>
