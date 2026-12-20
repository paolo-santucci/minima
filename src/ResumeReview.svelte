<!-- SPDX-License-Identifier: MPL-2.0 -->

<!-- CANON GAP: the canonical UI bible is absent, so this review panel traces to the
     existing transient confirmation sections and to the shared button, input and focus
     rules of src/style.css. The per-device position list has no baseline. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { ResumeReviewResult, ResumeSelection } from './lib/sync/resume-review';

  let {
    result,
    confirm,
    keepLocal,
    cancel,
  }: {
    result: ResumeReviewResult;
    /** Null means the flow ended elsewhere and the result must be ignored. */
    confirm: (selection: ResumeSelection) => Promise<{ message: string } | null>;
    keepLocal: () => void;
    cancel: () => void;
  } = $props();

  let choice = $state('');
  let pending = $state(false);
  let consumed = $state(false);
  let message = $state('Choose where to continue. No position is preselected.');
  let panel = $state<HTMLElement>();
  let alive = true;

  const local = $derived(result.keepLocal);
  const devices = $derived(result.deviceHeads
    .map(device => ({
      ...device,
      candidates: result.review.candidates.filter(candidate => candidate.deviceId === device.deviceId),
    }))
    .filter(device => device.candidates.length > 0));

  onMount(() => {
    panel?.focus();
    return () => { alive = false; };
  });

  /** Other devices are numbered when there is more than one, so their choices read differently. */
  function nameOf(deviceId: string): string {
    if (deviceId === local.deviceId) return 'This device (keep local)';
    const others = devices.filter(device => device.deviceId !== local.deviceId);
    return others.length > 1 ? 'Device ' + (others.findIndex(device => device.deviceId === deviceId) + 2) : 'Another device';
  }

  /** The time as the reader writes it; the recorded text where it is not a date. */
  function when(recorded: string): string {
    const date = new Date(recorded);
    return Number.isNaN(date.getTime()) ? recorded : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  async function submit() {
    const candidate = result.review.candidates.find(item => item.operationId === choice);
    if (!candidate || pending || consumed) return;
    pending = true;
    message = 'Checking the selected position…';
    let next: { message: string } | null;
    try {
      next = await confirm({
        deviceId: candidate.deviceId,
        progressId: candidate.operationId,
        deviceHeads: candidate.deviceHeads,
        cfi: candidate.cfi,
      });
    } catch {
      next = { message: 'The position could not be adopted. Start a fresh review.' };
    }
    if (!alive || next === null) return;
    // A refused review is consumed: only a fresh one may write.
    message = next.message;
    consumed = true;
    pending = false;
    await tick();
    panel?.focus();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    cancel();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="review-panel" aria-label="Resume position review" tabindex="-1" bind:this={panel} onkeydown={onKeydown}>
  <h3>Resume position review</h3>
  <p role="status">{message}</p>
  <ul>
    {#each devices as device (device.deviceId)}
      <li>
        <p>{nameOf(device.deviceId)}</p>
        <ul>
          {#each device.candidates as candidate (candidate.operationId)}
            <li>
              {#if !consumed && (candidate.deviceId !== local.deviceId || candidate.cfi !== local.cfi)}
                <label>
                  <input type="radio" name="position" value={candidate.operationId} bind:group={choice} disabled={pending} />
                  {nameOf(device.deviceId)}, read {when(candidate.declaredReadAt)}
                </label>
              {:else}
                <p>Read {when(candidate.declaredReadAt)}</p>
              {/if}
              <details>
                <summary>Technical details</summary>
                <p>Device {device.deviceId}</p>
                <p>Position {candidate.cfi}</p>
                <p>Declared metadata, snapshot time: {candidate.declaredReadAt}</p>
                <p>Head operations: {device.heads.join(', ')}</p>
                <p>Journal revision {result.review.revision}</p>
                <p>Current local position: {local.cfi ?? 'none'}</p>
              </details>
            </li>
          {/each}
        </ul>
      </li>
    {/each}
  </ul>
  <div class="actions">
    {#if !consumed}
      <button class="filled-button" onclick={submit} disabled={!choice || pending}>Adopt selected position</button>
    {/if}
    <button class="text-button" onclick={keepLocal} disabled={pending}>Keep local position</button>
    <button class="text-button" onclick={cancel}>Cancel</button>
  </div>
</section>
