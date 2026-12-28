<!-- SPDX-License-Identifier: MPL-2.0 -->

<script module lang="ts">
  import type { AnnotationReview as AnnotationFacts, Outcome as ReviewOutcome } from './lib/sync/materialization-contract';
  import type { Highlight as ReviewedHighlight } from './lib/model';

  /** The application-owned calls of one annotation review. */
  export interface AnnotationFlow {
    readonly load: () => Promise<AnnotationFacts | ReviewOutcome>;
    readonly confirm: (review: AnnotationFacts, value: ReviewedHighlight | null) =>
      Promise<{ applied: boolean; message: string } | null>;
    readonly cancel: () => void;
  }
</script>

<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import AnnotationReview from './AnnotationReview.svelte';
  import Icon from './Icon.svelte';
  import ReviewDialog from './ReviewDialog.svelte';
  import { declaredDate } from './lib/library-entry';
  import { strings } from './lib/strings';
  import type { BookConflictSelection } from './lib/sync/book-conflict';
  import { selectCatalogConflict, type CatalogAvailability, type CatalogAvailabilityEntry } from './lib/sync/catalog-availability';
  import type { CatalogVersion } from './lib/sync/remote-catalog';
  import type { LocalBookConflictResult } from './lib/sync/local-book-conflict';
  import type { RemoteBookConflictResult } from './lib/sync/remote-book-conflict';
  import type { SyncChoice } from './lib/sync/sync-choices';
  import { syncStrings } from './lib/sync/sync-strings';

  /**
   * The choices that wait in the sync details (bible §6.6): one row per book or highlight with competing
   * versions, each opening its review (§6.7). It is mounted with the details, so closing them ends a review.
   */
  let { choices, catalog, resolve, resolveRemote, refresh, annotationFlow, disabled = false }: {
    choices: readonly SyncChoice[];
    catalog: CatalogAvailability | null;
    /** Resolves the versions of a book this device holds. */
    resolve: (selection: BookConflictSelection) => Promise<LocalBookConflictResult>;
    /** Resolves the versions of a book known only from the journal. */
    resolveRemote: (selection: BookConflictSelection) => Promise<RemoteBookConflictResult>;
    /** Rereads the choices after an answer; it never rejects. */
    refresh: () => Promise<void>;
    annotationFlow: (bookId: string, highlightId: string) => AnnotationFlow;
    disabled?: boolean;
  } = $props();

  let busy = $state(false);
  let outcome = $state('');
  let list = $state<HTMLElement>();
  /** The review that is open: a highlight, or a book as its versions were when it was opened. */
  let open = $state.raw<
    | { kind: 'highlight'; key: string; flow: AnnotationFlow }
    | { kind: 'book'; key: string; entry: CatalogAvailabilityEntry; catalog: CatalogAvailability }
    | null>(null);
  let selected = $state('');

  onDestroy(() => { if (open?.kind === 'highlight') open.flow.cancel(); });

  function review(choice: SyncChoice) {
    if (busy || disabled) return;
    outcome = '';
    if (choice.highlightId !== null) {
      open = { kind: 'highlight', key: choice.key, flow: annotationFlow(choice.bookId, choice.highlightId) };
      return;
    }
    const entry = catalog?.entries.find((candidate) => candidate.bookId === choice.bookId);
    if (!catalog || !entry) return;
    selected = '';
    open = { kind: 'book', key: choice.key, entry, catalog };
  }

  /** Closes the open review, for its own dismissal and for Android Back; false when there is none. */
  export function back(): boolean {
    if (!open) return false;
    if (!busy) void dismiss();
    return true;
  }

  async function dismiss() {
    if (!open || busy) return;
    const { key } = open;
    if (open.kind === 'highlight') open.flow.cancel();
    open = null;
    await focusChoice(key);
  }

  async function focusChoice(key: string) {
    await tick();
    (list?.querySelector<HTMLElement>(`[data-choice="${key}"]`) ?? list)?.focus();
  }

  /** The answered choice leaves the list, so the focus goes to the list, which says how it ended. */
  async function settled(message: string) {
    open = null;
    outcome = message;
    busy = true;
    try { await refresh(); }
    finally { busy = false; }
    await tick();
    list?.focus();
  }

  /** The author and what else the reader can edit: two versions may share the title. */
  function versionDetail({ metadata, facts }: CatalogVersion): string {
    const year = declaredDate(facts?.published ?? null)?.slice(0, 4);
    const number = facts?.seriesIndex ?? null;
    return [metadata?.author, year, facts?.series, number !== null && strings.bookNumber(number)].filter(Boolean).join(' · ');
  }

  async function confirmBook() {
    if (busy || disabled || open?.kind !== 'book') return;
    const { entry, catalog: shown } = open;
    const selection = selectCatalogConflict(shown, entry.bookId, selected);
    if (!selection) return;
    busy = true;
    let message: string;
    try {
      const result = entry.local === 'native' ? await resolve(selection) : await resolveRemote(selection);
      message = result.status === 'resolved' ? syncStrings.conflictResolved
        : result.reason === 'book-busy' ? syncStrings.bookBusy : syncStrings.reviewOutdated;
    } catch {
      message = syncStrings.resolutionUnknown;
    } finally { busy = false; }
    await settled(message);
  }
</script>

<div class="sync-choices" tabindex="-1" bind:this={list} hidden={choices.length === 0 && !outcome}>
  {#if outcome}<p class="sync-text" role="status">{outcome}</p>{/if}
  {#each choices as choice (choice.key)}
    <button class="settings-row" data-choice={choice.key} disabled={busy || disabled} onclick={() => review(choice)}>
      <span class="settings-row-text"><span>{choice.title}</span><span class="settings-detail">{choice.detail}</span></span>
      <Icon name="forward" />
    </button>
  {/each}
</div>

{#if open?.kind === 'highlight'}
  <AnnotationReview load={open.flow.load} confirm={open.flow.confirm} cancel={dismiss} resolved={settled} {disabled} />
{:else if open?.kind === 'book'}
  {@const { entry, catalog: shown } = open}
  <ReviewDialog title={strings.chooseVersionHeading} pending={busy} ondismiss={dismiss}>
    {#snippet children(dismissDialog)}
      <p>{syncStrings.choices.prompt} {entry.local === 'native' ? syncStrings.keepsLocalBytes : syncStrings.staysUndownloaded}</p>
      <ul class="review-list">
        {#each entry.versions as version, index (version.operationId)}
          <li data-version={version.operationId}>
            {#if version.metadata}
              <label class="review-choice">
                <input type="radio" name="version" value={version.operationId} bind:group={selected} disabled={busy} />
                <span>{version.metadata.title || version.metadata.filename}{#if versionDetail(version)}<small>{versionDetail(version)}</small>{/if}</span>
              </label>
            {:else}
              <p>{syncStrings.version(index + 1)}: {strings.removedLabel}</p>
            {/if}
            <details>
              <summary>{syncStrings.technicalDetails}</summary>
              {#if version.metadata}<p>{version.metadata.filename}</p>{/if}
              <p>{syncStrings.detail.version} {version.operationId}</p>
              <p>{syncStrings.detail.publication} {entry.bookId}</p>
              <p>{syncStrings.detail.journalRevision} {shown.revision}</p>
            </details>
          </li>
        {/each}
      </ul>
      <div class="confirm-actions">
        <button class="filled-button" onclick={confirmBook} disabled={!selected || disabled || busy}>{strings.useThisVersion}</button>
        <button class="confirm-cancel" onclick={dismissDialog} disabled={busy}>{strings.cancel}</button>
      </div>
    {/snippet}
  </ReviewDialog>
{/if}
