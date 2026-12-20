<!-- SPDX-License-Identifier: MPL-2.0 -->

<!-- CANON GAP: the canonical UI bible is absent, so this surface traces to the existing
     RemoteCatalog.svelte shape (a transient section with its own accessible name, a
     role="status" announcement region and one control per catalog version) and to the
     shared button, list and focus rules in src/style.css. No traced baseline covers the
     independent availability label, the lifecycle control row or the labelled removal
     record: those follow the approved lifecycle contract, not a token. -->
<script module lang="ts">
  import type { CatalogAvailabilityEntry } from './lib/sync/catalog-availability';
  import type { AnnotationReview as AnnotationFacts, Outcome as ReviewOutcome } from './lib/sync/materialization-contract';
  import type { Highlight as ReviewedHighlight } from './lib/model';

  /** The application-owned calls of one annotation review. */
  export interface AnnotationFlow {
    readonly load: () => Promise<AnnotationFacts | ReviewOutcome>;
    readonly confirm: (review: AnnotationFacts, value: ReviewedHighlight | null) =>
      Promise<{ applied: boolean; message: string } | null>;
    readonly cancel: () => void;
  }
  import type { LifecycleAction } from './lib/sync/content-lifecycle';

  /**
   * One explicit lifecycle request raised by a catalog row. The application owns the
   * session and the confirmation: the surface only asks, and never starts a transfer.
   */
  export interface LifecycleRequest {
    /** The action the row offers. */
    readonly action: LifecycleAction;
    /** The catalog row the action was raised from. */
    readonly entry: CatalogAvailabilityEntry;
    /** The journal revision the row was displayed at. */
    readonly revision: number;
    /** The control that raised the request; it takes the focus back on dismissal. */
    readonly trigger: HTMLElement | null;
  }

  /**
   * The lifecycle controls a row may offer.
   *
   * Eviction and global removal are separate actions, and a hidden, conflicted or
   * pending-capture row offers neither. The verification of the remote copy is offered
   * while no current recoverability evidence exists, because that is what an eviction
   * needs before it may be offered at all.
   */
  export function lifecycleRowActions(entry: CatalogAvailabilityEntry): {
    evict: boolean;
    remove: boolean;
    verify: boolean;
  } {
    const live = entry.local === 'native' && !entry.removed && !entry.pendingCapture && entry.status === 'live';
    const present = live && entry.content.kind === 'present';
    return {
      // A listed source is not evidence that a removed copy can come back (FR-22).
      evict: present && !(entry.listedSource && entry.recoverability.kind !== 'verified'),
      remove: live,
      // A listed source backs the book without a minima copy: there is none to report missing (FR-23).
      verify: present && !entry.listedSource && entry.recoverability.kind !== 'verified',
    };
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import AnnotationReview from './AnnotationReview.svelte';
  import {
    applyShelfFacts,
    selectCatalogConflict,
    type CatalogAvailability,
    type ShelfFacts,
  } from './lib/sync/catalog-availability';
  import { presentCatalogEntry } from './lib/sync/catalog-presentation';
  import type { BookConflictSelection } from './lib/sync/book-conflict';
  import type { LocalBookConflictResult } from './lib/sync/local-book-conflict';
  import type { RemoteBookConflictResult } from './lib/sync/remote-book-conflict';

  let {
    load,
    resolve,
    resolveRemote,
    request,
    oncatalog,
    annotationConflicts = {},
    annotationFlow,
    disabled = false,
    shelf = {},
  }: {
    load: () => Promise<CatalogAvailability | null> | undefined;
    resolve: (selection: BookConflictSelection) => Promise<LocalBookConflictResult>;
    resolveRemote: (selection: BookConflictSelection) => Promise<RemoteBookConflictResult>;
    /** Asks the application to plan one explicit lifecycle action. */
    request?: (request: LifecycleRequest) => void;
    /** Reports the loaded catalog so the library rows can offer the same actions. */
    oncatalog?: (catalog: CatalogAvailability | null) => void;
    /** Highlights with concurrent heads, per publication. */
    annotationConflicts?: Record<string, string[]>;
    /** Builds the application-owned load, confirm and cancel calls of one review. */
    annotationFlow?: (bookId: string, highlightId: string) => AnnotationFlow;
    disabled?: boolean;
    /** What the shelf shows and lists now: a book there is downloaded from the shelf (FR-23). */
    shelf?: ShelfFacts;
  } = $props();

  let catalog = $state<CatalogAvailability | null>(null);
  const shown = $derived(catalog && applyShelfFacts(catalog, shelf));
  let open = $state(false);
  let busy = $state(false);
  let message = $state('');
  let outcome = $state('');
  let review = $state.raw<{selection:BookConflictSelection; scope:'local' | 'remote'} | null>(null);
  let catalogPanel = $state<HTMLElement>();
  let catalogTrigger = $state<HTMLButtonElement>();
  let reviewPanel = $state<HTMLElement>();
  let reviewTrigger: HTMLElement | null = null;
  let reviewTriggerId = '';
  let annotation = $state.raw<{ key: string; flow: AnnotationFlow } | null>(null);

  async function openAnnotation(bookId: string, highlightId: string) {
    if (busy || disabled || !annotationFlow) return;
    annotation?.flow.cancel();
    outcome = '';
    annotation = { key: bookId + '/' + highlightId, flow: annotationFlow(bookId, highlightId) };
  }

  async function cancelAnnotation() {
    if (!annotation) return;
    const { key, flow } = annotation;
    flow.cancel();
    annotation = null;
    await tick();
    (catalogPanel?.querySelector<HTMLButtonElement>(`[data-annotation="${key}"]`) ?? catalogPanel)?.focus();
  }

  async function annotationResolved(message: string) {
    annotation = null;
    outcome = message;
    busy = true;
    try { await readCatalog(); }
    finally { busy = false; }
    await tick();
    catalogPanel?.focus();
  }

  async function readCatalog(): Promise<boolean> {
    catalog = null;
    review = null;
    annotation?.flow.cancel();
    annotation = null;
    message = '';
    try {
      const snapshot = await load();
      if (snapshot === undefined) message = 'Remote catalog unavailable on this device.';
      else if (snapshot === null) message = 'Local changes are pending. Refresh after synchronization.';
      else catalog = snapshot;
    } catch {
      message = 'Could not read the remote catalog. Retry to refresh.';
    }
    // A readable catalog is reported to the application; a failed read keeps the last
    // known snapshot instead of replacing it with an empty one.
    if (catalog !== null) oncatalog?.(catalog);
    return catalog !== null;
  }

  /** Refresh a visible review after an application-owned lifecycle commit. */
  export async function refreshAfterLifecycle(): Promise<boolean> {
    if (!open) return true;
    return readCatalog();
  }

  async function refresh() {
    if (busy || disabled) return;
    open = true;
    busy = true;
    outcome = '';
    try { await readCatalog(); }
    finally { busy = false; }
    await tick();
    catalogPanel?.focus();
  }

  async function closeCatalog() {
    open = false;
    catalog = null;
    review = null;
    annotation?.flow.cancel();
    annotation = null;
    outcome = '';
    await tick();
    catalogTrigger?.focus();
  }

  async function openReview(selection: BookConflictSelection, scope: 'local' | 'remote', trigger: EventTarget | null) {
    reviewTrigger = trigger instanceof HTMLElement ? trigger : null;
    reviewTriggerId = selection.selectedId;
    review = {selection, scope};
    await tick();
    reviewPanel?.focus();
  }

  async function cancelReview() {
    if (busy) return;
    review = null;
    await tick();
    if (reviewTrigger?.isConnected) reviewTrigger.focus();
    else {
      const replacement = catalogPanel?.querySelector<HTMLButtonElement>(`[data-review-id="${reviewTriggerId}"]`);
      (replacement ?? catalogPanel)?.focus();
    }
    reviewTrigger = null;
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.key !== 'Escape' || !open || busy) return;
    if (!(event.target instanceof Node) || !catalogPanel?.contains(event.target)) return;
    event.preventDefault();
    if (review) void cancelReview();
    else void closeCatalog();
  }

  async function confirmReview() {
    if (busy || disabled || !review) return;
    const {selection,scope} = review;
    review = null;
    busy = true;
    outcome = '';
    try {
      const result = scope === 'local' ? await resolve(selection) : await resolveRemote(selection);
      if (result.status === 'resolved') outcome = 'Conflict resolved on this device.';
      else if (result.reason === 'book-busy') outcome = 'Book is busy. Review again when available.';
      else outcome = 'Review no longer applicable. Review the refreshed catalog.';
    } catch {
      outcome = 'Could not confirm the resolution result. Refresh and review before retrying.';
    } finally {
      try { await readCatalog(); }
      finally { busy = false; }
      await tick();
      catalogPanel?.focus();
    }
  }

  /**
   * Raises one lifecycle request. The control that raised it is remembered so the
   * application can return the focus when the confirmation is dismissed.
   */
  function ask(action: LifecycleRequest['action'], entry: CatalogAvailabilityEntry, trigger: EventTarget | null) {
    if (!catalog || busy || disabled) return;
    request?.({
      action,
      entry,
      revision: catalog.revision,
      trigger: trigger instanceof HTMLElement ? trigger : null,
    });
  }
</script>

<svelte:window onkeydown={onKeydown} />
<section aria-label="Remote catalog" tabindex="-1" bind:this={catalogPanel}>
  {#if !open}
    <button class="text-button" onclick={refresh} disabled={disabled} bind:this={catalogTrigger}>Remote catalog</button>
  {:else}
    <h2>Remote catalog</h2>
    <p>Last merged catalog on this device. Reviewed live versions of existing local books or unobserved remote-only books can be resolved. Content availability is independent of the causal status, and every download, eviction or removal is confirmed before it runs.</p>
    <button class="text-button" onclick={refresh} disabled={busy || disabled}>Refresh catalog</button>
    <button class="text-button" onclick={closeCatalog} disabled={busy}>Close catalog</button>
    {#if outcome}<p role="status">{outcome}</p>{/if}
    {#if busy}
      <p role="status">Updating catalog…</p>
    {:else if message}
      <p role="status">{message}</p>
    {:else if shown}
      <p>Journal revision {shown.revision}</p>
      <ul class="entries">
        {#each shown.entries as entry (entry.bookId)}
          {@const row = presentCatalogEntry(entry)}
          {@const actions = lifecycleRowActions(entry)}
          {@const snapshot = shown}
          <li data-catalog-row={entry.bookId}>
            <strong>{row.status}</strong>
            <p data-catalog-availability>{row.availability}</p>
            <!-- A book on the shelf is downloaded there, so no reason is owed for leaving it out here. -->
            {#if row.reason && !(entry.onShelf && entry.content.kind === 'absent' && entry.transfer.kind === 'none' && entry.transfer.reason === 'unavailable')}<p data-catalog-reason>{row.reason}</p>{/if}
            <ul>
              {#each row.versions as version (version.operationId)}
                {@const choice = selectCatalogConflict(snapshot,entry.bookId,version.operationId)}
                <li>
                  {#if version.metadata}
                    <span>{version.metadata.title || version.metadata.filename}</span>
                    {#if version.metadata.author}<span> · {version.metadata.author}</span>{/if}
                    <small>{version.metadata.filename}</small>
                  {:else}
                    <span>Deletion record</span>
                  {/if}
                  <small>Version {version.operationId}</small>
                  {#if choice}
                    {#if review?.selection.bookId === entry.bookId && review.selection.selectedId === version.operationId}
                      <section aria-label="Review selected version" tabindex="-1" bind:this={reviewPanel}>
                        <p>Keep this version and resolve all displayed competing versions? {review.scope === 'local' ? 'Local EPUB bytes will be kept.' : 'The book will remain undownloaded.'}</p>
                        <button class="filled-button" onclick={confirmReview} disabled={disabled || busy}>Confirm selected version</button>
                        <button class="text-button" onclick={cancelReview} disabled={disabled || busy}>Cancel review</button>
                      </section>
                    {:else}
                      <button class="text-button" data-review-id={version.operationId} onclick={event => openReview(choice, entry.local === 'native' ? 'local' : 'remote', event.currentTarget)} disabled={disabled || busy}>Review this version</button>
                    {/if}
                  {/if}
                </li>
              {/each}
            </ul>
            <!-- A removed record exposes no retained annotation. -->
            {#if !entry.removed && !entry.pendingCapture}
              {#each annotationConflicts[entry.bookId] ?? [] as highlightId (highlightId)}
                {@const key = entry.bookId + '/' + highlightId}
                {#if annotation?.key === key}
                  <AnnotationReview load={annotation.flow.load} confirm={annotation.flow.confirm} cancel={cancelAnnotation} resolved={annotationResolved} {disabled} />
                {:else}
                  <button class="text-button" data-annotation={key} onclick={() => openAnnotation(entry.bookId, highlightId)} disabled={busy || disabled}>Review annotation conflict</button>
                {/if}
              {/each}
            {/if}
            <!-- The lifecycle controls are siblings of the row: none of them is nested
                 inside the opening control of the row. -->
            <div class="lifecycle-actions">
              {#if row.transfer}
                {@const transfer = row.transfer}
                <button class="text-button" onclick={event => ask(transfer.kind, entry, event.currentTarget)} disabled={busy || disabled}>{transfer.label}</button>
              {/if}
              {#if actions.evict}
                <button class="text-button" onclick={event => ask('evict', entry, event.currentTarget)} disabled={busy || disabled}>Remove downloaded copy</button>
              {/if}
              {#if actions.remove}
                <button class="text-button" onclick={event => ask('remove', entry, event.currentTarget)} disabled={busy || disabled}>Remove from synchronized library</button>
              {/if}
              {#if actions.verify}
                <button class="text-button" onclick={event => ask('verify-copy', entry, event.currentTarget)} disabled={busy || disabled}>Verify remote copy</button>
              {/if}
            </div>
            <small>Publication {entry.bookId}</small>
          </li>
        {:else}
          <li>No remote catalog entries.</li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  section { margin-block: 1rem; }
  .entries { list-style: none; padding: 0; }
  .entries > li { padding-block: 0.75rem; border-bottom: 1px solid currentColor; }
  small { display: block; overflow-wrap: anywhere; }
  li { overflow-wrap: anywhere; }
  .lifecycle-actions { display: flex; flex-wrap: wrap; gap: .4rem; margin-block: .5rem; }
</style>
