<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import { strings as libraryStrings, type AnnotationStrings } from './lib/strings';

  /**
   * The actions of one highlight on the book map (bible §6.3), in the shared sheet: the same two
   * the selection bar offers beside the passage. The application decides what each one does.
   */
  let { hasNote, strings, onnote, ondelete, onclose }: {
    /** The highlight has a note, so the first row edits it instead of adding one. */
    hasNote: boolean;
    strings: AnnotationStrings;
    onnote: () => void;
    ondelete: () => void;
    onclose: () => void;
  } = $props();
</script>

<Sheet title={strings.highlight} closeLabel={libraryStrings.close} compact lightDismiss {onclose}>
  <div class="sheet-rows" role="group" aria-label={strings.highlightActions}>
    <button class="sheet-row" onclick={onnote}><Icon name="note" />{hasNote ? strings.editNote : strings.addNote}</button>
    <button class="sheet-row danger" onclick={ondelete}><Icon name="trash" />{strings.deleteHighlight}</button>
  </div>
</Sheet>
