<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { isTauri } from '@tauri-apps/api/core';
  import RemoteCatalog from './RemoteCatalog.svelte';
  import SyncSettings from './SyncSettings.svelte';
  import { openPublication, ReaderEngine, metadataText, type Selection } from './lib/engine';
  import { fingerprint, getState, listBooks, readBook, saveBook, saveState, readerSessionGate, nativeCatalogAvailability, nativeLocalBookConflictResolver, nativeRemoteBookConflictResolver } from './lib/storage';
  import type { BookConflictSelection } from './lib/sync/book-conflict';
  import type { LocalBookConflictResult } from './lib/sync/local-book-conflict';
  import type { RemoteBookConflictResult } from './lib/sync/remote-book-conflict';
  import { type BookMetadata, type BookRecord, type ReadingState, type Highlight, type TocItem } from './lib/model';
  import { sectionPosition } from './lib/chapter-time';
  import { remainingMinutes } from './lib/reading-time';
  import { ReaderSession } from './lib/reader-session';
  import { ReadingPace } from './lib/reading-pace';
  import { ChapterIndex } from './lib/chapter-index';
  import { DEFAULT_TYPOGRAPHY, loadTypography, saveTypography, normalizeTypography, type Typography } from './lib/typography';
  import { exportSnapshot, exportToFile, nativeExportAvailable } from './lib/obsidian-export';

  let books = $state<BookMetadata[]>([]);
  let current = $state<BookMetadata | null>(null);
  let reading = $state<ReadingState | null>(null);
  let host = $state<HTMLElement>();
  let input = $state<HTMLInputElement>();
  let engine: ReaderEngine | undefined;
  let busy = $state(false);
  let error = $state('');
  let exportMessage = $state('');
  let exportBusy = $state(false);
  let noteInput = $state<HTMLInputElement>();
  let nativeExport = $state(false);
  let controls = $state(false);
  let panel = $state<'toc'|'highlights'|'typography'|null>(null);
  let toc = $state<TocItem[]>([]);
  let selection = $state<Selection|null>(null);
  let minutes = $state<number|null>(null);
  let dark = $state(false);
  let typography = $state<Typography>({...DEFAULT_TYPOGRAPHY});
  let locationVersion = 0;
  let activeAnnotation = $state<string|null>(null);
  let readerSession: ReaderSession | undefined;
  let openingReader = false;
  let closingReader = $state(false);
  let destroyed = false;
  let pace = new ReadingPace();
  const resetPace = () => pace.reset();

  function fail(e: unknown) { console.error('Minima:', e); error = e instanceof Error ? e.message : String(e); }
  function persist() {
    if (!reading || !readerSession || destroyed) return;
    const snapshot = $state.snapshot(reading) as ReadingState;
    readerSession.enqueue(() => saveState(snapshot), fail);
  }
  onMount(() => {
    typography = loadTypography();
    nativeExportAvailable().then(value => { if (!destroyed) nativeExport = value; }).catch(fail);
    listBooks().then(value => { if (!destroyed) books = value; }).catch(fail);
    document.addEventListener('visibilitychange', resetPace);
    window.addEventListener('blur', resetPace);
    return () => {
      destroyed = true;
      // Opening may still be migrating a legacy row; its finally block owns cleanup.
      if (!openingReader) void stopReader().catch(fail);
      document.removeEventListener('visibilitychange', resetPace);
      window.removeEventListener('blur', resetPace);
    };
  });
  function toggle() { resetPace(); controls = !controls; if (!controls) panel = null; }
  function flatten(items: TocItem[], depth = 0): { item: TocItem; depth: number }[] {
    return items.flatMap(item => [{ item, depth }, ...flatten(item.subitems ?? [], depth + 1)]);
  }
  async function importFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (input) input.value = '';
    if (!file || busy || closingReader) return;
    busy = true; error = '';
    try {
      const publication = await openPublication(file).catch(e => { throw new Error('EPUB preflight/open: ' + String(e), { cause: e }); });
      let record: BookRecord;
      try {
        const id = await fingerprint(file).catch(e => { throw new Error('Book fingerprint: ' + String(e), { cause: e }); });
        record = { id, title: metadataText(publication.metadata?.title) || file.name.replace(/\.epub$/i, ''),
          author: metadataText(publication.metadata?.author), filename: file.name, data: await file.arrayBuffer() };
        await saveBook(record).catch(e => { throw new Error('Save book: ' + String(e), { cause: e }); });
      } finally { publication.destroy?.(); }
      books = await listBooks().catch(e => { throw new Error('Reload library: ' + String(e), { cause: e }); });
      await showBook(books.find(book => book.id === record.id) ?? record).catch(e => { throw new Error('Open stored book: ' + String(e), { cause: e }); });
    } catch (e) { fail(e); }
    finally { busy = false; }
  }
  async function showBook(book: BookMetadata) {
    error = '';
    if (destroyed) return;
    const session = ReaderSession.tryOpen(readerSessionGate, book.id);
    if (!session) throw new Error('Book is being synchronized; please retry.');
    readerSession = session;
    openingReader = true;
    try {
      const state = await getState(book.id);
      if (destroyed) return;
      current = book;
      reading = state;
      pace = new ReadingPace(state.wordsPerMinute);
      selection = null; controls = false; panel = null; minutes = null;
      await tick();
      if (destroyed) return;
      const bytes = await readBook(book.id);
      if (destroyed) return;
      const publication = await openPublication(new File([bytes], book.filename, { type: 'application/epub+zip' }));
      if (destroyed) { publication.destroy?.(); return; }
      toc = publication.toc ?? [];
      const chapterIndex = new ChapterIndex(publication);
      if (!host) { publication.destroy?.(); throw new Error('Reader host unavailable'); }
      engine = new ReaderEngine(host, publication, $state.snapshot(reading).highlights, {
        relocate: location => {
          if (destroyed || readerSession !== session || !reading || reading.id !== book.id) return;
          reading.cfi = location.cfi;
          const version = ++locationVersion;
          try {
            const position = sectionPosition(location);
            if (!position) { pace.reset(); minutes = null; }
            else {
              reading.wordsPerMinute = pace.observe({ section: position.section, word: position.word, at: performance.now() },
                Boolean(location.forwardPageTurn) && !controls && !selection && !document.hidden);
              minutes = remainingMinutes(position.remaining, reading.wordsPerMinute);
              void chapterIndex.remaining(position).then(words => {
                if (!destroyed && readerSession === session && version === locationVersion && reading?.id === book.id) minutes = remainingMinutes(words, reading.wordsPerMinute);
              });
            }
          } catch { pace.reset(); minutes = null; }
          persist();
        },
        select: value => { if (!destroyed && readerSession === session) { selection = value; if (value) resetPace(); } },
        toggle: () => { if (!destroyed && readerSession === session) toggle(); },
        error: e => { if (!destroyed && readerSession === session) fail(e); },
        annotation: cfi => { if (!destroyed && readerSession === session) { resetPace(); activeAnnotation = cfi; controls = true; panel = 'highlights'; } },
      });
      await engine.start(state.cfi, dark, $state.snapshot(typography));
    } catch (e) {
      await stopReader();
      throw e;
    } finally {
      openingReader = false;
      if (destroyed) await stopReader();
    }
  }
  async function resolveCatalogConflict(selection: BookConflictSelection): Promise<LocalBookConflictResult> {
    if (busy || closingReader || destroyed) return {status:'deferred',reason:'book-busy'};
    const resolver = nativeLocalBookConflictResolver();
    if (!resolver) return {status:'deferred',reason:'review-required'};
    busy = true;
    try {
      const result = await resolver.resolve(selection);
      if (result.status === 'resolved' && !destroyed) {
        const updated = result.book;
        books = books.some(book => book.id === updated.id)
          ? books.map(book => book.id === updated.id ? updated : book)
          : [...books,updated];
      }
      return result;
    } finally { busy = false; }
  }
  async function resolveRemoteCatalogConflict(selection: BookConflictSelection): Promise<RemoteBookConflictResult> {
    if (busy || closingReader || destroyed) return {status:'deferred',reason:'book-busy'};
    const resolver = nativeRemoteBookConflictResolver();
    if (!resolver) return {status:'deferred',reason:'review-required'};
    busy = true;
    try { return await resolver.resolve(selection); }
    finally { busy = false; }
  }
  async function openExisting(book: BookMetadata) {
    if (busy || closingReader) return;
    busy = true;
    try { await showBook(book); } catch (e) { fail(e); }
    finally { busy = false; }
  }
  async function stopReader() {
    const session = readerSession;
    readerSession = undefined; // Reject callbacks from this session before draining.
    ++locationVersion; resetPace();
    const previousEngine = engine;
    engine = undefined;
    current = null; reading = null; selection = null; panel = null; controls = false; activeAnnotation = null;
    try { previousEngine?.dispose(); }
    finally { await session?.close(); }
  }
  async function closeBook() {
    if (busy || exportBusy || closingReader) return;
    closingReader = true;
    try { await stopReader(); } catch (e) { fail(e); }
    finally { closingReader = false; }
  }
  function changeTypography(change: Partial<Typography>) {
    resetPace();
    typography = normalizeTypography({...typography, ...change});
    try { saveTypography($state.snapshot(typography)); engine?.setAppearance(dark, $state.snapshot(typography)); } catch (e) { fail(e); }
  }
  async function exportNote(mode: 'snapshot' | 'native' | 'merge', file?: File) {
    if (!current || !reading || exportBusy) return;
    exportBusy = true; exportMessage = ''; error = '';
    const book = $state.snapshot(current);
    const highlights = $state.snapshot(reading).highlights;
    try {
      if (mode === 'native') exportMessage = await exportToFile(book, highlights);
      else {
        if (file && file.size > 8 * 1024 * 1024) throw new Error('Markdown note exceeds 8 MiB');
        await exportSnapshot(book, highlights, file ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()) : null, file?.name);
        exportMessage = file ? 'Updated copy downloaded. Replace the original only after checking it.' : 'Markdown download requested.';
      }
    } catch (e) { fail(e); }
    finally { exportBusy = false; }
  }
  function updateExisting(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void exportNote('merge', file);
  }
  function highlight() {
    if (!reading || !selection) return;
    if (reading.highlights.some(h => h.cfi === selection?.cfi)) { selection.clear(); selection = null; return; }
    const selected = selection;
    const item: Highlight = { id: crypto.randomUUID(), cfi: selected.cfi, text: selected.text, section: selected.section,
      chapter: selected.chapter, offset: selected.offset, note: '', createdAt: new Date().toISOString() };
    reading.highlights.push(item);
    engine?.add(item);
    selected.clear(); selection = null; persist();
  }
  async function deleteHighlight(item: Highlight) {
    const session = readerSession;
    if (!reading || !session) return;
    // Persist the user's deletion before waiting for the asynchronous renderer.
    reading.highlights = reading.highlights.filter(h => h.id !== item.id);
    persist();
    try { await engine?.remove(item); } catch (e) {
      if (!destroyed && readerSession === session) fail(e);
    }
  }
  function nav(direction: number) { engine?.navigate(direction).catch(fail); }
  function go(target: string) { engine?.goTo(target).then(() => { panel = null; controls = false; }).catch(fail); }
  function key(event: KeyboardEvent) {
    if (!current || (event.target as HTMLElement)?.matches('input, textarea, select, button')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); nav(event.key === 'ArrowLeft' ? -1 : 1); }
    else if (event.key === 'Escape') toggle();
  }
</script>

<svelte:window onkeydown={key} />
<main class:dark>
  {#if !current}
    <section class="library">
      <header><h1>minima</h1><button onclick={() => input?.click()} disabled={busy || closingReader}>Import EPUB</button></header>
      <input type="file" accept=".epub,application/epub+zip" bind:this={input} onchange={importFile} hidden />
      {#if books.length === 0}<p class="empty">Nothing but the book. Import an EPUB to begin.</p>{/if}
      {#each books as book (book.id)}
        <button class="book" onclick={() => openExisting(book)} disabled={busy || closingReader}><strong>{book.title}</strong><span>{book.author}</span></button>
      {/each}
      {#if isTauri()}<RemoteCatalog load={nativeCatalogAvailability} resolve={resolveCatalogConflict} resolveRemote={resolveRemoteCatalogConflict} disabled={busy || closingReader} />{/if}
      <SyncSettings />
    </section>
  {:else}
    <section class="reader" aria-label="Reader">
      <div class="publication" bind:this={host}></div>
      <button class="status" onclick={toggle} aria-label="Toggle reading controls">{minutes === null ? 'Chapter time unavailable' : minutes === 0 ? 'End of chapter' : minutes + ' min left in chapter'}</button>
      {#if controls}
        <header class="reader-top"><button onclick={closeBook} disabled={busy || exportBusy || closingReader}>Library</button><span>{current.title}</span><button onclick={toggle}>Hide</button></header>
        <nav class="reader-tools" aria-label="Reading controls">
          <button onclick={() => nav(-1)}>Previous</button><button onclick={() => nav(1)}>Next</button>
          <button onclick={() => panel = panel === 'toc' ? null : 'toc'}>Contents</button>
          <button onclick={() => panel = panel === 'highlights' ? null : 'highlights'}>Highlights</button>
          <button onclick={() => panel = panel === 'typography' ? null : 'typography'}>Typography</button>
          <button onclick={() => { resetPace(); dark = !dark; engine?.setAppearance(dark, $state.snapshot(typography)); }}>Theme</button>
          <button onclick={() => exportNote('snapshot')} disabled={exportBusy}>Export Markdown</button>
          <button onclick={() => noteInput?.click()} disabled={exportBusy}>Update Markdown copy</button>
          {#if nativeExport}<button onclick={() => exportNote('native')} disabled={exportBusy}>Save to vault</button>{/if}
          <input type="file" accept=".md,text/markdown" bind:this={noteInput} onchange={updateExisting} hidden />
        </nav>
      {/if}
      {#if selection}
        <div class="selection"><button onpointerdown={e => e.preventDefault()} onclick={highlight}>Highlight selection</button></div>
      {/if}
      {#if panel}
        <aside class="panel" aria-label={panel === 'toc' ? 'Contents' : panel === 'typography' ? 'Typography' : 'Highlights'}>
          <header><h2>{panel === 'toc' ? 'Contents' : panel === 'typography' ? 'Typography' : 'Highlights'}</h2><button onclick={() => panel = null}>Close</button></header>
          {#if panel === 'toc'}
            {#each flatten(toc) as {item, depth}}
              <button class="toc" style:padding-left={depth * 16 + 8 + 'px'} onclick={() => go(item.href)}>{item.label}</button>
            {:else}<p>No table of contents.</p>{/each}
          {:else if panel === 'typography'}
            <div class="typography">
              <label>Font <select aria-label="Font" value={typography.font} onchange={e => changeTypography({font: e.currentTarget.value === 'sans' ? 'sans' : 'serif'})}><option value="serif">Serif</option><option value="sans">Sans serif</option></select></label>
              <label>Text size ({typography.size}%) <input aria-label="Text size" type="range" min="80" max="180" step="5" value={typography.size} onchange={e => changeTypography({size: e.currentTarget.valueAsNumber})} /></label>
              <label>Line spacing ({typography.lineHeight.toFixed(2)}) <input type="range" min="1.2" max="2.2" step="0.05" value={typography.lineHeight} onchange={e => changeTypography({lineHeight: e.currentTarget.valueAsNumber})} /></label>
              <label>Page margin ({typography.margin}px) <input type="range" min="12" max="48" step="4" value={typography.margin} onchange={e => changeTypography({margin: e.currentTarget.valueAsNumber})} /></label>
              <button onclick={() => changeTypography(DEFAULT_TYPOGRAPHY)}>Reset typography</button>
            </div>
          {:else if reading}
            {#each reading.highlights as item (item.id)}
              <section class:active={activeAnnotation === item.cfi} class="highlight">
                <button class="quote" onclick={() => go(item.cfi)}>{item.text}</button>
                <small>{item.chapter}</small>
                <textarea aria-label="Personal note" placeholder="Personal note" bind:value={item.note} oninput={persist}></textarea>
                <button onclick={() => deleteHighlight(item)}>Delete</button>
              </section>
            {:else}<p>No highlights yet.</p>{/each}
          {/if}
        </aside>
      {/if}
    </section>
  {/if}
  {#if exportMessage}<div class="notice" role="status">{exportMessage}<button onclick={() => exportMessage = ''}>Dismiss</button></div>{/if}
  {#if busy}<div class="notice" role="status">Opening book…</div>{/if}
  {#if error}<div class="notice error" role="alert">{error}<button onclick={() => error = ''}>Dismiss</button></div>{/if}
</main>
