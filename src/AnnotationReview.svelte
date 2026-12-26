<!-- SPDX-License-Identifier: MPL-2.0 -->

<!-- The highlight review (bible §6.7, review anatomy): a modal ReviewDialog that shows every
     alternative as a radio row, preselects none and changes nothing until the reader confirms. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import ReviewDialog from './ReviewDialog.svelte';
  import { strings } from './lib/strings';
  import { ANNOTATION_PROVENANCE_LABEL } from './lib/sync/annotation-review';
  import {
    reasonMessage,
    type AnnotationReview,
    type Outcome,
  } from './lib/sync/materialization-contract';
  import type { Highlight } from './lib/model';
  import { syncStrings } from './lib/sync/sync-strings';

  let {
    load,
    confirm,
    cancel,
    resolved,
    disabled = false,
  }: {
    load: () => Promise<AnnotationReview | Outcome>;
    /** Null means the flow was dismissed and its late result must be ignored. */
    confirm: (review: AnnotationReview, value: Highlight | null) =>
      Promise<{ applied: boolean; message: string } | null>;
    /** The dialog was dismissed: the owner removes it and restores the focus. */
    cancel: () => void;
    resolved: (message: string) => void;
    disabled?: boolean;
  } = $props();

  const DELETE = 'delete';

  let review = $state.raw<AnnotationReview | null>(null);
  let choice = $state('');
  let pending = $state(false);
  let message = $state(strings.reviewLoading);
  let cancelButton = $state<HTMLButtonElement>();
  let alive = true;

  const offersDeletion = $derived(
    review !== null && review.alternatives.every(alternative => alternative.value !== null),
  );

  onMount(() => {
    void open();
    return () => { alive = false; };
  });

  async function open() {
    try {
      const result = await load();
      if (!alive) return;
      if ('kind' in result) {
        message = result.kind === 'deferred' || result.kind === 'refused'
          ? reasonMessage(result.reason) : strings.reviewFailed;
        return;
      }
      review = result;
      message = strings.annotationChoosePrompt;
    } catch {
      if (alive) message = strings.reviewFailed;
    }
  }

  async function submit() {
    const current = review;
    if (!current || !choice || pending || disabled) return;
    const value = choice === DELETE
      ? null
      : current.alternatives.find(alternative => alternative.operationId === choice)?.value;
    if (value === undefined) return;
    pending = true;
    message = strings.annotationResolving;
    try {
      const result = await confirm(current, value);
      if (!alive || result === null) return;
      if (result.applied) {
        resolved(result.message);
        return;
      }
      message = result.message;
    } catch {
      if (!alive) return;
      message = strings.reviewFailed;
    }
    // A refused review is consumed: only a fresh one may write.
    review = null;
    pending = false;
    await tick();
    cancelButton?.focus();
  }
</script>

<ReviewDialog title={strings.resolveHighlightHeading} {pending} status={message} ondismiss={() => { alive = false; cancel(); }}>
  {#snippet children(dismiss)}
    {#if review}
      <ul class="review-list">
        {#each review.alternatives as alternative, index (alternative.operationId)}
          <li data-operation={alternative.operationId}>
            <label class="review-choice">
              <input type="radio" name="alternative" value={alternative.operationId} bind:group={choice} disabled={pending} />
              <span>{alternative.value ? strings.annotationKeepVersion(index + 1) : strings.annotationDelete}</span>
            </label>
            {#if alternative.value}
              <blockquote>{alternative.value.text}</blockquote>
              <p>{alternative.value.chapter}</p>
              {#if alternative.value.note}<p>{alternative.value.note}</p>{/if}
            {:else}
              <p>{strings.annotationDeletionNote}</p>
            {/if}
            <details>
              <summary>{syncStrings.technicalDetails}</summary>
              {#if alternative.value}<p>{syncStrings.detail.locator} {alternative.value.cfi}</p>{/if}
              <p>{syncStrings.detail.operation} {alternative.operationId}</p>
              <p>{syncStrings.detail.declaredCreation} {alternative.provenance.declaredCreatedAt ?? syncStrings.noneDeletion}</p>
              <p>{syncStrings.detail.parents} {alternative.provenance.parents.join(', ') || syncStrings.none}</p>
              <p>{ANNOTATION_PROVENANCE_LABEL}</p>
              <p>{syncStrings.detail.journalRevision} {review.revision}</p>
              <p>{syncStrings.detail.bookHeads} {review.heads.join(', ')}</p>
              <p>{syncStrings.detail.highlightHeads} {review.highlightHeads.join(', ')}</p>
            </details>
          </li>
        {/each}
        {#if offersDeletion}
          <li>
            <label class="review-choice">
              <input type="radio" name="alternative" value={DELETE} bind:group={choice} disabled={pending} />
              <span>{strings.annotationDelete}</span>
            </label>
          </li>
        {/if}
      </ul>
    {/if}
    <div class="confirm-actions">
      {#if review}
        <button class="filled-button" onclick={submit} disabled={!choice || pending || disabled}>{strings.useThisVersion}</button>
      {/if}
      <button class="confirm-cancel" bind:this={cancelButton} onclick={dismiss} disabled={pending}>{strings.cancel}</button>
    </div>
  {/snippet}
</ReviewDialog>
