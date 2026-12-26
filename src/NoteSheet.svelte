<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { untrack } from 'svelte';
  import Sheet from './Sheet.svelte';
  import type { CardAnchor } from './lib/anchored-card';
  import { strings as libraryStrings, type AnnotationStrings } from './lib/strings';

  /**
   * The note sheet of bible §6.4: a compact Sheet with a labelled textarea and `Done`, on a wide
   * window a card under the passage. It edits a
   * local draft and reports it through `onsave`: the first unsaved change schedules a save 500 ms
   * later that carries the newest draft (a trailing throttle, so continuous typing saves at most
   * twice a second). `flush()` saves now. Done, Escape, the close icon and a tap on the backdrop all
   * flush and then call `onclose`; the owner flushes too for Back and when the book closes.
   * The text is passed on as typed: normalizing a whitespace-only note is `saveNote`'s job (FR-17).
   */
  let { note, strings, anchor, onsave, onclose }: {
    note: string;
    strings: AnnotationStrings;
    /** The passage, or its card on the book map, which the card hangs under on a wide window. */
    anchor?: CardAnchor;
    onsave: (note: string) => void;
    onclose: () => void;
  } = $props();

  /** The journal's note cap in UTF-16 code units: no edit can make an operation invalid. */
  const NOTE_MAX = 200000;
  const SAVE_INTERVAL_MS = 500;

  const fieldId = $props.id();
  let sheet = $state<ReturnType<typeof Sheet>>();
  // The draft starts from the note at open; later prop changes must not overwrite typing.
  let draft = $state(untrack(() => note));
  let lastSaved = untrack(() => note);
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** Saves the draft now if it differs from the last save. Idempotent; clears the pending timer. */
  export function flush(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (draft === lastSaved) return;
    lastSaved = draft;
    onsave(draft);
  }

  /** Follows the passage after the page was laid out again or scrolled. */
  export function reposition(): void { sheet?.place(); }

  function oninput() {
    if (timer === null) timer = setTimeout(flush, SAVE_INTERVAL_MS);
  }

  /** Every way out ends here, so none of them can drop a draft. */
  function close() {
    flush();
    onclose();
  }

  // Teardown: a final flush, then the timer is gone for good.
  $effect(() => () => flush());
</script>

<Sheet bind:this={sheet} title={strings.noteTitle} closeLabel={libraryStrings.close} compact lightDismiss {anchor} align="start" onclose={close}>
  <label class="visually-hidden" for={fieldId}>{strings.noteLabel}</label>
  <!-- svelte-ignore a11y_autofocus -->
  <textarea id={fieldId} class="note-field" maxlength={NOTE_MAX} bind:value={draft} {oninput} autofocus></textarea>
  <div class="note-actions">
    <button class="text-button" onclick={close}>{strings.done}</button>
  </div>
</Sheet>

<style>
  /* Tokens only (bible §4, §5.1): the field takes the global textarea edge (1 px page.ink-muted, 3:1 against the card); E-ink swaps the edge for the black one. */
  .note-field { box-sizing: border-box; display: block; width: 100%; min-height: 6rem; margin-top: .5rem; padding: .5rem; resize: vertical; line-height: 1.5; background: transparent; border-radius: var(--radius-control); }
  :global(main[data-appearance="eink"]) .note-field { border: var(--page-edge); }
  .note-actions { display: flex; justify-content: flex-end; padding-top: .5rem; }
</style>
