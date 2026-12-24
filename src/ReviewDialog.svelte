<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * The shared review dialog of bible §6.7: modal and titled, for a decision the reader takes
   * on facts. It opens when mounted; its owner removes it in `ondismiss` and then restores the
   * focus. Escape closes only this layer (bible §9.3) and the dismissal happens once. While the
   * review is pending the dismissal is held: Escape, the native cancel and the close do nothing.
   */
  let { title, pending = false, status = null, ondismiss, children }: {
    title: string;
    /** While true the dismissal is held: the dialog cannot be closed and the review cannot be repeated. */
    pending?: boolean;
    /** A message inside the dialog, read politely. */
    status?: string | null;
    /** Called once, when the dialog is dismissed. */
    ondismiss: () => void;
    /** The review content. It receives the function that dismisses the dialog. */
    children: Snippet<[dismiss: () => void]>;
  } = $props();

  const titleId = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let dismissed = false;

  // Modal, so everything behind is inert and Tab cannot reach it.
  $effect(() => { dialog?.showModal(); });

  // The control that started the review is disabled by it, and the engine then drops the focus to the page at its next
  // frame; Escape would reach the layers behind instead of this dialog. The dialog takes the focus first, in the same
  // update that disabled the control, so the hold does not depend on frame timing. The owner moves the focus on when
  // the review settles.
  $effect(() => {
    if (!pending || !dialog) return;
    const held = document.activeElement;
    if (!dialog.contains(held) || (held instanceof HTMLButtonElement && held.disabled)) dialog.focus();
  });

  /** Escape is this layer's: the layers behind must not act on it too (bible §9.3). */
  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (pending) event.preventDefault();
  }

  /** The native close request (Escape, or a platform back gesture) is held while pending. */
  function nativeCancel(event: Event) {
    if (pending) event.preventDefault();
  }

  /** The dialog is gone: the owner removes it and restores the focus. It happens once. */
  function dialogClosed() {
    if (dismissed) return;
    dismissed = true;
    ondismiss();
  }

  /** The way out for the content: the same single dismissal as Escape. */
  function dismiss() {
    if (dismissed || pending) return;
    dismissed = true;
    dialog?.close();
    ondismiss();
  }
</script>

<!-- The Dialog of bible §6.7: modal and titled, with the message inside it. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="review-dialog" bind:this={dialog} aria-labelledby={titleId} tabindex="-1" onclose={dialogClosed} oncancel={nativeCancel} {onkeydown}>
  <h2 id={titleId}>{title}</h2>
  {#if status}
    <p class="review-status" role="status">{status}</p>
  {/if}
  {@render children(dismiss)}
</dialog>
