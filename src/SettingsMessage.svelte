<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  /** What stands under a settings field: its muted hint and, when the value is refused, the problem (bible §6.8). */
  let { id, hint = '', error = '' }: {
    /** The field's id: the field is described by `{id}-hint {id}-error`. */
    id: string;
    hint?: string;
    error?: string;
  } = $props();
</script>

{#if hint}<p class="settings-note" id="{id}-hint">{hint}</p>{/if}
{#if error}<p class="settings-failure" role="alert" id="{id}-error">{error}</p>{/if}
