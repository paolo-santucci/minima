<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { CatalogAvailability } from './lib/sync/catalog-availability';
  import { presentCatalogEntry } from './lib/sync/catalog-presentation';

  let { load }: { load: () => Promise<CatalogAvailability | null> | undefined } = $props();
  let catalog = $state<CatalogAvailability | null>(null);
  let open = $state(false);
  let busy = $state(false);
  let message = $state('');

  async function refresh() {
    if (busy) return;
    open = true;
    busy = true;
    catalog = null;
    message = '';
    try {
      const snapshot = await load();
      if (snapshot === undefined) message = 'Remote catalog unavailable on this device.';
      else if (snapshot === null) message = 'Local changes are pending. Refresh after synchronization.';
      else catalog = snapshot;
    } catch {
      message = 'Could not read the remote catalog. Retry to refresh.';
    } finally {
      busy = false;
    }
  }
</script>

<section aria-label="Remote catalog">
  {#if !open}
    <button onclick={refresh}>Remote catalog</button>
  {:else}
    <h2>Remote catalog</h2>
    <p>Last merged catalog on this device. Downloads and conflict resolution are not enabled.</p>
    <button onclick={refresh} disabled={busy}>Refresh catalog</button>
    <button onclick={() => { open = false; catalog = null; }} disabled={busy}>Close catalog</button>
    {#if busy}
      <p role="status">Reading catalog…</p>
    {:else if message}
      <p role="status">{message}</p>
    {:else if catalog}
      <p>Journal revision {catalog.revision}</p>
      <ul class="entries">
        {#each catalog.entries as entry (entry.bookId)}
          {@const row = presentCatalogEntry(entry)}
          <li>
            <strong>{row.status}</strong>
            <p>{row.availability}</p>
            <ul>
              {#each row.versions as version (version.operationId)}
                <li>
                  {#if version.metadata}
                    <span>{version.metadata.title || version.metadata.filename}</span>
                    {#if version.metadata.author}<span> · {version.metadata.author}</span>{/if}
                    <small>{version.metadata.filename}</small>
                  {:else}
                    <span>Deletion record</span>
                  {/if}
                  <small>Version {version.operationId}</small>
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
