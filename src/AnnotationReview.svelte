<!-- SPDX-License-Identifier: MPL-2.0 -->

<!-- CANON GAP: the canonical UI bible is absent, so this review panel traces to the
     existing transient review section of RemoteCatalog.svelte and to the shared button,
     input and focus rules of src/style.css. The alternative radio list has no baseline. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ANNOTATION_PROVENANCE_LABEL } from './lib/sync/annotation-review';
  import {
    reasonMessage,
    type AnnotationReview,
    type Outcome,
  } from './lib/sync/materialization-contract';
  import type { Highlight } from './lib/model';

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
    cancel: () => void;
    resolved: (message: string) => void;
    disabled?: boolean;
  } = $props();

  const DELETE = 'delete';
  const FAILED = 'The review could not be completed. Start a fresh review.';

  let review = $state.raw<AnnotationReview | null>(null);
  let choice = $state('');
  let pending = $state(false);
  let message = $state('Loading review…');
  let panel = $state<HTMLElement>();
  let alive = true;

  const offersDeletion = $derived(
    review !== null && review.alternatives.every(alternative => alternative.value !== null),
  );

  onMount(() => {
    panel?.focus();
    void open();
    return () => { alive = false; };
  });

  async function open() {
    try {
      const result = await load();
      if (!alive) return;
      if ('kind' in result) {
        message = result.kind === 'deferred' || result.kind === 'refused'
          ? reasonMessage(result.reason) : FAILED;
        return;
      }
      review = result;
      message = 'Choose one alternative. Nothing changes until you confirm.';
    } catch {
      if (alive) message = FAILED;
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
    message = 'Resolving…';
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
      message = FAILED;
    }
    // A refused review is consumed: only a fresh one may write.
    review = null;
    pending = false;
    await tick();
    panel?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (!pending) cancel();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="review-panel" aria-label="Annotation review" tabindex="-1" bind:this={panel} onkeydown={onKeydown}>
  <h3>Annotation review</h3>
  <p role="status">{message}</p>
  {#if review}
    <ul>
      {#each review.alternatives as alternative, index (alternative.operationId)}
        <li data-operation={alternative.operationId}>
          <label>
            <input type="radio" name="alternative" value={alternative.operationId} bind:group={choice} disabled={pending} />
            {alternative.value ? 'Keep version ' + (index + 1) : 'Delete the highlight'}
          </label>
          {#if alternative.value}
            <blockquote>{alternative.value.text}</blockquote>
            <p>{alternative.value.chapter}</p>
            <p>Note: {alternative.value.note || 'none'}</p>
          {:else}
            <p>This alternative deletes the highlight.</p>
          {/if}
          <details>
            <summary>Technical details</summary>
            {#if alternative.value}<p>Locator: {alternative.value.cfi}</p>{/if}
            <p>Operation: {alternative.operationId}</p>
            <p>Declared creation time: {alternative.provenance.declaredCreatedAt ?? 'none (deletion)'}</p>
            <p>Causal parents: {alternative.provenance.parents.join(', ') || 'none'}</p>
            <p>{ANNOTATION_PROVENANCE_LABEL}</p>
            <p>Journal revision {review.revision}</p>
            <p>Book heads: {review.heads.join(', ')}</p>
            <p>Highlight heads: {review.highlightHeads.join(', ')}</p>
          </details>
        </li>
      {/each}
      {#if offersDeletion}
        <li>
          <label>
            <input type="radio" name="alternative" value={DELETE} bind:group={choice} disabled={pending} />
            Delete the highlight
          </label>
        </li>
      {/if}
    </ul>
  {/if}
  <div class="actions">
    {#if review}
      <button class="filled-button" onclick={submit} disabled={!choice || pending || disabled}>Confirm resolution</button>
    {/if}
    <button class="text-button" onclick={cancel} disabled={pending}>Cancel</button>
  </div>
</section>
