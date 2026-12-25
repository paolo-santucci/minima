<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Sheet from './Sheet.svelte';
  import type { GroupBy, LibraryView, SortBy } from './lib/library-view';
  import type { LibraryStrings } from './lib/strings';

  /** Grouping and sorting (bible §6.6): each choice is reported at once, with no apply step. */
  let { view, strings, anchor, onchange, onclose, notices }: {
    view: LibraryView;
    strings: LibraryStrings;
    /** The View button, which the card hangs under on a wide window. */
    anchor: HTMLElement | undefined;
    /** Called per changed choice; choosing the selected value again raises no change event. */
    onchange: (next: LibraryView) => void;
    onclose: () => void;
    /** The application's notices, which the modal sheet would otherwise make inert. */
    notices: Snippet;
  } = $props();

  const groupings = $derived<[GroupBy, string][]>([['author', strings.author], ['year', strings.publicationYear], ['title', strings.title]]);
  const sorts = $derived<[SortBy, string][]>([['published', strings.publicationDate], ['author', strings.author], ['title', strings.title]]);
</script>

<Sheet title={strings.view} closeLabel={strings.close} {onclose} {anchor} lightDismiss>
  <fieldset class="choices">
    <legend>{strings.groupBy}</legend>
    {#each groupings as [value, label] (value)}
      <label><input type="radio" name="library-group-by" checked={view.groupBy === value} onchange={() => onchange({ ...view, groupBy: value })} /> {label}</label>
    {/each}
  </fieldset>
  <fieldset class="choices">
    <legend>{strings.sortBy}</legend>
    {#each sorts as [value, label] (value)}
      <label><input type="radio" name="library-sort-by" checked={view.sortBy === value} onchange={() => onchange({ ...view, sortBy: value })} /> {label}</label>
    {/each}
  </fieldset>
  <!-- CANON GAP: bible §6.6 names an Ascending · Descending switch but no visible group label;
       the legend is for screen readers only. -->
  <fieldset class="direction">
    <legend class="visually-hidden">{strings.order}</legend>
    {#each [[false, strings.ascending], [true, strings.descending]] as const as [value, label] (label)}
      <label><input type="radio" name="library-order" checked={view.descending === value} onchange={() => onchange({ ...view, descending: value })} />{label}</label>
    {/each}
  </fieldset>
  {@render notices()}
</Sheet>
