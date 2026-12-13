<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { isTauri } from '@tauri-apps/api/core';
  import RemoteCatalog from './RemoteCatalog.svelte';
  import SyncSettings from './SyncSettings.svelte';
  import SyncStatus from './SyncStatus.svelte';
  import { openPublication, ReaderEngine, metadataText, type Selection } from './lib/engine';
  import { nativeLibrary } from './lib/native-library';
  import { syncSettings, type SyncSettingsSnapshot } from './lib/sync/provider-session';
  import {
    ForegroundSessionOwner,
    type ForegroundStateSnapshot,
  } from './lib/sync/foreground-session';
  import { nativeForegroundPorts } from './lib/sync/native-coordinator';
  import {
    mapForegroundStatus,
    type ForegroundProviderView,
    type ForegroundRunView,
    type ForegroundStatusSnapshot,
    type ForegroundStatusView,
    type JournalScope,
    type JournalSuccessView,
    type StatusReason,
  } from './lib/sync/foreground-status';
  import { nativeJournalRepository } from './lib/sync/native-repository';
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

  // The application-owned foreground session of this library lives above the
  // library/reader branch: opening a book or closing the settings surface neither
  // destroys nor restarts the run (`FR-01`).
  //
  // The seam for the settings lifecycle is deliberately narrow: `refreshForegroundSettings`
  // re-reads the credential-free snapshot after a setup change, `syncStatusView` carries the
  // single derived state, `syncDisabledReason` carries the reason the explicit action is
  // unavailable, and `startForegroundSync`/`cancelForegroundSync` are the only two actions.
  // The settings panel never owns a run.
  let syncSnapshot = $state<SyncSettingsSnapshot | null>(null);
  let syncSnapshotReady = $state(false);
  // A settings lifecycle operation is in flight: the foreground action is gated
  // so no acquisition can race the revocation of the changing configuration.
  let syncTransition = $state(false);
  let foregroundState = $state<ForegroundStateSnapshot | null>(null);
  let preparationComposed = $state(false);
  let foregroundOwner: ForegroundSessionOwner | null = null;
  let foregroundUnsubscribe: (() => void) | null = null;

  const foregroundRun = $derived.by<ForegroundRunView | null>(() => {
    const state = foregroundState;
    if (!state) return null;
    if (state.phase === 'admitted') {
      return { phase: 'admitted', cancelRequested: state.cancelRequested };
    }
    if (state.phase === 'finished' && state.outcome) {
      return { phase: 'finished', outcome: state.outcome };
    }
    return null;
  });

  const foregroundProvider = $derived.by<ForegroundProviderView | null>(() => {
    const record = syncSnapshot?.provider;
    if (!record) return null;
    return {
      kind: record.kind,
      destination: record.destination,
      active: record.active,
      verification: record.verification,
      credentialPresent: record.credentialPresent,
    };
  });

  // The scope of the current configuration: the acquired run owns it, and before the
  // first run the persisted completion carries it (`FR-16`).
  const foregroundScope = $derived.by<JournalScope | null>(() =>
    foregroundState?.scope ?? syncSnapshot?.lastSuccess?.scope ?? null,
  );

  const foregroundLastSuccess = $derived.by<JournalSuccessView | null>(() =>
    foregroundState?.outcome?.lastSuccess ?? syncSnapshot?.lastSuccess ?? null,
  );

  const foregroundStatus = $derived.by<ForegroundStatusSnapshot>(() => ({
    runtime: isTauri() ? 'supported' : 'unsupported',
    secureStorage: syncSnapshot?.secureStorage ?? 'unavailable',
    provider: foregroundProvider,
    consent: syncSnapshot?.consent ? 'recorded' : 'missing',
    preparation: preparationComposed ? 'composed' : 'missing',
    run: foregroundRun,
    pending: foregroundState?.progress?.pending === true,
    currentScope: foregroundScope,
    lastSuccess: foregroundLastSuccess,
  }));

  const syncStatusView = $derived.by<ForegroundStatusView>(() => {
    const view = mapForegroundStatus(foregroundStatus);
    // A lifecycle transition is not a state of its own: the action is gated and
    // the fixed reason says why, without claiming a configuration that is
    // being replaced.
    if (!syncTransition) return view;
    return { ...view, reason: 'contention' };
  });

  /** The reason the explicit action is unavailable, or null when it may be used. */
  const syncDisabledReason = $derived.by<StatusReason | null>(() => {
    // A transition in flight gates the action even when the configuration
    // behind it still looks eligible.
    if (syncTransition) return 'contention';
    const view = syncStatusView;
    if (view.state === 'disabled' || view.state === 'needs authorization') return view.reason;
    return null;
  });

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
    // The immutable publication preparation is composed by the native coordinator, so
    // its local source decides whether the foreground action can be offered at all.
    preparationComposed = nativeJournalRepository() !== undefined && nativeLibrary() !== undefined;
    void refreshForegroundSettings();
    document.addEventListener('visibilitychange', resetPace);
    window.addEventListener('blur', resetPace);
    return () => {
      destroyed = true;
      // Opening may still be migrating a legacy row; its finally block owns cleanup.
      if (!openingReader) void stopReader().catch(fail);
      foregroundUnsubscribe?.();
      foregroundUnsubscribe = null;
      // Disposal invalidates the observers, requests cancellation and awaits the
      // settlement of the admitted run.
      void foregroundOwner?.dispose();
      document.removeEventListener('visibilitychange', resetPace);
      window.removeEventListener('blur', resetPace);
    };
  });

  /**
   * Reads the credential-free settings snapshot. Native only: the browser preview
   * never reaches a synchronization command. The read starts no provider traffic; it
   * exists so the status can tell an absent setup from a retained inactive one and
   * so the admission watermark survives a restart.
   */
  async function refreshForegroundSettings(): Promise<void> {
    if (!isTauri()) return;
    const result = await syncSettings.read();
    if (destroyed) return;
    if (result.status === 'unavailable') return;
    if (result.status === 'error') {
      // Without a snapshot no provider state is known, so the surface stays closed
      // instead of claiming a state it cannot read.
      syncSnapshotReady = false;
      return;
    }
    syncSnapshot = result.value;
    syncSnapshotReady = true;
    ensureForegroundOwner(result.value.admissionWatermark ?? '0');
  }

  /**
   * Constructs the one application-owned session of this library. The owner and its
   * ports are built once, never per click or per render: the admission correlation
   * generator advances above the native watermark it was created with.
   */
  function ensureForegroundOwner(admissionWatermark: string): void {
    if (foregroundOwner) return;
    const owner = new ForegroundSessionOwner(nativeForegroundPorts(admissionWatermark));
    foregroundOwner = owner;
    foregroundUnsubscribe = owner.subscribe(snapshot => { foregroundState = snapshot; });
  }

  /** Starts the one explicit foreground action; a duplicate start coalesces. */
  function startForegroundSync(): void {
    const owner = foregroundOwner;
    // A lifecycle transition gates the action: an acquisition now would race
    // the revocation of the configuration that is changing.
    if (!owner || syncTransition) return;
    void owner.start().catch((reason: unknown) => {
      // The owner resolves every run with a terminal outcome; a rejection here means
      // the session was disposed, so the surface keeps its last snapshot.
      console.error('Minima:', reason);
    });
  }

  /** Requests cooperative cancellation of the admitted run. */
  function cancelForegroundSync(): void {
    foregroundOwner?.cancel();
  }

  /**
   * Begins a settings lifecycle change.
   *
   * The foreground action is gated synchronously, before the native operation
   * runs, so no acquisition can be admitted against the configuration that is
   * about to be revoked. The observers are detached and the admitted run is
   * cancelled and settled before the native operation changes the
   * configuration, so a stale completion cannot report success or write the
   * status (`FR-13`, `FR-26`).
   */
  async function beginSyncSettingsChange(): Promise<void> {
    syncTransition = true;
    const owner = foregroundOwner;
    foregroundUnsubscribe?.();
    foregroundUnsubscribe = null;
    foregroundOwner = null;
    foregroundState = null;
    if (owner) await owner.dispose();
  }

  /**
   * Ends a settings lifecycle change.
   *
   * The native settings are re-read on every terminal, including a native
   * error, so a revoked or half-applied setup is never left on the surface as
   * an active one. The transition is cleared afterwards, so the action is
   * offered again against the configuration the native reports.
   */
  async function endSyncSettingsChange(): Promise<void> {
    try {
      await refreshForegroundSettings();
    } catch (reason) {
      // Without a snapshot no provider state is known, so the surface stays
      // closed instead of claiming a state it cannot read.
      console.error('Minima:', reason);
      syncSnapshotReady = false;
    } finally {
      syncTransition = false;
    }
  }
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
    // The library surface is visible again: re-read the credential-free snapshot so
    // the status cannot contradict a setup change made while the reader was open.
    void refreshForegroundSettings();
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
      <SyncSettings
        foregroundReason={syncDisabledReason}
        onbeforechange={beginSyncSettingsChange}
        onchanged={endSyncSettingsChange}
      />
      {#if !isTauri() || syncSnapshotReady}
        <SyncStatus
          status={syncStatusView}
          outcome={foregroundState?.outcome ?? null}
          progress={foregroundState?.progress ?? null}
          running={foregroundState?.phase === 'admitted'}
          disabledReason={syncDisabledReason}
          onstart={startForegroundSync}
          oncancel={cancelForegroundSync}
        />
      {/if}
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
