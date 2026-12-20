<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  /**
   * The Dialog of bible §6.7: modal and titled, for a decision that cannot be undone. It opens
   * when mounted; its owner removes it in `oncancel` or `onconfirm` and then restores the
   * focus. Cancel and Escape both end in the native `close` event.
   */
  let { title, body, cancelLabel, confirmLabel, oncancel, onconfirm }: {
    title: string;
    body: string;
    cancelLabel: string;
    /** Names the result of the destructive action. */
    confirmLabel: string;
    oncancel: () => void;
    onconfirm: () => void;
  } = $props();

  const id = $props.id();
  let dialog = $state<HTMLDialogElement>();

  // Modal, so everything behind is inert; the first button, Cancel, takes the focus.
  $effect(() => { dialog?.showModal(); });

  /** Escape is this layer's: the folder and window listeners behind must not act on it (bible §9.3). */
  function onkeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') event.stopPropagation();
  }
</script>

<!-- CANON GAP: bible §6.7 sets no dialog anatomy; surface, spacing and the button pair follow
     the confirm-clear mockups, with the card tokens of §5. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="confirm-dialog" bind:this={dialog} aria-labelledby={id + '-title'} aria-describedby={id + '-body'} onclose={oncancel} {onkeydown}>
  <h2 id={id + '-title'}>{title}</h2>
  <p id={id + '-body'}>{body}</p>
  <div class="confirm-actions">
    <button class="confirm-cancel" onclick={() => dialog?.close()}>{cancelLabel}</button>
    <button class="filled-button confirm-destructive" onclick={onconfirm}>{confirmLabel}</button>
  </div>
</dialog>
