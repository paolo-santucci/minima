<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { selectCatalogConflict, type CatalogAvailability } from './lib/sync/catalog-availability';
  import type { BookConflictSelection } from './lib/sync/book-conflict';
  import type { LocalBookConflictResult } from './lib/sync/local-book-conflict';
  import type { RemoteBookConflictResult } from './lib/sync/remote-book-conflict';
  import { presentCatalogEntry } from './lib/sync/catalog-presentation';

  let { load, resolve, resolveRemote, disabled = false }: {
    load: () => Promise<CatalogAvailability | null> | undefined;
    resolve: (selection: BookConflictSelection) => Promise<LocalBookConflictResult>;
    resolveRemote: (selection: BookConflictSelection) => Promise<RemoteBookConflictResult>;
    disabled?: boolean;
  } = $props();
  let catalog = $state<CatalogAvailability | null>(null);
  let open = $state(false);
  let busy = $state(false);
  let message = $state('');
  let outcome = $state('');
  let review = $state.raw<{selection:BookConflictSelection; scope:'local' | 'remote'} | null>(null);

  async function readCatalog() {
    catalog = null;
    review = null;
    message = '';
    try {
      const snapshot = await load();
      if (snapshot === undefined) message = 'Remote catalog unavailable on this device.';
      else if (snapshot === null) message = 'Local changes are pending. Refresh after synchronization.';
      else catalog = snapshot;
    } catch {
      message = 'Could not read the remote catalog. Retry to refresh.';
    }
  }

  async function refresh() {
    if (busy || disabled) return;
    open = true;
    busy = true;
    outcome = '';
    try { await readCatalog(); }
    finally { busy = false; }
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
    }
  }
</script>

<section aria-label="Remote catalog">
  {#if !open}
    <button onclick={refresh} disabled={disabled}>Remote catalog</button>
  {:else}
    <h2>Remote catalog</h2>
    <p>Last merged catalog on this device. Reviewed live versions of existing local books or unobserved remote-only books can be resolved. Downloads and deletion are not enabled.</p>
    <button onclick={refresh} disabled={busy || disabled}>Refresh catalog</button>
    <button onclick={() => { open = false; catalog = null; review = null; outcome = ''; }} disabled={busy}>Close catalog</button>
    {#if outcome}<p role="status">{outcome}</p>{/if}
    {#if busy}
      <p role="status">Updating catalog…</p>
    {:else if message}
      <p role="status">{message}</p>
    {:else if catalog}
      <p>Journal revision {catalog.revision}</p>
      <ul class="entries">
        {#each catalog.entries as entry (entry.bookId)}
          {@const row = presentCatalogEntry(entry)}
          {@const snapshot = catalog}
          <li>
            <strong>{row.status}</strong>
            <p>{row.availability}</p>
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
                      <p>Keep this version and resolve all displayed competing versions? {review.scope === 'local' ? 'Local EPUB bytes will be kept.' : 'The book will remain undownloaded.'}</p>
                      <button onclick={confirmReview} disabled={disabled}>Confirm selected version</button>
                      <button onclick={() => { review = null; }} disabled={disabled}>Cancel review</button>
                    {:else}
                      <button onclick={() => { review = {selection:choice,scope:entry.local === 'native' ? 'local' : 'remote'}; }} disabled={disabled}>Review this version</button>
                    {/if}
                  {/if}
                </li>
              {/each}
            </ul>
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
</style>
