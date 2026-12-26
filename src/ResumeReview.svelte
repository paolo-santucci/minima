<!-- SPDX-License-Identifier: MPL-2.0 -->

<!-- The resume review (bible §6.7, review anatomy): a modal ReviewDialog with one radio row per
     position, nothing preselected, and the identifiers behind a disclosure. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import ReviewDialog from './ReviewDialog.svelte';
  import { strings } from './lib/strings';
  import { deviceLabels, positionText, type ResumeReviewResult, type ResumeSelection } from './lib/sync/resume-review';
  import { syncStrings } from './lib/sync/sync-strings';

  let {
    result,
    confirm,
    keepLocal,
    cancel,
  }: {
    result: ResumeReviewResult;
    /** Null means the flow ended elsewhere and the result must be ignored. */
    confirm: (selection: ResumeSelection) => Promise<{ message: string } | null>;
    /** The device keeps its own position, or starts from the beginning when it has none. */
    keepLocal: () => void;
    /** The dialog was dismissed: the owner removes it and restores the focus. */
    cancel: () => void;
  } = $props();

  let choice = $state('');
  let pending = $state(false);
  let consumed = $state(false);
  let message = $state(strings.resumeChoosePrompt);
  let cancelButton = $state<HTMLButtonElement>();
  let alive = true;

  const local = $derived(result.keepLocal);
  const labels = $derived(deviceLabels(result.review, strings));
  const devices = $derived(result.deviceHeads
    .map(device => ({
      ...device,
      candidates: result.review.candidates.filter(candidate => candidate.deviceId === device.deviceId),
    }))
    .filter(device => device.candidates.length > 0));

  onMount(() => () => { alive = false; });

  /** The time as the reader writes it; the recorded text where it is not a date. */
  function when(recorded: string): string {
    const date = new Date(recorded);
    return Number.isNaN(date.getTime()) ? recorded : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  async function submit() {
    const candidate = result.review.candidates.find(item => item.operationId === choice);
    if (!candidate || pending || consumed) return;
    pending = true;
    message = strings.resumeChecking;
    let next: { message: string } | null;
    try {
      next = await confirm({
        deviceId: candidate.deviceId,
        progressId: candidate.operationId,
        deviceHeads: candidate.deviceHeads,
        cfi: candidate.cfi,
      });
    } catch {
      next = { message: strings.resumeAdoptFailed };
    }
    if (!alive || next === null) return;
    // A refused review is consumed: only a fresh one may write.
    message = next.message;
    consumed = true;
    pending = false;
    await tick();
    cancelButton?.focus();
  }
</script>

<ReviewDialog title={strings.resumeHeading} {pending} status={message} ondismiss={() => { alive = false; cancel(); }}>
  {#snippet children(dismiss)}
    <ul class="review-list">
      {#each devices as device (device.deviceId)}
        {#each device.candidates as candidate (candidate.operationId)}
          <li>
            {#if !consumed && (candidate.deviceId !== local.deviceId || candidate.cfi !== local.cfi)}
              <label class="review-choice">
                <input type="radio" name="position" value={candidate.operationId} bind:group={choice} disabled={pending} />
                <span>
                  {labels[device.deviceId]}
                  <small>{positionText(candidate.fraction, strings)} · {strings.readAt(when(candidate.declaredReadAt))}</small>
                </span>
              </label>
            {:else}
              <p>{labels[device.deviceId]}: {positionText(candidate.fraction, strings)} · {strings.readAt(when(candidate.declaredReadAt))}</p>
            {/if}
            <details>
              <summary>{syncStrings.technicalDetails}</summary>
              <p>{syncStrings.detail.device} {device.deviceId}</p>
              <p>{syncStrings.detail.position} {candidate.cfi}</p>
              <p>{syncStrings.detail.snapshotTime} {candidate.declaredReadAt}</p>
              <p>{syncStrings.detail.headOperations} {device.heads.join(', ')}</p>
              <p>{syncStrings.detail.journalRevision} {result.review.revision}</p>
              <p>{syncStrings.detail.localPosition} {local.cfi ?? syncStrings.none}</p>
            </details>
          </li>
        {/each}
      {/each}
    </ul>
    <div class="confirm-actions">
      {#if !consumed}
        <button class="filled-button" onclick={submit} disabled={!choice || pending}>{strings.useThisPosition}</button>
      {/if}
      <!-- A refused review is consumed, so only the confirmation goes. Keeping this device's position (or starting
           from the beginning) writes nothing, and it is the way on when the chosen position cannot be opened. -->
      <button class="confirm-cancel" onclick={keepLocal} disabled={pending}>{local.cfi !== null ? strings.keepThisDevicePosition : strings.startFromBeginning}</button>
      <button class="confirm-cancel" bind:this={cancelButton} onclick={dismiss} disabled={pending}>{strings.cancel}</button>
    </div>
  {/snippet}
</ReviewDialog>
