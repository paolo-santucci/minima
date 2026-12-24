<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  /**
   * The Dialog of bible §6.7: modal and titled, for a decision that cannot be undone. It opens
   * when mounted; its owner removes it in `oncancel` or `onconfirm` and then restores the
   * focus. Cancel and Escape both end in the native `close` event. While the action is pending
   * the dialog holds: Escape, the native cancel, the close and a repeat confirm do nothing.
   */
  let { title, body, cancelLabel, confirmLabel, tone = 'danger', pending = false, oncancel, onconfirm }: {
    title: string;
    body: string;
    cancelLabel: string;
    /** Names the result of the destructive action. */
    confirmLabel: string;
    /** `danger` for a destructive action, `primary` for a confirmation that changes nothing. */
    tone?: 'danger' | 'primary';
    /** While true the dialog holds: it cannot be closed and the action cannot be repeated. */
    pending?: boolean;
    oncancel: () => void;
    onconfirm: () => void;
  } = $props();

  const id = $props.id();
  let dialog = $state<HTMLDialogElement>();

  // Modal, so everything behind is inert; the first button, Cancel, takes the focus.
  $effect(() => { dialog?.showModal(); });

  /** Escape is this layer's: the folder and window listeners behind must not act on it (bible §9.3). */
  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (pending) event.preventDefault();
  }

  /** The native close request is held while the action is pending. */
  function nativeCancel(event: Event) {
    if (pending) event.preventDefault();
  }

  /** The dialog is gone: the owner removes it and restores the focus. */
  function dialogClosed() {
    oncancel();
  }

  function cancel() {
    if (pending) return;
    dialog?.close();
  }

  function confirm() {
    if (pending) return;
    onconfirm();
  }
</script>

<!-- The Dialog of bible §6.7: modal and titled, Cancel always present and first, and the
     confirming verb in chrome.danger. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog class="confirm-dialog" bind:this={dialog} aria-labelledby={id + '-title'} aria-describedby={id + '-body'} onclose={dialogClosed} oncancel={nativeCancel} {onkeydown}>
  <h2 id={id + '-title'}>{title}</h2>
  <p id={id + '-body'}>{body}</p>
  <div class="confirm-actions">
    <button class="confirm-cancel" aria-disabled={pending ? 'true' : undefined} onclick={cancel}>{cancelLabel}</button>
    <button class="filled-button" class:confirm-destructive={tone === 'danger'} aria-disabled={pending ? 'true' : undefined} onclick={confirm}>{confirmLabel}</button>
  </div>
</dialog>
