<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import SettingsMessage from './SettingsMessage.svelte';
  import Sheet from './Sheet.svelte';
  import { editOf, fieldsOf, type EditableBook, type MetadataChanges, type MetadataField, type MetadataProblem } from './lib/metadata-edit';
  import type { LibraryStrings } from './lib/strings';

  /**
   * The form that edits a book's metadata (LIB-021, bible §6.6), in the shared sheet. Nothing is
   * written before Save; closing it any other way discards what was typed.
   */
  let { book, strings, onsave, onclose, notices }: {
    /** The book as it was when the form opened; the form is mounted once per book. */
    book: EditableBook;
    strings: LibraryStrings;
    /** Writes what changed and closes the form; returns the sentence to show when it could not. */
    onsave: (changes: MetadataChanges) => Promise<string | null>;
    onclose: () => void;
    /** The application's notices, which the modal sheet would otherwise make inert. */
    notices: Snippet;
  } = $props();

  const FIELDS: readonly MetadataField[] = ['title', 'authors', 'year', 'series', 'number'];
  const KEYBOARDS: Partial<Record<MetadataField, 'numeric' | 'decimal'>> = { year: 'numeric', number: 'decimal' };

  const id = $props.id();
  const shown = untrack(() => fieldsOf(book, strings.decimalSeparator));
  let typed = $state({ ...shown });
  let problems = $state<Partial<Record<MetadataField, MetadataProblem>>>({});
  let failure = $state<string | null>(null);
  let saving = $state(false);
  let form = $state<HTMLFormElement>();

  /** A number is a place in a series, so it has no meaning without one. */
  const numberless = $derived(!typed.series.trim());
  const hints = $derived<Partial<Record<MetadataField, string>>>({
    authors: strings.editAuthorsHint, number: numberless ? strings.editNumberNeedsSeries : strings.editNumberHint,
  });

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (saving) return;
    failure = null;
    const edit = editOf(shown, typed);
    problems = edit.kind === 'invalid' ? edit.problems : {};
    if (edit.kind === 'invalid') {
      await tick();
      form?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    try { failure = await onsave(edit.changes); }
    finally { saving = false; }
  }
</script>

<Sheet title={strings.editHeading} subtitle={book.title} closeLabel={strings.close} {onclose}>
  <form class="settings-form" novalidate bind:this={form} onsubmit={save}>
    {#each FIELDS as field (field)}
      {@const problem = problems[field]}
      <div class="settings-field">
        <label for="{id}-{field}">{strings.editFields[field]}</label>
        <input id="{id}-{field}" type="text" autocomplete="off" inputmode={KEYBOARDS[field]} bind:value={typed[field]}
          disabled={field === 'number' && numberless} aria-invalid={!!problem} aria-describedby="{id}-{field}-hint {id}-{field}-error"
          oninput={() => { delete problems[field]; }} />
        <SettingsMessage id="{id}-{field}" hint={hints[field]} error={problem && strings.editProblems[problem]} />
      </div>
    {/each}
    {#if failure}<p class="settings-failure" role="alert">{failure}</p>{/if}
    <button class="filled-button" type="submit" disabled={saving}>{strings.editSave}</button>
  </form>
  {@render notices()}
</Sheet>
