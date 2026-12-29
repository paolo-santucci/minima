<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { isTauri } from '@tauri-apps/api/core';
  import SyncChoices, { type AnnotationFlow } from './SyncChoices.svelte';
  import { lifecycleRowActions, type LifecycleRequest } from './lib/sync/catalog-actions';
  import ResumeReview from './ResumeReview.svelte';
  import AppearancePanel from './AppearancePanel.svelte';
  import { conflictedHighlights } from './lib/sync/annotation-review';
  import type { ResumeReviewResult, ResumeSelection } from './lib/sync/resume-review';
  import SettingsPage, { type SettingsEntry } from './SettingsPage.svelte';
  import ExportMenu from './ExportMenu.svelte';
  import MapSettings from './MapSettings.svelte';
  import NoteSettings from './NoteSettings.svelte';
  import QuoteSettings from './QuoteSettings.svelte';
  import { ExportSettings } from './lib/export-settings.svelte';
  import ExportSheet, { type ExportAction } from './ExportSheet.svelte';
  import { readBookDetails } from './lib/book-details';
  import { draftNote } from './lib/new-note';
  import { NO_VAULT, readVault, type VaultState } from './lib/vault';
  import { exportQuote } from './lib/quote-export';
  import { renderQuoteNote } from './lib/quote-note';
  import { exportToVault, type CoverSource } from './lib/vault-export';
  import { draftMap, exportMap } from './lib/map-export';
  import {
    buildRemovedBooks,
    journalRemovedBooks,
    planRestore,
    type JournalRemovedBook,
    type RemovedBookRow,
  } from './lib/sync/removed-books';
  import type { CloudCleanup } from './lib/sync/cloud-cleanup';
  import { cloudContents } from './lib/sync/cloud-contents';
  import { remoteCatalog as journalCatalog, type RemoteCatalogEntry } from './lib/sync/remote-catalog';
  import SyncDetails from './SyncDetails.svelte';
  import SyncTechnical from './SyncTechnical.svelte';
  import { loadSentJournal, saveSentJournal, unsentChanges } from './lib/sync/sent-journal';
  import { syncChoices } from './lib/sync/sync-choices';
  import { syncFacts, syncOverview, type OverviewAction } from './lib/sync/sync-overview';
  import { openPublication, ReaderEngine, FoliateLocatorValidator, metadataText, type Selection } from './lib/engine';
  import { nativeLibrary } from './lib/native-library';
  import { nativeStateRepository } from './lib/native-state';
  import {
    admissionRequestIds,
    syncForeground,
    syncSettings,
    status as syncAvailability,
    type ProviderSession,
    type SyncSettingsSnapshot,
  } from './lib/sync/provider-session';
  import {
    applyShelfFacts,
    type CatalogAvailability,
    type CatalogAvailabilityEntry,
    type ShelfFacts,
  } from './lib/sync/catalog-availability';
  import {
    planLifecycleConfirmation,
    type LifecycleAction,
    type LifecycleConfirmationPlan,
  } from './lib/sync/content-lifecycle';
  import {
    reasonMessage,
    UNCHANGED_MESSAGE,
    type Expected,
    type MaterializationReport,
    type Outcome,
  } from './lib/sync/materialization-contract';
  import {
    MATERIALIZATION_REFRESH_MESSAGE,
    MATERIALIZATION_RELEASE_MESSAGE,
    type MaterializationSession,
  } from './lib/sync/materialization-session';
  import { readCancellablePublication } from './lib/sync/publication-read';
  import { nativeBinaryTransport } from './lib/sync/native-http';
  import { DropboxPublicationObjects, WebDavPublicationObjects } from './lib/sync/publication-providers';
  import {
    ForegroundSessionOwner,
    type ForegroundStateSnapshot,
  } from './lib/sync/foreground-session';
  import { cleanupScope, nativeCloudCleanup, nativeCloudDownloadParts, nativeCoverPass, nativeForegroundPorts } from './lib/sync/native-coordinator';
  import { CloudDownloads, type CloudCardState, type CloudDownloadPorts, type CloudNotice } from './lib/sync/cloud-download';
  import { REASON_MESSAGES } from './lib/sync/materialization-contract';
  import { projectForeground, projectReceived, type ForegroundProjectionPorts, type LendBook, type ProjectionControl } from './lib/sync/foreground-projection';
  import { changedMarks, withReceived, type ReceivedHighlights } from './lib/received-highlights';
  import {
    currentJournalSuccess,
    foregroundReasonMessage,
    mapForegroundStatus,
    type ForegroundProviderView,
    type ForegroundRunView,
    type ForegroundStatusSnapshot,
    type ForegroundStatusView,
    type JournalScope,
    type JournalSuccessView,
    type StatusReason,
  } from './lib/sync/foreground-status';
  import { nativeJournalRepository, nativeMaterializationIpc } from './lib/sync/native-repository';
  import { librarySyncLine, readerSyncState, syncMark } from './lib/sync/sync-line';
  import { libraryRefresh } from './lib/library-refresh';
  import { shelfLoader } from './lib/shelf-loader';
  import type { ShelfEntry, ShelfKey } from './lib/shelf';
  import { copiesOf } from './lib/duplicate-books';
  import type { MergeOutcome } from './lib/merge-copies';
  import { emptyJournal } from './lib/sync/journal';
  import { metadataOf } from './lib/library-repository';
  import { backfillCatalogMetadata, coverShelf, fingerprint, listBooks, importLocalBook, openReaderSession, nativeCatalogAvailability, nativeMaterializationSession, nativeLocalBookConflictResolver, nativeRemoteBookConflictResolver, readingMarks, bookActions, nativeMergeCopies, settings } from './lib/storage';
  import { bookActionModel, type BookActionOutcome, type BookMenuRow, type ClearPlan } from './lib/book-actions';
  import { storedFraction, type BookMarks } from './lib/reading-marks';
  import type { BookConflictSelection } from './lib/sync/book-conflict';
  import type { LocalBookConflictResult } from './lib/sync/local-book-conflict';
  import type { RemoteBookConflictResult } from './lib/sync/remote-book-conflict';
  import { type BookMetadata, type LibraryEntry, type ReadingState, type Highlight, type TocItem } from './lib/model';
  import { planHighlight, finishMerge, type HighlightPlan, type MergeResult, type MergeRefusal } from './lib/highlight-merge';
  import { type PendingAnnotationChange, shownHighlights as applyPending, committedHighlights, heldIds } from './lib/annotation-pending';
  import { sectionPosition } from './lib/chapter-time';
  import { remainingMinutes } from './lib/reading-time';
  import ReaderNotices from './ReaderNotices.svelte';
  import SaveLine from './SaveLine.svelte';
  import Icon from './Icon.svelte';
  import BookMap from './BookMap.svelte';
  import HighlightActionsSheet from './HighlightActionsSheet.svelte';
  import BookCover from './BookCover.svelte';
  import BookCard from './BookCard.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import BookActionsSheet from './BookActionsSheet.svelte';
  import LibraryGrid from './LibraryGrid.svelte';
  import { arrangeLibrary } from './lib/library-view';
  import { loadLibraryView, saveLibraryView } from './lib/library-view-preference';
  import type { LibraryView } from './lib/library-view';
  import MetadataSheet from './MetadataSheet.svelte';
  import ViewSheet from './ViewSheet.svelte';
  import SeriesFolder from './SeriesFolder.svelte';
  import { sectionToSetUp, type ExportKind, type ExportSection } from './lib/export-setup';
  import { exportStrings } from './lib/export-strings';
  import { strings, settingsStrings, annotationStrings } from './lib/strings';
  import { readerStrings } from './lib/reader-strings';
  import { syncStrings } from './lib/sync/sync-strings';
  import SelectionBar, { type SelectionBarAction } from './SelectionBar.svelte';
  import NoteSheet from './NoteSheet.svelte';
  import type { CardAnchor } from './lib/anchored-card';
  import type { AnnotationTarget } from './lib/engine';
  import { setupState } from './lib/sync/sync-section';
  import type { MetadataChanges } from './lib/metadata-edit';
  import { topLibraryLayer, type LibraryLayers } from './lib/back-stack';
  import { downloadAdmission } from './lib/sync/download-admission';
  import { followHighlightLinks, type HighlightLink } from './lib/highlight-link';
  import { lastReadWhere, loadLastRead, saveLastRead, type LastRead, relocatedLastRead } from './lib/last-read';
  import { loadReadingFonts, type ReadingFonts } from './lib/reading-fonts';
  import { batteryText, clockText, DEFAULT_PAGE_EXTRAS, loadPageExtras, normalizePageExtras, savePageExtras, volumeKeysTurnPages, type PageExtras } from './lib/page-extras';
  import { hideSystemBars, matchSystemBars } from './lib/system-bars';
  import { followVolumeKeys, shellVolumeKeys, type VolumeKey } from './lib/volume-keys';
  import { chapterPosition, type MapFilter } from './lib/book-map';
  import { keyAction } from './lib/page-keys';
  import { followBackButton } from './lib/back-button';
  import { onBackButtonPress } from '@tauri-apps/api/app';
  import { loadStatusMode, nextStatusMode, saveStatusMode, statusLabel, statusShort, statusText, type StatusMode } from './lib/status-line';
  import { motionFor, motionVariables } from './lib/motion';
  import { ReaderSession, type SaveStatus } from './lib/reader-session';
  import { answeredPositions, rememberAnswer } from './lib/resume-answers';
  import { planResume, ResumeLocator, startLocator, type ResumePlan } from './lib/reader-resume';
  import { importFiles, type ImportPorts, type ImportReport } from './lib/publication-import';
  import { importSummary } from './lib/import-summary';
  import { ReadingPace } from './lib/reading-pace';
  import { chapterOpenings } from './lib/chapter-openings';
  import { noteKey } from './lib/input-modality';
  import { ChapterIndex, tocSections } from './lib/chapter-index';
  import {
    chooseTheme, cssVariables, defaultAppearance, isEink, loadAppearance, resolveAppearance, saveAppearance, setEink, setFollowSystem,
    type AppearanceName, type AppearancePreference,
  } from './lib/appearance';
  import { DEFAULT_TYPOGRAPHY, loadTypography, pageLayout, saveTypography, normalizeTypography, type Typography } from './lib/typography';
  import {
    exportOutcomeMessage,
    exportSnapshot,
    exportToFile,
    noteDelivery,
    readNoteFile,
    saveCopy,
    shareBookNote,
    type ExportOutcome,
    type NoteDelivery,
  } from './lib/obsidian-export';

  /** The one shelf. Written only by the refresh owner's `publish` port. */
  let shelfEntries = $state.raw<ShelfEntry[]>([]);
  /** The books on this device, which alone can be read, changed or removed. */
  const books = $derived(shelfEntries.flatMap(item => item.origin === 'local' ? [item.entry] : []));
  /** What the catalog section and the book menu need to know about the shelf (FR-22, FR-23). */
  const shelfFacts = $derived<ShelfFacts>({
    shelfIds: new Set(shelfEntries.map(item => item.bookId)),
  });
  /** The reading mark of each book. Loaded beside the shelf, which never waits for it. */
  let marks = $state.raw<ReadonlyMap<string, BookMarks>>(new Map());
  let marksSequence = 0;
  /** Only the newest load applies; a failed one keeps the previous marks, which are peripheral. */
  async function reloadMarks(): Promise<void> {
    const sequence = ++marksSequence;
    try {
      const next = await readingMarks();
      if (!destroyed && sequence === marksSequence) marks = next;
    } catch (e) { console.error('Minima: reading marks unavailable', e); }
  }
  const NO_MARKS: BookMarks = { mark: { kind: 'none' }, highlights: 0, notes: 0, finishedBasis: [] };
  /** The device's grouping and sort choice (FR-20). */
  let libraryView = $state(loadLibraryView());
  let viewOpen = $state(false);
  let viewButton = $state<HTMLButtonElement>();
  const arranged = $derived(arrangeLibrary(shelfEntries.map(item => item.book), libraryView));
  const entriesByKey = $derived(new Map(shelfEntries.map(item => [item.key, item])));
  /** The key of the series whose folder is open. */
  let openSeries = $state<string | null>(null);
  const seriesCards = $derived(arranged.flatMap(group => group.cards)
    .flatMap(card => card.kind === 'series' ? [card] : []));
  const openFolder = $derived(seriesCards.find(card => card.key === openSeries));
  /** The open folder's members, kept when it dissolves so the survivor can be found. */
  let lastFolderMembers: string[] = [];
  $effect(() => { if (openFolder) lastFolderMembers = openFolder.books.map(book => book.id); });
  /** The focus targets of last resort (FR-36). */
  let continueButton = $state<HTMLButtonElement>();
  let importButton = $state<HTMLButtonElement>();
  /** The folder cards on the shelf by series key, to return the focus to one. */
  const folderCards = new Map<string, HTMLButtonElement>();
  let current = $state<BookMetadata | null>(null);
  let reading = $state<ReadingState | null>(null);
  let host = $state<HTMLElement>();
  let input = $state<HTMLInputElement>();
  let engine: ReaderEngine | undefined;
  /** @font-face CSS for the bundled reading fonts; empty until loaded, and the system fallbacks read meanwhile. */
  let readingFonts: ReadingFonts | null = null;
  // Device-local cover thumbnails (LIB-003): object URLs owned by the shelf, by shelf key.
  // A book without one shows its typographic cover.
  const covers = coverShelf();
  let coverUrls = $state<Record<string, string | null>>({});
  /** The device thumbnail of a book on this shelf; an evicted book keeps it, a cloud card has none. */
  async function loadCover(key: ShelfKey): Promise<void> {
    const url = await covers.url(key);
    if (destroyed) return;
    coverUrls = { ...coverUrls, [key]: url ?? coverUrls[key] ?? null };
  }
  /** Makes the library thumbnail of a book that has none; a failure keeps the typographic cover. */
  async function rememberCover(id: string, cover: () => Promise<Blob | null>): Promise<void> {
    const made = await covers.remember(id, cover);
    if (made && !destroyed) await loadCover(id);
  }
  const askedCovers = new Set<string>();
  $effect(() => {
    for (const item of shelfEntries) {
      if (askedCovers.has(item.key)) continue;
      askedCovers.add(item.key);
      void untrack(() => loadCover(item.key));
    }
  });
  const loadShelf = shelfLoader({
    list: listBooks,
    // The preview has no journal: its shelf is the books it holds.
    journal: nativeJournalRepository() ?? { loadObserved: async () => ({ revision: 0, journal: emptyJournal(), observed: {}, pending: false }) },
  });
  let busy = $state(false);
  /** Which file of an import is being read; empty when none is. */
  let importProgress = $state('');
  let error = $state('');
  let exportOutcome = $state<ExportOutcome | null>(null);
  let exportBusy = $state(false);
  let noteInput = $state<HTMLInputElement>();
  /** Null until the native side has told. */
  let delivery = $state<NoteDelivery | null>(isTauri() ? null : 'download');
  /** Shared by the export menus of Settings; read each time Settings opens, so moving between its levels keeps it. */
  const exportSettings = new ExportSettings(settings, exportStrings);
  let controls = $state(false);
  /** The open panel; Export is a sheet over the book map (bible §6.3.1), tracked apart so it can be the topmost layer. */
  let panel = $state<'toc'|'highlights'|'appearance'|'sync'|null>(null);
  let exportOpen = $state(false);
  let exportAnchor = $state.raw<HTMLElement>();
  /** The library book the export sheet acts on; null for the open book. */
  let exportBook = $state.raw<BookMetadata | null>(null);
  /** The vault as the open export sheet knows it; null while it is read. */
  let vault = $state<VaultState | null>(null);
  let notesFolder = $state('');
  let canvasFolder = $state('');
  /** The open book's declared cover. */
  let openCover: CoverSource = async () => null;
  /** The section each contents entry of the open book points to. */
  let openSections: ReadonlyMap<string, number> = new Map();
  /** What an export takes from the publication beside its catalog row. */
  interface ExportSource { highlights: Highlight[]; toc: TocItem[]; sections: ReadonlyMap<string, number>; cover: CoverSource }
  const PANEL_TITLES = { toc: readerStrings.contents, highlights: readerStrings.highlights, appearance: readerStrings.appearance, sync: readerStrings.synchronization } as const;
  let toc = $state<TocItem[]>([]);
  let selection = $state<Selection|null>(null);
  let minutes = $state<number|null>(null);
  let pagesLeft = $state<number|null>(null);
  /** The current chapter's title and the reader's share of the book, for the controls' position row. */
  let chapterLabel = $state('');
  let chapterHref = $state<string | null>(null);
  /** The map's filter while it is open through Contents; the Highlights door always filters to highlights. */
  let mapFilter = $state<'everything' | 'chapters'>('everything');
  const mapOpen = $derived(panel === 'toc' || panel === 'highlights');
  let bookFraction = $state(0);
  let statusMode = $state<StatusMode>(loadStatusMode());
  let bookMap = $state<BookMap>();
  let extras = $state<PageExtras>(loadPageExtras());
  let now = $state(new Date());
  let batteryLevel = $state<number | null>(null);
  /** Battery is offered only where the WebView reports a level (Chromium-based WebViews do). */
  const batterySupported = typeof navigator !== 'undefined' && 'getBattery' in navigator;
  const statusLine = $derived(statusText(statusMode, minutes, pagesLeft));
  /** The book map's short form, `12 min left` (bible §6.3). */
  const statusBrief = $derived(statusShort(statusMode, minutes, pagesLeft));
  let appearancePreference = $state<AppearancePreference>(loadAppearance());
  let systemDark = $state(false);
  /** `prefers-contrast: more` raises muted ink to full ink (bible §4.1). */
  let moreContrast = $state(false);
  /** `prefers-reduced-motion: reduce` removes all motion (bible §2, §7). */
  let reducedMotion = $state(false);
  const appearance = $derived(resolveAppearance(appearancePreference, systemDark));
  const eink = $derived(isEink(appearance));
  let typography = $state<Typography>({...DEFAULT_TYPOGRAPHY});
  /** The layout the open page has; a scrolled chapter has no pages to count (bible §4.5). */
  const scrolledPage = $derived(pageLayout(appearance, typography) === 'scroll');
  /** Value and action, so a screen reader hears what a tap does (bible §11). */
  const statusName = $derived(scrolledPage ? statusLine : statusLabel(statusMode, minutes, pagesLeft));
  let locationVersion = 0;
  let activeAnnotation = $state<string|null>(null);
  /** The highlight a tap or right-click targeted: the Selection bar sits beside it until it is dismissed. */
  let barHighlight = $state.raw<AnnotationTarget | null>(null);
  /** A change shown on the page whose save waits for its toast to end (bible §6.4, §6.7). */
  let pending = $state.raw<PendingAnnotationChange | null>(null);
  /** The fixed notice of a refused merge. It shares the toast slot with `pending` and offers no action. */
  let refusal = $state<string | null>(null);
  /** What the page and the book map show: the saved highlights with the pending change applied. */
  const shownHighlights = $derived(reading ? applyPending(reading.highlights, pending) : []);
  const quoteActions = $derived<readonly SelectionBarAction[]>(delivery ? ['export-quote'] : []);
  const selectionActions = $derived<readonly SelectionBarAction[]>(['highlight', 'add-note', ...quoteActions]);
  /** The bar beside a highlight offers Edit note when it has a note and Add note when it has none. */
  const highlightActions = $derived<readonly SelectionBarAction[]>([
    (shownHighlights.find(h => h.cfi === barHighlight?.cfi)?.note ?? '').trim() === '' ? 'add-note' : 'edit-note',
    ...quoteActions,
    'remove',
  ]);
  /** The highlight the note sheet edits and the note it opened with; the sheet owns the draft after that. */
  /** The map card whose actions are open. */
  let cardActions = $state.raw<Highlight | null>(null);
  let noteTarget = $state.raw<{ id: string; note: string; anchor: CardAnchor | undefined } | null>(null);
  let noteSheet = $state<ReturnType<typeof NoteSheet>>();
  let toast = $state<HTMLElement | null>(null);
  /** The toast waits while the pointer or the keyboard is on it, so Undo cannot vanish from under either. */
  /** Window y of the toast's bottom edge, 0 when none shows: the Selection bar keeps below it (bible §6.4). */
  let toastBottom = $state(0);
  let toastHeight = $state(0);
  // Read after the DOM update: the banners above the toast and its own wrapping both move its bottom edge.
  $effect(() => {
    void toastHeight; void saveStatus.kind; void resumeFallback;
    toastBottom = (pending || refusal) && toast ? toast.getBoundingClientRect().bottom : 0;
  });
  let toastHovered = $state(false);
  let toastFocused = $state(false);
  let readerSession: ReaderSession | undefined;
  // Durability of the newest captured position of the open session. The listener is
  // owned by that session: stopReader removes it before the lease is released.
  let saveStatus = $state<SaveStatus>({ kind: 'idle' });
  let stopSaveStatus: (() => void) | undefined;
  let resumeFallback = $state(false);
  let openingReader = false;
  /** The library was listed once: before that, a book that is not on it may still be on the device. */
  let shelfRead = $state(false);
  /** A link opened from a note, until it can be followed. */
  let openedLink = $state.raw<HighlightLink | null>(null);
  /** The highlight the book being opened goes to; it outlives the question about the reading position. */
  let linkedHighlight: string | null = null;
  let closingReader = $state(false);
  let destroyed = false;
  /** The one tapped download (FR-13 to FR-20), built on the first tap after a settings change. */
  let cloud: CloudDownloads | null = null;
  /** Counts its state changes, so the cards read them again. */
  let cloudRevision = $state(0);
  /** The toast of a download or an import (bible §6.6, §6.7); one at a time. */
  let libraryToast = $state('');
  const admitDownload = downloadAdmission({
    isAvailable: () => !!syncSnapshot?.provider?.active && !syncTransition && navigator.onLine,
    nextRequestId: nextAdmissionRequestId,
    foreground: syncForeground,
  });

  /**
   * Nothing else is open: a finished download must not take the focus from it (FR-14, FR-23). The
   * explicit layer stack answers it; only the folder and the cloud panel leave the library usable.
   */
  function canOpenDownload(): boolean {
    const layer = topLibraryLayer(libraryLayers);
    return !destroyed && !current && !busy && !openingReader && !closingReader && !syncTransition && !lifecycleBusy
      && (layer === null || layer === 'series-folder' || layer === 'sync-panel');
  }

  function cloudNotice(notice: CloudNotice): void {
    if (typeof notice === 'object') { libraryToast = REASON_MESSAGES[notice.deferred]; return; }
    libraryToast = {
      'download-cancelled': strings.downloadCancelled,
      'another-downloading': strings.anotherDownloading,
      offline: strings.offlineNotOnDevice,
      'cannot-download-yet': strings.cannotDownloadYet,
      unsupported: strings.cannotOpen,
      'removed-book': strings.removedBook,
      'admission-busy': strings.storageBusy,
    }[notice];
  }

  function cloudDownloads(): CloudDownloads {
    if (cloud) return cloud;
    cloud = new CloudDownloads({
      ...nativeCloudDownloadParts(),
      admit: admitDownload,
      canOpen: canOpenDownload,
      openBook: id => {
        const book = books.find(held => held.id === id);
        if (book) void openExisting(book);
      },
      reloadShelf: async () => {
        await shelfRefresh.reload();
        void shelfRefresh.requestFill();
      },
      notify: cloudNotice,
    });
    cloud.subscribe(() => { cloudRevision += 1; });
    return cloud;
  }

  function tapCloudBook(item: Exclude<ShelfEntry, { origin: 'local' }>): void {
    libraryToast = '';
    cloudDownloads().tap(item);
  }

  function downloadState(key: ShelfKey): CloudCardState | undefined {
    void cloudRevision;
    return cloud?.state(key);
  }

  /** Orders every shelf listing and metadata fill of this application (FR-05 to FR-08). */
  const shelfRefresh = libraryRefresh({
    list: loadShelf,
    fill: backfillCatalogMetadata,
    publish: publishShelf,
    failed: (stage, e) => {
      if (stage === 'list') { fail(e); return; }
      console.error('Minima: catalog metadata backfill failed', e);
      if (!destroyed) error = strings.detailsNotRead;
    },
    isCancelled: () => destroyed,
  });
  /**
   * The one writer of the shelf. A new list can take away the card that had the focus: an open
   * folder that drops below two books closes (FR-27), and the sheet goes with its book (EC-14).
   * A confirmed lifecycle action restores the focus itself, so it is left to move it once.
   */
  function publishShelf(entries: ShelfEntry[]): void {
    const sheetBook = bookActionsKey;
    shelfEntries = entries;
    void reloadMarks();
    const listed = new Set(entries.map(item => item.key));
    const sheetGone = sheetBook !== null && !listed.has(sheetBook);
    if (sheetGone) bookActionsKey = null;
    if (editing && !listed.has(editing.id)) editing = null;
    const dissolved = openSeries !== null && !openFolder;
    if (dissolved) openSeries = null;
    if (lifecycleBusy && lifecyclePlan) return;
    if (dissolved) {
      void tick().then(() => {
        // A pending question is a modal dialog: it keeps the focus, wherever the folder went.
        if (!lifecyclePlan && !pendingClear && !pendingMerge && !resume && !editing) focusBook(lastFolderMembers.find(id => listed.has(id)) ?? '', { preventScroll: true });
      });
    } else if (sheetGone && openSeries === null && !viewOpen) {
      void tick().then(() => {
        if (document.activeElement === document.body) focusBook(sheetBook, { preventScroll: true });
      });
    }
  }
  /**
   * Focuses a book where the library shows it now: its cover, else the folder card holding it,
   * else Continue reading, else View, else Import EPUB, the only control of an empty library.
   */
  function focusBook(id: string, options?: FocusOptions): void {
    const series = seriesCards.find(card => card.books.some(book => book.id === id));
    const targets = [libraryRows[id], series && folderCards.get(series.key), continueButton, shelfEntries.length ? viewButton : undefined, importButton];
    targets.find(target => target?.isConnected)?.focus(options);
  }
  let pace = new ReadingPace();
  const resetPace = () => pace.reset();
  const exportView = $derived(exportOutcome ? exportOutcomeMessage(exportOutcome) : null);
  /** The merged note a denied or unavailable export carries, offered as a download. */
  const exportCopy = $derived(exportOutcome && 'copy' in exportOutcome ? exportOutcome.copy : null);
  const importPorts: ImportPorts = {
    open: async file => {
      const publication = await openPublication(file);
      return {
        title: metadataText(publication.metadata?.title) || file.name.replace(/\.epub$/i, ''),
        author: metadataText(publication.metadata?.author),
        cover: async () => await publication.getCover?.() ?? null,
        destroy: () => publication.destroy?.(),
      };
    },
    read: file => file.arrayBuffer(),
    fingerprint: bytes => fingerprint(new Blob([bytes])),
    store: importLocalBook,
    keepCover: rememberCover,
  };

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
  /** The sync details behind the line under the header (bible §6.6); App owns it, Settings never mirrors it. */
  let syncPanelOpen = $state(false);
  let syncLineButton = $state<HTMLButtonElement>();
  let syncPanelElement = $state<HTMLElement>();
  let syncSnapshotReady = $state(false);
  /** The last settings read failed; the Settings page says so instead of drawing rows. */
  let syncUnreadable = $state(false);
  /** The Settings page (bible §6.8) is open, over the library or the open book. */
  let settingsOpen = $state(false);
  let settingsPage = $state<ReturnType<typeof SettingsPage>>();
  /** An export asked for the vault: Settings goes to it once it is shown. */
  let vaultWanted = false;
  /** The level Settings opens at. */
  let settingsEntry = $state<SettingsEntry>('page');
  /** Settings was opened by an export: closing it goes back to the export sheet. */
  let exportAfterSettings = false;
  let exportMenu = $state<ReturnType<typeof ExportMenu>>();
  const exportTitles: Record<ExportKind, string> = { note: exportStrings.noteSection, map: exportStrings.mapSection, quote: exportStrings.quoteSection };
  let gearButton = $state<HTMLButtonElement>();
  /** The browser preview has no provider: computed once, it never changes while the page lives. */
  const settingsPreview = syncAvailability().status === 'unavailable';
  // A settings lifecycle operation is in flight: the foreground action is gated
  // so no acquisition can race the revocation of the changing configuration.
  let syncTransition = $state(false);
  let settingsGeneration = 0;
  let foregroundState = $state<ForegroundStateSnapshot | null>(null);
  let preparationComposed = $state(false);
  let foregroundOwner: ForegroundSessionOwner | null = null;
  let foregroundUnsubscribe: (() => void) | null = null;

  // The M4 content lifecycle. The application owns the materialization session: the
  // catalog surface raises a request, the confirmation is consumed here, and the
  // committed result is reported to the synchronization status.
  let catalog = $state<CatalogAvailability | null>(null);
  /** The last local read of the catalog failed: what is shown of it is older, or nothing. */
  let catalogUnread = $state(false);
  let lifecyclePlan = $state<LifecycleConfirmationPlan | null>(null);
  let lifecycleBookId = $state('');
  let lifecycleTrigger = $state<HTMLElement | null>(null);
  let lifecycleBusy = $state(false);
  /** "Adopt selected position" is validating: the review has been answered and the action runs. */
  let resumeAdopting = $state(false);
  let lifecycleSettled: Promise<void> | null = null;
  let lifecycleMessage = $state('');
  /** The catalog as the book menu reads it, marked with what the shelf knows. */
  const shelvedCatalog = $derived(catalog && applyShelfFacts(catalog, shelfFacts));
  let choiceList = $state<ReturnType<typeof SyncChoices>>();
  let lifecycleReport = $state<MaterializationReport | null>(null);
  let materialization: MaterializationSession | undefined;
  let lifecycleRequestIds: (() => string) | undefined;
  let admissionWatermark = '0';
  // A pending resume choice blocks opening until it is adopted, kept or cancelled.
  let resume = $state.raw<{
    book: BookMetadata;
    result: ResumeReviewResult;
    session: MaterializationSession;
    flow: ReviewFlow;
  } | null>(null);
  let annotationConflicts = $state.raw<Record<string, string[]>>({});
  /** Tombstoned books of the journal already read by `loadCatalog`; Settings reads nothing of its own. */
  let removedJournal = $state.raw<ReadonlyMap<string, JournalRemovedBook>>(new Map());
  /** Local work not yet captured into the journal: a Restore defers until it is (FR-04). */
  let journalCapturePending = $state(false);
  /** Operations of the journal last read, and how many of them the cloud had at the last converged run. */
  let journalOperations = $state<number | null>(null);
  let sentJournal = $state.raw(loadSentJournal());
  /** The Removed books list: retained native rows of the loaded catalog plus journal-only tombstones. */
  const removedRows = $derived(buildRemovedBooks({ entries: shelvedCatalog?.entries ?? null, journalRemoved: removedJournal }));
  /** The book entities of the journal and the removed books without files in the cloud, read with the catalog. */
  let cloudEntries = $state.raw<RemoteCatalogEntry[]>([]);
  let purgedBooks = $state.raw<ReadonlySet<string>>(new Set());
  const cloudView = $derived(cloudContents({
    entries: cloudEntries, held: new Set(books.map(({ id }) => id)), removed: removedRows, purged: purgedBooks,
  }));
  let readerSurface = $state<HTMLElement>();
  /** The library rows, so the focus can move to the row that survived a refresh. */
  const libraryRows: Record<string, HTMLElement | undefined> = {};
  /** The shelf key of the book whose actions sheet is open (bible §6.6); the one sheet is mounted from it. */
  let bookActionsKey = $state<string | null>(null);
  /** The card or Book actions button that asked for the sheet, where the focus returns. */
  let bookActionsInvoker: HTMLElement | null = null;
  /** The book whose metadata form is open, as it was when the form opened (LIB-021). */
  let editing = $state.raw<LibraryEntry | null>(null);
  /** The counted clear waiting for the reader's answer; the plan is raw because it is sent back as read. */
  let pendingClear = $state.raw<{ plan: ClearPlan; title: string } | null>(null);
  /** The sheet row that asked for the clear, where the focus returns when the question is cancelled. */
  let clearTrigger: HTMLElement | null = null;
  /** The confirmed clear is writing: its dialog holds (bible §6.7). */
  let clearing = $state(false);
  /** The merge the reader is asked to confirm: the book kept and the copies that would go. */
  let pendingMerge = $state.raw<{ keptId: string; copyIds: string[]; title: string } | null>(null);
  let mergeTrigger: HTMLElement | null = null;
  let lastRead = $state<LastRead | null>(loadLastRead());
  /** False from opening a book until its first relocation: the minutes reset to null then, which must not overwrite the card's saved estimate. */
  let relocated = false;
  /**
   * The chapter time is worked out after the relocation that saved the card, so the card takes the
   * estimate when it arrives. Only the open book's card changes, and a book that has no estimate says none.
   */
  $effect(() => {
    const left = minutes;
    untrack(() => {
      if (!relocated || !lastRead || !current || lastRead.id !== current.id || lastRead.minutes === left) return;
      lastRead = { ...lastRead, minutes: left };
      try { saveLastRead(lastRead); } catch { /* the card is a convenience; reading goes on without it */ }
    });
  });
  const continueBook = $derived(lastRead ? books.find(book => book.id === lastRead?.id) ?? null : null);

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
    const view = mapForegroundStatus(foregroundStatus, new Date());
    // A lifecycle transition is not a state of its own: the action is gated and
    // the fixed reason says why, without claiming a configuration that is
    // being replaced.
    if (!syncTransition) return view;
    return { ...view, reason: 'contention' };
  });

  /** The completion of the current configuration only, for the quiet sync lines. */
  const currentSuccess = $derived(currentJournalSuccess(foregroundLastSuccess, foregroundScope));
  /** Under the library header (bible §6.6); null until the settings are read, so it never claims a state it does not know. */
  const syncLine = $derived.by<string | null>(() => {
    if (!isTauri() || syncSnapshotReady) return librarySyncLine(syncStatusView.state, currentSuccess, now, choices.length);
    return syncUnreadable ? syncStrings.statusUnavailable : null;
  });
  /** The versions that wait for the reader, one entry per decision. */
  const choices = $derived(syncChoices(shelvedCatalog, annotationConflicts));
  /** The cloud's mark: the state in a shape, which the line beside it says in words. */
  const syncIconMark = $derived(syncMark(syncStatusView.state, currentSuccess, choices.length));
  /** The reader top bar's short state (bible §6.2). */
  const readerSync = $derived(readerSyncState(syncStatusView.state, currentSuccess));

  /** The reason the explicit action is unavailable, or null when it may be used. */
  const syncDisabledReason = $derived.by<StatusReason | null>(() => {
    // A transition in flight gates the action even when the configuration
    // behind it still looks eligible.
    if (syncTransition || lifecycleBusy || lifecyclePlan) return 'contention';
    const view = syncStatusView;
    if (view.state === 'disabled' || view.state === 'needs authorization') return view.reason;
    return null;
  });

  const unsent = $derived(unsentChanges({
    pending: journalCapturePending, operations: journalOperations, sent: sentJournal, configurationId: foregroundScope?.configurationId ?? null,
  }));
  /** The state in plain words, the same in the library, the reader and Settings (bible §6.6, §6.8). */
  const overview = $derived(syncOverview({
    setup: syncSnapshotReady && syncSnapshot ? setupState(syncSnapshot) : null,
    provider: syncSnapshot?.provider?.kind ?? null,
    view: syncStatusView,
    blocked: syncDisabledReason,
    lastSuccess: currentSuccess,
    unsent,
    choices: choices.length,
    unreadable: syncUnreadable,
  }));
  const syncRunning = $derived(foregroundState?.phase === 'admitted');
  const facts = $derived(syncFacts({
    provider: syncSnapshotReady && foregroundProvider?.active ? foregroundProvider.kind : null,
    lastSuccess: currentSuccess,
    unsent,
    running: syncRunning,
    captured: foregroundState?.progress?.captured ?? 0,
    cloud: { books: cloudView.books.length, notOnDevice: cloudView.books.filter(({ onDevice }) => !onDevice).length },
  }, now, undefined));

  function fail(e: unknown) { console.error('Minima:', e); error = e instanceof Error ? e.message : String(e); }
  function persist() {
    if (!reading || !readerSession || destroyed) return;
    const snapshot = $state.snapshot(reading) as ReadingState;
    // A failed save is reported through SaveStatus (notice with Retry) and by close().
    readerSession.enqueueState(snapshot, reason => console.error('Minima:', reason));
  }
  /** The OS colour scheme and contrast preference; the listeners live as long as the app. */
  $effect(() => {
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const contrast = matchMedia('(prefers-contrast: more)');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    systemDark = scheme.matches;
    moreContrast = contrast.matches;
    reducedMotion = reduced.matches;
    const changeScheme = (event: MediaQueryListEvent) => { systemDark = event.matches; };
    const changeContrast = (event: MediaQueryListEvent) => { moreContrast = event.matches; };
    const changeReduced = (event: MediaQueryListEvent) => { reducedMotion = event.matches; };
    scheme.addEventListener('change', changeScheme);
    contrast.addEventListener('change', changeContrast);
    reduced.addEventListener('change', changeReduced);
    return () => {
      scheme.removeEventListener('change', changeScheme);
      contrast.removeEventListener('change', changeContrast);
      reduced.removeEventListener('change', changeReduced);
    };
  });
  /** Fades and the page-turn slide (bible §7): none in E-ink or under reduced motion. */
  const motion = $derived(motionFor(appearance, reducedMotion));
  const pageVariables = $derived({ ...cssVariables(appearance, moreContrast), ...motionVariables(motion) });
  /** The root carries the tokens too, so the document behind `main` follows the appearance. */
  $effect(() => {
    const root = document.documentElement;
    const entries = Object.entries(pageVariables);
    for (const [name, value] of entries) root.style.setProperty(name, value);
    return () => { for (const [name] of entries) root.style.removeProperty(name); };
  });
  $effect(() => matchSystemBars(window, appearance));
  /** Only the page of the book: the system bars come back with the controls and whatever opens from them (bible §2). */
  const immersive = $derived(current !== null && !controls && panel === null && !exportOpen && !settingsOpen);
  $effect(() => hideSystemBars(window, immersive));
  /** A success toast (bible §6.7) goes after 6 s; a page turn dismisses it too (see relocate). */
  $effect(() => {
    if (!exportView?.success) return;
    const timer = setTimeout(() => { exportOutcome = null; }, 6000);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    if (!libraryToast) return;
    const timer = setTimeout(() => { libraryToast = ''; }, 6000);
    return () => clearTimeout(timer);
  });
  /** The page-turn slide follows the same choice, in an open book as in the next one. */
  $effect(() => {
    const slide = motion.pageTurn;
    untrack(() => engine?.setPageTurnMotion(slide));
  });
  /** The open book follows the resolved appearance, whether the reader or the OS changed it. */
  $effect(() => {
    const next = appearance;
    const contrast = moreContrast;
    untrack(() => engine?.setAppearance(next, $state.snapshot(typography), contrast));
  });
  function changeAppearance(next: AppearancePreference) {
    resetPace();
    appearancePreference = next;
    try { saveAppearance(next); } catch (e) { fail(e); }
  }
  function changeEink(on: boolean) { changeAppearance(setEink(appearancePreference, on)); }
  onMount(() => {
    typography = loadTypography();
    loadReadingFonts().then(fonts => {
      if (destroyed) { fonts.dispose(); return; }
      readingFonts = fonts;
      engine?.setFontFaces(fonts.css);
    }).catch(e => console.error('Minima: reading fonts unavailable, using system fonts', e));
    noteDelivery().then(value => { if (!destroyed) delivery = value; }).catch(fail);
    // The shelf shows from the first list; the metadata fill starts only after it and
    // never delays it. A book under a reader lease is skipped natively, so closing the
    // reader and every library refresh request another fill. A rejected list starts none.
    shelfRefresh.reload().then(() => { shelfRead = true; void shelfRefresh.requestFill(); }).catch(fail);
    // The immutable publication preparation is composed by the native coordinator, so
    // its local source decides whether the foreground action can be offered at all.
    preparationComposed = nativeJournalRepository() !== undefined && nativeLibrary() !== undefined;
    void refreshForegroundSettings();
    // The catalog is a local read: it starts no provider traffic and it gives the
    // library rows the actions they may offer.
    void refreshCatalog();
    const stopLinks = followHighlightLinks(link => { openedLink = link; });
    document.addEventListener('visibilitychange', resetPace);
    // Quitting or backgrounding commits a pending deletion (bible §6.4).
    document.addEventListener('visibilitychange', commitIfHidden);
    // The draft is saved first: saveNote commits the pending change that holds it.
    window.addEventListener('pagehide', flushNote);
    window.addEventListener('pagehide', commitPending);
    window.addEventListener('blur', resetPace);
    window.addEventListener('pagehide', resetPace);
    return () => {
      destroyed = true;
      stopLinks();
      readingFonts?.dispose();
      readingFonts = null;
      covers.dispose();
      // Opening may still be in flight; its finally block owns cleanup.
      if (!openingReader) void stopReader().catch(fail);
      foregroundUnsubscribe?.();
      foregroundUnsubscribe = null;
      // Disposal invalidates the observers, requests cancellation and awaits the
      // settlement of the admitted run.
      void foregroundOwner?.dispose();
      void cloud?.dispose();
      materialization?.dismiss();
      resume?.flow.cancel();
      document.removeEventListener('visibilitychange', resetPace);
      document.removeEventListener('visibilitychange', commitIfHidden);
      window.removeEventListener('pagehide', flushNote);
      window.removeEventListener('pagehide', commitPending);
      window.removeEventListener('blur', resetPace);
      window.removeEventListener('pagehide', resetPace);
    };
  });

  /**
   * Reads the credential-free settings snapshot. Native only: the browser preview
   * never reaches a synchronization command. The read starts no provider traffic; it
   * exists so the status can tell an absent setup from a retained inactive one and
   * so the admission watermark survives a restart.
   */
  /** The provider setup the shelf was last loaded for; null forces the next load. */
  let shelfListing: string | null = '';
  async function refreshForegroundSettings(): Promise<void> {
    if (!isTauri()) return;
    const result = await syncSettings.read();
    if (destroyed) return;
    if (result.status === 'unavailable') return;
    if (result.status === 'error') {
      // Without a snapshot no provider state is known, so the surface stays closed
      // instead of claiming a state it cannot read.
      syncSnapshotReady = false;
      syncUnreadable = true;
      return;
    }
    syncSnapshot = result.value;
    syncSnapshotReady = true;
    syncUnreadable = false;
    // The cloud cards come from this provider's journal, so a change of provider or destination reloads the shelf.
    const provider = result.value.provider;
    const listing = provider ? JSON.stringify([provider.kind, provider.destination, provider.active, provider.verification]) : '';
    if (listing !== shelfListing) {
      shelfListing = listing;
      void shelfRefresh.reload().catch(fail);
    }
    admissionWatermark = result.value.admissionWatermark ?? '0';
    ensureForegroundOwner(admissionWatermark);
  }

  /**
   * Constructs the one application-owned session of this library. The owner and its
   * ports are built once, never per click or per render: the admission correlation
   * generator advances above the native watermark it was created with.
   */
  function ensureForegroundOwner(admissionWatermark: string): void {
    if (foregroundOwner) return;
    // The foreground session and the lifecycle actions share one admission
    // generator, so two admitted runs never claim the same request id.
    const ports = {
      ...nativeForegroundPorts(admissionWatermark),
      nextRequestId: nextAdmissionRequestId,
      projection: projectSynchronized,
      covers: transferCovers,
    };
    const owner = new ForegroundSessionOwner(ports);
    foregroundOwner = owner;
    foregroundUnsubscribe = owner.subscribe(snapshot => {
      foregroundState = snapshot;
      if (snapshot.phase !== 'finished') return;
      if (snapshot.outcome?.terminal === 'reconciled') recordSent();
      void reloadMarks();
      // A run that failed or was cancelled may still have changed the journal the shelf shows.
      void shelfRefresh.reload().catch(fail);
    });
  }

  /** The run converged on the journal the projection has just read, so the cloud holds the same operations. */
  function recordSent(): void {
    const configurationId = foregroundScope?.configurationId;
    if (!configurationId || journalOperations === null) return;
    sentJournal = { configurationId, operations: journalOperations };
    saveSentJournal(sentJournal);
  }

  /**
   * The one admission generator of this library. It advances above the watermark the
   * native settings reported, so a request id is never reused across a restart.
   */
  function nextAdmissionRequestId(): string {
    if (!lifecycleRequestIds) lifecycleRequestIds = admissionRequestIds(admissionWatermark);
    return lifecycleRequestIds();
  }

  /** Starts the one explicit foreground action; a duplicate start coalesces. */
  function startForegroundSync(): void {
    const action = foregroundOwner;
    // A lifecycle transition gates the action: an acquisition now would race
    // the revocation of the configuration that is changing. A second tap while the run
    // goes on starts nothing and keeps the report on screen (FR-03).
    if (!action || foregroundState?.phase === 'admitted' || syncTransition || lifecycleBusy || lifecyclePlan) return;
    // The status region shows the latest report: this run replaces any earlier one.
    lifecycleReport = null;
    void action.start().catch((reason: unknown) => {
      // The owner resolves every run with a terminal outcome; a rejection here means
      // the session was disposed, so the surface keeps its last snapshot.
      console.error('Minima:', reason);
    });
  }

  /**
   * One cleanup of the cloud the reader confirmed in Settings (LIB-018, LIB-019): a run of the
   * foreground session with a cycle of its own. No book may be open, because its place on the
   * shelf can go. The library is reread whatever the end was: a run that stopped halfway may
   * have changed it.
   */
  async function cleanCloud(cleanup: CloudCleanup): Promise<{ applied: boolean; message: string }> {
    if (current || openingReader) return { applied: false, message: settingsStrings.cloudBookOpen };
    const owner = foregroundOwner;
    if (!owner || foregroundState?.phase === 'admitted' || lifecycleBusy || lifecyclePlan || syncTransition) {
      return { applied: false, message: settingsStrings.cloudBusy };
    }
    lifecycleReport = null;
    const outcome = await owner.start(session => nativeCloudCleanup(session, cleanup));
    try {
      await refreshLibrary();
    } catch (reason) {
      console.error('Minima:', reason);
      lifecycleMessage = MATERIALIZATION_REFRESH_MESSAGE;
    }
    if (outcome.terminal === 'reconciled') recordSent();
    else {
      return { applied: false, message: settingsStrings.cloudFailed(foregroundReasonMessage(outcome.reason)) };
    }
    const done = { purge: settingsStrings.cloudPurged, restart: settingsStrings.cloudRestarted, rejoin: settingsStrings.cloudRejoined };
    return { applied: true, message: done[cleanup.kind] };
  }

  /**
   * The cover stage of the user-started run (LIB-016): upload held thumbnails, fetch the covers of
   * cloud cards. The shelf rereads the covers it lacks once, when something was stored. A failure
   * is counted by the pass and never reaches the run's outcome.
   */
  async function transferCovers(provider: ProviderSession, control: { cancelled(): boolean }): Promise<void> {
    const pass = nativeCoverPass();
    if (!pass) return;
    const report = await pass(provider, control);
    if (destroyed || report.stored === 0) return;
    // Only books this device does not hold can have gained a cover. All are read first and
    // assigned once, so the shelf changes in a single update.
    const lacking = shelfEntries.filter(item => item.origin === 'journal' && !coverUrls[item.key]);
    const urls = await Promise.all(lacking.map(item => {
      covers.forget(item.key);
      return covers.url(item.key);
    }));
    if (destroyed) return;
    const next = { ...coverUrls };
    lacking.forEach((item, index) => { next[item.key] = urls[index] ?? next[item.key] ?? null; });
    coverUrls = next;
  }

  function projectionPorts(): ForegroundProjectionPorts | undefined {
    const session = materializationSession();
    const ipc = nativeMaterializationIpc();
    const journal = nativeJournalRepository();
    if (!session || !ipc || !journal) return undefined;
    return {
      session,
      read: async () => {
        const { revision, items } = await ipc.listMaterializationCatalog();
        const local = await journal.loadObserved();
        return { revision, items, journal: local.journal, observed: local.observed };
      },
    };
  }

  /** The open book gives way to its own projection and then shows what arrived. Any other book is left to `project`. */
  const lendOpenBook: LendBook = async (bookId, project) => {
    const session = readerSession;
    if (!session || openingReader || current?.id !== bookId) return project();
    noteSheet?.flush(); // what the reader is writing counts as written before the change arrives
    commitPending();
    let result: Awaited<ReturnType<typeof project>> | undefined;
    await session.lend(async () => { result = await project(); }, received => {
      if (!destroyed && readerSession === session) showReceived(received);
    });
    return result ?? project();
  };

  /** Brings received highlights into the open book: its state, the page and the map. */
  function showReceived(received: ReceivedHighlights): void {
    if (!reading) return;
    const session = readerSession;
    const before = $state.snapshot(shownHighlights);
    reading.highlights = withReceived($state.snapshot(reading).highlights, received);
    const { gone, arrived } = changedMarks(before, $state.snapshot(shownHighlights));
    if (!gone.length && !arrived.length) return;
    if (gone.some(item => item.cfi === barHighlight?.cfi)) barHighlight = null;
    engine?.replaceMarks(gone, arrived).catch(e => { if (!destroyed && readerSession === session) fail(e); });
  }

  /** What an earlier synchronization left for this book is applied before it opens; a failure never keeps it closed. */
  async function applyReceived(bookId: string): Promise<void> {
    const ports = projectionPorts();
    if (!ports) return;
    try { await projectReceived(ports, bookId); }
    catch (reason) { console.error('Minima:', reason); }
  }

  /**
   * The projection stage of the user-started run: apply the merged journal to the
   * publications of this device, then reread what the library displays.
   */
  async function projectSynchronized(control: ProjectionControl): Promise<MaterializationReport | undefined> {
    const ports = projectionPorts();
    if (!ports) return undefined;
    let report: MaterializationReport | undefined;
    let notice = '';
    try {
      const result = await projectForeground({ ...ports, lend: lendOpenBook }, control);
      report = result.report;
      lifecycleReport = report;
      if (result.refreshFailed) notice = MATERIALIZATION_REFRESH_MESSAGE;
      if (result.leaseReleaseFailed) notice = MATERIALIZATION_RELEASE_MESSAGE;
    } catch (reason) {
      console.error('Minima:', reason);
      notice = syncStrings.changesNotApplied;
    }
    if (destroyed) return report;
    try {
      await refreshLibrary();
    } catch (reason) {
      console.error('Minima:', reason);
      notice ||= MATERIALIZATION_REFRESH_MESSAGE;
    }
    if (notice) lifecycleMessage = notice;
    return report;
  }

  /** Rereads the catalog and the library rows. */
  async function refreshLibrary(): Promise<void> {
    catalog = await loadCatalog();
    await shelfRefresh.reload();
    // Not awaited: a caller never waits for the metadata fill.
    void shelfRefresh.requestFill();
  }

  /**
   * The cloud, in the library and in the reader. It synchronizes and opens nothing; only when a run
   * cannot start does it show the details, which say why, so a tap is never without an answer.
   */
  function tapSyncCloud(): void {
    if (syncDisabledReason === null) startForegroundSync();
    else if (current) panel = 'sync';
    else void openSyncPanel();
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
    settingsGeneration += 1;
    // A new grant or folder can leave every visible field unchanged.
    shelfListing = null;
    materialization?.dismiss();
    // The next tap builds a new one against the settings this change leaves.
    const downloads = cloud;
    cloud = null;
    cloudRevision += 1;
    await downloads?.dispose();
    if (lifecyclePlan && !lifecycleBusy) await closeLifecyclePanel();
    const owner = foregroundOwner;
    foregroundUnsubscribe?.();
    foregroundUnsubscribe = null;
    foregroundOwner = null;
    foregroundState = null;
    // Disposes the session before the configuration changes.
    await owner?.dispose();
    if (lifecycleSettled) await lifecycleSettled;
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
  // The chapter-time button stays mounted while controls and panels come and go, so it is the
  // stable place to return focus to: a removed focused node leaves WebKit without a sequential
  // focus starting point.
  let statusButton = $state<HTMLButtonElement | null>(null);
  /** Each chapter's first words, for the book map; read once per book, when the controls first open. */
  let openings = $state.raw<ReadonlyMap<string, string>>(new Map());
  /** State, because the controls can open while the book is still loading, before there is anything to read. */
  let readOpenings = $state.raw<(() => Promise<void>) | null>(null);
  $effect(() => {
    if (!controls || !readOpenings) return;
    const read = readOpenings;
    readOpenings = null;
    void read();
  });
  /** The status line lives in the position row while the controls are open, so focus goes to the page's copy once it is drawn again. */
  function toggle() { resetPace(); controls = !controls; if (!controls) { panel = null; exportOpen = false; void tick().then(focusPage); } }
  /** The resting focus while reading is the page itself, so Space and Enter act on it (bible §9.3). */
  function focusPage() { readerSurface?.focus({ preventScroll: true }); }
  let libraryButton = $state<HTMLButtonElement | null>(null);
  /** Opens the export sheet and reads its destinations; one that cannot be read is not offered. `book` is a library book; null is the open one. The card hangs under that book, or under the map's Export button. */
  async function openExport(book: BookMetadata | null) {
    exportBook = book;
    exportAnchor = book ? libraryRows[book.id] : mapExportButton();
    exportOutcome = null;
    vault = null;
    exportOpen = true;
    try {
      const [granted, stored] = await Promise.all([readVault(), settings.load()]);
      notesFolder = stored['obsidian.notesFolder'];
      canvasFolder = stored['map.canvasFolder'];
      vault = granted;
    } catch { vault = NO_VAULT; }
  }
  let toolsNav = $state<HTMLElement | null>(null);
  /** The keyboard way in: focus moves into the controls so the next Tab reaches them. */
  async function revealControls() {
    toggle();
    if (!controls) return;
    await tick();
    // Library is disabled while a book operation runs; the first bar item then takes the focus.
    const target = libraryButton && !libraryButton.disabled ? libraryButton : toolsNav?.querySelector('button');
    target?.focus();
  }
  /** Bound while the Appearance panel is open; it takes Back and Escape on its inner pages. */
  let appearancePanel = $state<ReturnType<typeof AppearancePanel>>();
  /** Closing a panel returns the focus to the control that opened it, so the reader's place in the chrome is kept. */
  function closePanel() {
    const closed = panel;
    panel = null; exportOpen = false;
    void tick().then(() => {
      const opener = !controls ? null
        : closed === 'sync' ? readerSurface?.querySelector<HTMLElement>('.reader-title')
        : toolsNav?.querySelector<HTMLElement>('[data-tab="' + closed + '"]');
      if (opener) opener.focus(); else focusPage();
    });
  }
  /** Escape closes the topmost layer: the export sheet, then the open panel, and only then the controls (bible §9.3). */
  function closeExport() {
    exportOpen = false;
    const book = exportBook;
    exportBook = null;
    if (book) { void tick().then(() => focusBook(book.id, { preventScroll: true })); return; }
    void tick().then(() => mapExportButton()?.focus());
  }
  function mapExportButton(): HTMLElement | undefined {
    return readerSurface?.querySelector<HTMLElement>('.book-map .trailing') ?? undefined;
  }
  /** Contents opens the map on everything, Highlights on the highlights (bible §6.3); a second tap closes. */
  function openPanel(id: 'toc' | 'highlights' | 'appearance') {
    if (panel === id) { panel = null; return; }
    if (id === 'toc') mapFilter = 'everything';
    panel = id;
  }
  function showMap(filter: MapFilter) {
    if (filter === 'highlights') { panel = 'highlights'; return; }
    mapFilter = filter; panel = 'toc';
  }
  /** Handles both `change` and `cancel` of the file chooser: an empty selection is the cancel path. */
  async function importChosen(event: Event) {
    const chooser = event.currentTarget as HTMLInputElement;
    const files = [...chooser.files ?? []];
    chooser.value = '';
    if (files.length === 0 || busy || closingReader || resume) return;
    busy = true; error = ''; libraryToast = '';
    try {
      const report = await importFiles(files, importPorts, (position, total) => { importProgress = strings.importing(position, total); });
      await showImported(report);
    } catch (e) { fail(e); }
    finally { busy = false; importProgress = ''; }
    // The disabled Import button dropped the focus; it goes back unless the reader moved it.
    await tick();
    if (document.activeElement === document.body) importButton?.focus({ preventScroll: true });
  }
  /** The library stays open after an import (LIB-017): it lists the books and says what happened. */
  async function showImported(report: ImportReport): Promise<void> {
    for (const { cause } of report.failures) if (cause.kind === 'failed') console.error('Minima:', cause.error);
    if (report.added + report.duplicates > 0) {
      await shelfRefresh.reload();
      void shelfRefresh.requestFill();
    }
    const summary = importSummary(report, strings);
    if (summary?.tone === 'error') error = summary.text;
    else libraryToast = summary?.text ?? '';
  }
  async function showBook(book: BookMetadata) {
    const linked = linkedHighlight;
    linkedHighlight = null;
    error = '';
    if (destroyed) return;
    openingReader = true;
    try {
      await applyReceived(book.id);
      if (destroyed) return;
      const session = await openReaderSession(book.id);
      if (!session) throw new Error(readerStrings.bookSynchronizing);
      readerSession = session;
      saveStatus = { kind: 'idle' }; resumeFallback = false;
      // Removed by stopReader before this session's lease is released; the guard keeps a
      // late status of this session away from the next one.
      stopSaveStatus = session.onSaveStatus(status => {
        if (!destroyed && readerSession === session) saveStatus = status;
      });
      const state = await session.readState();
      if (destroyed) return;
      // A catalog row carries more than the four fields the reader and export write.
      current = metadataOf(book);
      reading = state;
      pace = new ReadingPace(state.wordsPerMinute);
      selection = null; barHighlight = null; controls = false; panel = null; minutes = null; relocated = false; bookActionsKey = null; editing = null; viewOpen = false; openSeries = null; settingsOpen = false;
      await tick();
      if (destroyed) return;
      const bytes = await session.readBook();
      if (destroyed) return;
      // The validator lives exactly as long as this resolution.
      const validator = new FoliateLocatorValidator();
      let plan: ResumePlan;
      try { plan = await planResume(validator, bytes, state.cfi); }
      finally { validator.destroy(); }
      if (destroyed || readerSession !== session) return;
      const locator = new ResumeLocator(plan);
      resumeFallback = plan.kind === 'fallback';
      const publication = await openPublication(new File([bytes], book.filename, { type: 'application/epub+zip' }));
      if (destroyed) { publication.destroy?.(); return; }
      openCover = async () => await publication.getCover?.() ?? null;
      // A book that came from the cloud, or was imported without one, gets its library thumbnail now.
      void rememberCover(book.id, openCover);
      toc = publication.toc ?? [];
      openSections = tocSections(publication);
      openings = new Map();
      readOpenings = () => chapterOpenings(publication).then(found => { if (!destroyed && readerSession === session) openings = found; });
      const chapterIndex = new ChapterIndex(publication);
      if (!host) { publication.destroy?.(); throw new Error('Reader host unavailable'); }
      engine = new ReaderEngine(host, publication, $state.snapshot(reading).highlights, {
        relocate: location => {
          if (destroyed || readerSession !== session || !reading || reading.id !== book.id) return;
          reading.cfi = locator.storedLocator(location);
          // While the resume fallback keeps the saved locator, it keeps its fraction too.
          if (!locator.fallbackActive) {
            const fraction = storedFraction(location.fraction);
            if (fraction === undefined) delete reading.fraction;
            else reading.fraction = fraction;
          }
          pagesLeft = location.pagesLeft ?? null;
          chapterLabel = location.tocItem?.label ?? '';
          chapterHref = location.tocItem?.href ?? null;
          relocated = true;
          noteSheet?.reposition(); // the page was laid out again under an open note
          // The estimate of this location arrives below; until then the card keeps the last one of this chapter.
          lastRead = relocatedLastRead(lastRead, book.id, chapterLabel);
          if (exportView?.success) exportOutcome = null; // a toast ends with the next page turn (bible §6.7)
          libraryToast = '';
          try { saveLastRead(lastRead); } catch { /* the card is a convenience; reading goes on without it */ }
          bookFraction = location.fraction ?? 0;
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
          // An estimate equal to the previous chapter's does not change `minutes`, so the effect that
          // updates the card would not run for it.
          if (lastRead.minutes === null && minutes !== null) {
            lastRead = { ...lastRead, minutes };
            try { saveLastRead(lastRead); } catch { /* as above */ }
          }
          persist();
        },
        select: value => { if (!destroyed && readerSession === session) { selection = value; if (value) { barHighlight = null; resetPace(); } } },
        // A tap on the page while the bar is up only dismisses the bar (bible §9.1); it never opens the controls.
        toggle: () => { if (!destroyed && readerSession === session) { refusal = null; if (barHighlight) barHighlight = null; else toggle(); } },
        controlsOpen: () => controls || panel !== null || barHighlight !== null,
        key: event => { noteKey(document.documentElement, event.key); if (!destroyed && readerSession === session) key(event); },
        // A turn ends the toast and leaves the highlight the bar was beside.
        turned: () => { if (!destroyed && readerSession === session) { barHighlight = null; refusal = null; commitPending(); } },
        // The bar would stay behind while its highlight moves away; a selection's bar follows its text.
        scrolled: () => { if (!destroyed && readerSession === session) { barHighlight = null; noteSheet?.reposition(); } },
        // A failure is reported in the library on return: the reading view shows no toast.
        pastEnd: () => {
          if (destroyed || readerSession !== session) return;
          void bookActions.finishFromReader(book.id).then(outcome => reportMark(outcome, book.title));
        },
        error: e => { if (!destroyed && readerSession === session) fail(e); },
        // A target that is no longer shown (removed, pending Undo) gets no bar. A highlight wins over a selection.
        annotation: target => {
          if (destroyed || readerSession !== session || !shownHighlights.some(h => h.cfi === target.cfi)) return;
          resetPace(); activeAnnotation = target.cfi;
          selection?.clear(); selection = null; barHighlight = target;
        },
      });
      if (readingFonts) engine.setFontFaces(readingFonts.css);
      engine.tapPreset = extras.tapZones;
      engine.setPageTurnMotion(motion.pageTurn);
      await engine.start(startLocator(plan), appearance, $state.snapshot(typography), moreContrast);
      if (linked && !destroyed && readerSession === session) showLinked(linked);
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
        // Listed again rather than spliced: the resolved record has no enriched fields.
        // The resolution is committed, so a failed listing is reported on its own.
        try { await shelfRefresh.reload(); } catch (e) { fail(e); }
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

  /**
   * Reads the M4 catalog: the merged journal and the native content availability.
   * The read is local, it selects no publication body and it starts no provider traffic.
   */
  async function loadCatalog(): Promise<CatalogAvailability | null> {
    const journal = nativeJournalRepository();
    if (!journal) return null;
    const local = await journal.loadObserved();
    annotationConflicts = conflictedHighlights(local.journal);
    removedJournal = journalRemovedBooks(local.journal);
    cloudEntries = journalCatalog(local.journal, local.observed);
    const provider = syncSnapshot?.provider;
    purgedBooks = provider ? await journal.purgedBooks(cleanupScope(provider)) : new Set();
    journalCapturePending = local.pending;
    journalOperations = local.journal.operations.length;
    return (await nativeCatalogAvailability()) ?? null;
  }

  /**
   * Refreshes the catalog the library rows offer their actions from. A failed read
   * keeps the last known snapshot: the books in the cloud report the failure with
   * their own fixed sentence, and the library never claims a state it cannot read.
   */
  async function refreshCatalog(): Promise<void> {
    if (!isTauri()) return;
    try {
      catalog = await loadCatalog();
      catalogUnread = false;
    } catch { catalogUnread = true; /* The catalog remains advisory until the next successful local read. */ }
  }

  /**
   * The expected native row of one catalog entry. It is derived from the displayed
   * entry only, so a plan stays bound to what the user actually saw.
   */
  function expectedOf(entry: CatalogAvailabilityEntry): Expected {
    const content = entry.content.kind === 'present'
      ? { kind: 'present' as const, generation: entry.content.generation, byteLength: entry.content.byteLength }
      : entry.content.kind === 'absent' && entry.content.generation !== null
        ? { kind: 'absent' as const, generation: entry.content.generation }
        : null;
    return {
      metadata: entry.local === 'native' ? entry.localMetadata : null,
      state: null,
      content,
      removed: entry.removed,
    };
  }

  /** The expected native row with the stored reading state, which the guarded mutations compare. */
  async function expectedWithState(entry: CatalogAvailabilityEntry): Promise<Expected> {
    const expected = expectedOf(entry);
    if (entry.local !== 'native') return expected;
    const state = nativeStateRepository();
    if (!state) throw new Error('Native state unavailable');
    return { ...expected, state: (await state.getV2(entry.bookId)) ?? null };
  }

  /**
   * The one materialization session of this library. It is built once and never per
   * click: the session owns the native lease, the transfer port and the foreground
   * ticket of every lifecycle action.
   */
  function materializationSession(): MaterializationSession | undefined {
    if (materialization) return materialization;
    materialization = nativeMaterializationSession({
      read: readRemotePublication,
      nextRequestId: nextAdmissionRequestId,
      // Without the local identity the session composes no resume review.
      answeredPositions,
      localDeviceId: async () => {
        const journal = nativeJournalRepository();
        if (!journal) throw new Error('Native journal unavailable');
        return journal.loadDeviceId();
      },
    });
    return materialization;
  }

  /**
   * Reads one publication body from the approved provider.
   *
   * The body transfer is the only provider work a lifecycle action performs and it
   * runs after the confirmation was consumed. Dismissing the flow aborts it, so a
   * settings change does not wait for the download.
   */
  function readRemotePublication(id: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    return readCancellablePublication({
      foreground: syncForeground,
      nextRequestId: nextAdmissionRequestId,
      open: provider => {
        const binary = nativeBinaryTransport(provider);
        return provider.kind === 'dropbox'
          ? new DropboxPublicationObjects(binary, provider.destination)
          : new WebDavPublicationObjects(binary, provider.destination);
      },
    }, id, signal);
  }

  type RestoreResult = { applied: boolean; message: string };

  /**
   * Restores one removed book from Settings. The plan is built from the displayed row and the
   * catalog revision the list was drawn from; a native row also binds its retained reading state,
   * a journal-only row binds the null shape. Applied and unchanged reread the library once, so the
   * row leaves the list; anything else keeps the row and answers with the fixed failure sentence.
   * No provider is called and nothing is listed.
   */
  async function restoreRemoved(row: RemovedBookRow): Promise<RestoreResult> {
    const failed = { applied: false, message: settingsStrings.restoreFailed };
    const session = materializationSession();
    if (!session || !catalog || syncTransition) return failed;
    let expected: Expected = { metadata: null, state: null, content: null, removed: false };
    try {
      if (row.source === 'native') {
        const entry = shelvedCatalog?.entries.find(candidate => candidate.bookId === row.bookId);
        const state = nativeStateRepository();
        if (!entry || !state) return failed;
        expected = { ...expectedOf(entry), state: (await state.getV2(row.bookId)) ?? null };
      }
      const decision = planRestore(row, { revision: catalog.revision, expected, pendingCapture: journalCapturePending });
      if (decision.kind === 'deferred' || decision.kind === 'refused') return failed;
      if (decision.kind === 'restore') {
        const result = await session.restorePublication(decision.plan);
        if (result.kind === 'ignored') return failed;
        if (result.outcome.kind !== 'applied' && result.outcome.kind !== 'unchanged') return failed;
      }
      await refreshLibrary();
      return { applied: true, message: settingsStrings.restoreSuccess };
    } catch (reason) {
      console.error('Minima:', reason);
      return failed;
    }
  }

  /**
   * Raises one lifecycle action from a catalog row or a library row. A refusal or a
   * deferral is reported with its fixed sentence and opens no confirmation, so no
   * transfer can start before the user confirmed one.
   */
  async function requestLifecycle(request: LifecycleRequest): Promise<void> {
    if (lifecycleBusy || lifecyclePlan || syncTransition || resume) return;
    lifecycleMessage = '';
    const generation = settingsGeneration;
    lifecycleBusy = true;
    let expected: Expected;
    try {
      expected = await expectedWithState(request.entry);
    } catch {
      lifecycleMessage = syncStrings.bookStateUnreadable;
      void closeBookActions();
      return;
    } finally {
      lifecycleBusy = false;
    }
    if (destroyed || syncTransition || generation !== settingsGeneration) return;
    const decision = planLifecycleConfirmation(request.action, {
      entry: request.entry,
      revision: request.revision,
      expected,
    });
    if (decision.kind !== 'confirm') {
      lifecycleMessage = decision.kind === 'unchanged' ? UNCHANGED_MESSAGE : decision.message;
      // The notice is drawn in the library, which the modal sheet keeps inert.
      void closeBookActions();
      return;
    }
    lifecyclePlan = decision.plan;
    lifecycleBookId = request.entry.bookId;
    lifecycleTrigger = request.trigger;
    // Removing the downloaded copy keeps everything the reader made and asks nothing, wherever it is raised (FR-20).
    if (decision.plan.action === 'evict') await confirmLifecycle();
  }

  /** Asks to check the copy in the cloud, from the technical details. */
  function verifyCopy(entry: CatalogAvailabilityEntry, trigger: HTMLElement): void {
    if (catalog) void requestLifecycle({ action: 'verify-copy', entry, revision: catalog.revision, trigger });
  }

  /** Raises one lifecycle action for a book of this catalog; the sheet is closed when the book has left it. */
  function requestLibraryLifecycle(action: LifecycleAction, bookId: string, trigger: EventTarget | null): void {
    const entry = shelvedCatalog?.entries.find(candidate => candidate.bookId === bookId);
    if (!entry || !catalog) { void closeBookActions(); return; }
    void requestLifecycle({
      action,
      entry,
      revision: catalog.revision,
      trigger: trigger instanceof HTMLElement ? trigger : null,
    });
  }

  /**
   * The lifecycle rows a book may offer, or null when it offers none. Nothing is read: the catalog
   * is the one the cloud panel already loaded, so a preview or an unloaded catalog offers none.
   */
  function libraryActions(bookId: string): { evict: boolean; remove: boolean } | null {
    const entry = shelvedCatalog?.entries.find(candidate => candidate.bookId === bookId);
    if (!entry) return null;
    // The check of a remote copy is in the technical details of Settings (bible §6.8).
    const { evict, remove } = lifecycleRowActions(entry);
    // A card without a native row is removed in the journal alone (FR-17).
    const cloudRemove = entry.local !== 'native' && !entry.removed && !entry.pendingCapture && entry.status === 'live';
    return evict || remove || cloudRemove ? { evict, remove: remove || cloudRemove } : null;
  }

  /**
   * The other copies of a book. Unlike the lifecycle rows this waits for no catalog, which is absent while
   * an edit is staged: the merge captures the edits first. The preview has no removal, so it offers none.
   */
  function mergeableCopies(item: ShelfEntry): string[] {
    return isTauri() ? copiesOf(item.book, shelfEntries.map(entry => entry.book)).map(book => book.id) : [];
  }

  /** The rows of the open sheet, derived live from the shelf, the marks and the loaded catalog. */
  const sheetModel = $derived.by(() => {
    const item = bookActionsKey === null ? undefined : entriesByKey.get(bookActionsKey);
    if (!item) return null;
    return bookActionModel({ entry: item, marks: marks.get(item.key) ?? null, lifecycle: libraryActions(item.bookId), copies: mergeableCopies(item).length, editable: bookActions.canEdit });
  });

  /**
   * Opens the one sheet for a book. Several gestures may report one request, and a layer above, a
   * review, a confirmation or a transition holds the sheet back (FR-23). It reads nothing (NFR-02).
   */
  function openBookActions(key: string, trigger: HTMLElement): void {
    if (bookActionsKey !== null || settingsOpen || resume !== null || lifecyclePlan !== null || pendingClear !== null || pendingMerge !== null || editing !== null
      || syncTransition || lifecycleBusy || viewOpen || busy || closingReader || openingReader || current) return;
    if (!entriesByKey.has(key)) return;
    bookActionsKey = key;
    bookActionsInvoker = trigger;
  }

  /** Closes the sheet and returns the focus to what asked for it, else to the book where the library shows it now (FR-23). */
  async function closeBookActions(): Promise<void> {
    const key = bookActionsKey;
    const invoker = bookActionsInvoker;
    bookActionsKey = null;
    bookActionsInvoker = null;
    if (key === null) return;
    await tick();
    if (invoker?.isConnected) invoker.focus({ preventScroll: true });
    else focusBook(key, { preventScroll: true });
  }

  /** The export sheet replaces the actions; closing it returns the focus to the book. */
  async function exportFromSheet(book: BookMetadata): Promise<void> {
    await closeBookActions();
    await openExport(book);
  }

  /** The form replaces the actions, as the export sheet does. */
  async function editFromSheet(book: LibraryEntry): Promise<void> {
    await closeBookActions();
    editing = book;
  }

  /** Discards what was typed. */
  async function closeMetadataForm(): Promise<void> {
    const book = editing;
    editing = null;
    if (!book) return;
    await tick();
    focusBook(book.id, { preventScroll: true });
  }

  /** Writes the changed fields and returns the sentence of a failure, which keeps the form and its text. */
  async function saveMetadata(changes: MetadataChanges): Promise<string | null> {
    const book = editing;
    if (!book) return null;
    if (Object.keys(changes).length > 0) {
      lifecycleMessage = '';
      const outcome = await bookActions.editMetadata(book.id, changes);
      if (destroyed) return null;
      if (outcome.kind === 'failed') {
        const message = outcome.reason === 'busy' ? strings.actionBusy(book.title) : strings.actionFailed;
        // The form was closed meanwhile, so the library says it.
        if (editing !== book) lifecycleMessage = message;
        return message;
      }
      await refreshLibrary();
    }
    if (editing === book) await closeMetadataForm();
    return null;
  }

  function runSheetRow(row: Exclude<BookMenuRow, 'divider'>, trigger: HTMLButtonElement): void {
    const item = bookActionsKey === null ? undefined : entriesByKey.get(bookActionsKey);
    if (!item) return;
    if (row === 'evict' || row === 'remove') requestLibraryLifecycle(row, item.bookId, trigger);
    else if (row === 'export') { if (item.origin === 'local') void exportFromSheet(item.entry); }
    else if (row === 'edit') { if (item.origin === 'local') void editFromSheet(item.entry); }
    else if (row === 'merge') requestMerge(item, trigger);
    else if (row === 'clear') void requestClear(item.key, item.book.title, trigger);
    else void markFromSheet(item.key, item.book.title, row === 'finish');
  }

  /** Marking asks nothing: the sheet ends, then the mark is written and its fixed failure said in the library. */
  async function markFromSheet(key: string, title: string, finished: boolean): Promise<void> {
    await closeBookActions();
    await setFinished(key, title, finished);
  }

  /** Counts what would go and asks. Nothing is written until the reader confirms. */
  async function requestClear(key: string, title: string, trigger: HTMLElement): Promise<void> {
    lifecycleMessage = '';
    let plan: ClearPlan | null;
    try { plan = await bookActions.planClear(key); }
    catch {
      lifecycleMessage = strings.actionFailed;
      await closeBookActions();
      return;
    }
    // A book opened while counting keeps the screen.
    if (destroyed || current || openingReader) return;
    if (plan) { pendingClear = { plan, title }; clearTrigger = trigger; return; }
    // Nothing is left to clear: the row goes with the next marks, without a question.
    await closeBookActions();
    await reloadMarks();
  }

  /** Cancelling returns to the sheet row that asked; the sheet stays open under the question. */
  async function cancelClear(): Promise<void> {
    const pending = pendingClear;
    if (!pending || clearing) return;
    const trigger = clearTrigger;
    pendingClear = null;
    clearTrigger = null;
    await tick();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else focusBook(pending.plan.bookId, { preventScroll: true });
  }

  async function confirmClear(): Promise<void> {
    const pending = pendingClear;
    if (!pending || clearing) return;
    // The dialog holds until the write settles; a second activation finds it pending.
    clearing = true;
    let outcome: BookActionOutcome;
    try { outcome = await bookActions.confirmClear(pending.plan); }
    finally { clearing = false; pendingClear = null; clearTrigger = null; }
    await closeBookActions();
    await reportMark(outcome, pending.title);
  }

  /** Asks before the copies are merged. Nothing is read or written until the reader confirms. */
  function requestMerge(item: ShelfEntry, trigger: HTMLElement): void {
    const copyIds = mergeableCopies(item);
    if (copyIds.length === 0 || lifecycleBusy || syncTransition) return;
    lifecycleMessage = '';
    pendingMerge = { keptId: item.bookId, copyIds, title: item.book.title };
    mergeTrigger = trigger;
  }

  /** Cancelling returns to the sheet row that asked; the sheet stays open under the question. */
  async function cancelMerge(): Promise<void> {
    if (!pendingMerge || lifecycleBusy) return;
    const { keptId } = pendingMerge;
    const trigger = mergeTrigger;
    pendingMerge = null;
    mergeTrigger = null;
    await tick();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else focusBook(keptId, { preventScroll: true });
  }

  /** Removes one copy after its highlights were moved, over the catalog as it is now. */
  async function removeCopy(bookId: string): Promise<boolean> {
    const session = materializationSession();
    const loaded = await loadCatalog();
    const entry = loaded?.entries.find(candidate => candidate.bookId === bookId);
    if (!session || !loaded || !entry) return false;
    const decision = planLifecycleConfirmation('remove', { entry, revision: loaded.revision, expected: await expectedWithState(entry) });
    if (decision.kind !== 'confirm') return decision.kind === 'unchanged';
    const result = await session.confirmLifecycle({ plan: decision.plan });
    return result.kind === 'outcome' && (result.outcome.kind === 'applied' || result.outcome.kind === 'unchanged');
  }

  function mergeMessage(outcome: MergeOutcome, title: string): string {
    if (outcome.kind === 'merged') return strings.merged(title);
    if (outcome.kind === 'not-removed') return strings.mergeNotRemoved;
    switch (outcome.reason) {
      case 'unplaced': return strings.mergeUnplaced(outcome.count);
      case 'conflict': return strings.mergeConflict;
      case 'busy': return strings.actionBusy(title);
      case 'storage': return strings.actionFailed;
    }
  }

  async function confirmMerge(): Promise<void> {
    const pending = pendingMerge;
    const merge = nativeMergeCopies(removeCopy);
    if (!pending || !merge || lifecycleBusy || syncTransition) return;
    // Held like a lifecycle action: no synchronization or settings change starts meanwhile, and one waits for it.
    lifecycleBusy = true;
    let settle: () => void = () => {};
    lifecycleSettled = new Promise<void>(resolve => { settle = resolve; });
    let message = '';
    try {
      // Highlights that already reached this device belong to the kept copy before others join them.
      await applyReceived(pending.keptId);
      message = mergeMessage(await merge.merge(pending.keptId, pending.copyIds), pending.title);
      await refreshLibrary();
    } catch (reason) {
      console.error('Minima:', reason);
      message += (message ? ' ' : '') + MATERIALIZATION_REFRESH_MESSAGE;
    } finally {
      lifecycleBusy = false;
      pendingMerge = null;
      mergeTrigger = null;
      await closeBookActions();
      lifecycleMessage = message;
      settle();
      lifecycleSettled = null;
    }
  }

  async function setFinished(key: string, title: string, finished: boolean): Promise<void> {
    // Emptied first, so a repeated failure is announced again.
    lifecycleMessage = '';
    // The basis is what the card showed when the reader chose.
    const outcome = finished
      ? await bookActions.markFinished(key)
      : await bookActions.markUnfinished(key, (marks.get(key) ?? NO_MARKS).finishedBasis);
    await reportMark(outcome, title);
  }

  /** Redraws the marks, then says once in the library why nothing changed. Nothing is retried. */
  async function reportMark(outcome: BookActionOutcome, title: string): Promise<void> {
    await reloadMarks();
    if (destroyed || outcome.kind === 'done') return;
    lifecycleMessage = outcome.reason === 'busy' ? strings.actionBusy(title)
      : outcome.reason === 'changed' ? strings.actionChanged(title)
      : strings.actionFailed;
  }

  /**
   * Runs one confirmed lifecycle action and reports its fixed outcome. The committed
   * result survives a failed refresh: the refresh error is added to it instead of
   * replacing it.
   */
  async function runLifecycle(plan: LifecycleConfirmationPlan): Promise<{ message: string; outcome: Outcome }> {
    const session = materializationSession();
    if (!session) {
      return { message: reasonMessage('unavailable'), outcome: { kind: 'refused', reason: 'unavailable' } };
    }
    const result = await session.confirmLifecycle({ plan });
    if (result.kind === 'ignored') {
      return { message: reasonMessage('cancelled'), outcome: { kind: 'refused', reason: 'cancelled' } };
    }
    const outcome = result.outcome;
    const message = outcome.kind === 'applied'
      ? lifecycleSuccessCopy(plan.action)
      : outcome.kind === 'unchanged'
        ? UNCHANGED_MESSAGE
        : reasonMessage(outcome.reason);
    const refresh = outcome.kind === 'applied' && result.refresh.kind === 'failed'
      ? ` ${MATERIALIZATION_REFRESH_MESSAGE}`
      : '';
    const release = result.leaseReleaseFailed ? ` ${MATERIALIZATION_RELEASE_MESSAGE}` : '';
    return { message: `${message}${refresh}${release}`, outcome };
  }

  /** The fixed sentence of a committed lifecycle action. */
  function lifecycleSuccessCopy(action: LifecycleConfirmationPlan['action']): string {
    if (action === 'download') return syncStrings.downloaded;
    if (action === 'redownload') return syncStrings.redownloaded;
    if (action === 'evict') return syncStrings.evicted;
    if (action === 'remove') return strings.removedSuccess;
    return syncStrings.copyVerified;
  }

  async function confirmLifecycle(): Promise<void> {
    const plan = lifecyclePlan;
    if (!plan || lifecycleBusy || syncTransition) return;
    lifecycleBusy = true;
    let settle: () => void = () => {};
    lifecycleSettled = new Promise<void>(resolve => { settle = resolve; });
    lifecycleMessage = '';
    // The sheet that raised the action ends with it: the focus goes back to its card, not to a row that is gone.
    if (bookActionsKey !== null) {
      lifecycleTrigger = bookActionsInvoker;
      bookActionsKey = null;
      bookActionsInvoker = null;
    }
    // The folder the action came from, as it was before the shelf changes.
    const origin = openSeries === null ? null : { key: openSeries, members: lastFolderMembers };
    let message = '';
    try {
      const result = await runLifecycle(plan);
      message = result.message;
      lifecycleReport = {
        reviewedRevision: plan.revision,
        publications: [{ bookId: plan.bookId, outcome: result.outcome, entities: [] }],
      };
      try {
        await refreshLibrary();
      } catch {
        if (result.outcome.kind === 'applied' && !message.includes(MATERIALIZATION_REFRESH_MESSAGE)) {
          message += ` ${MATERIALIZATION_REFRESH_MESSAGE}`;
        }
      }
    } catch {
      message = syncStrings.actionIncomplete;
    } finally {
      lifecycleBusy = false;
      await closeLifecyclePanel(origin);
      // Set once the flows are where they will stay, so the live region announces it there.
      lifecycleMessage = message;
      settle();
      lifecycleSettled = null;
    }
  }

  /**
   * Closes the confirmation and restores the focus once: to the control that raised it, else,
   * inside the folder it came from, to the member after the acted-on book or the one before it
   * (EC-25a), else to the book wherever the library shows it now.
   */
  async function closeLifecyclePanel(origin: { key: string; members: string[] } | null = null): Promise<void> {
    const trigger = lifecycleTrigger;
    const bookId = lifecycleBookId;
    lifecyclePlan = null;
    lifecycleTrigger = null;
    await tick();
    if (trigger?.isConnected) {
      trigger.focus();
      return;
    }
    const members = origin?.members ?? [];
    const at = members.indexOf(bookId);
    const neighbours = [...members.slice(at + 1), ...members.slice(0, Math.max(at, 0)).reverse()];
    if (origin && openSeries === origin.key) {
      // An evicted book stays, as one not on this device; a removed one has no row left.
      const next = [bookId, ...neighbours].find(id => libraryRows[id]?.isConnected);
      if (next) { libraryRows[next]?.focus(); return; }
    }
    // A dissolved folder leaves its survivor; a book that is still listed keeps the focus itself.
    const listed = [bookId, ...neighbours].find(id => entriesByKey.has(id));
    focusBook(listed ?? bookId);
  }

  /** Dismisses an unconfirmed review: nothing was written and nothing was started. */
  async function cancelLifecycle(): Promise<void> {
    if (lifecycleBusy) return;
    // From the sheet nothing is announced: it stays open under the question.
    if (bookActionsKey === null) lifecycleMessage = reasonMessage('cancelled');
    await closeLifecyclePanel();
  }
  /**
   * One review's own cancellation token. It composes the session generation, so
   * both a panel dismissal and a session dismissal invalidate late callbacks.
   */
  function reviewFlow(session: MaterializationSession) {
    let cancelled = false;
    return {
      generation: () => session.generation(),
      isCurrent: (value: number) => !cancelled && session.isCurrent(value),
      cancelled: () => cancelled,
      cancel: () => { cancelled = true; },
    };
  }
  type ReviewFlow = ReturnType<typeof reviewFlow>;

  /** Opens a library book, asking first when several reading positions are usable. */
  async function openExisting(book: BookMetadata) {
    if (busy || closingReader || resume) return;
    busy = true;
    try {
      const session = materializationSession();
      if (session) {
        const flow = reviewFlow(session);
        const generation = flow.generation();
        const result = await session.loadResumeReview(book.id, flow);
        // A dismissal of the session while the review loaded ends this open: nothing is shown.
        if (destroyed || !flow.isCurrent(generation)) return;
        // A refused or deferred review changes nothing: the local position opens. A review
        // is raised only when the reader must choose, and never with a choice made for them.
        if (!('kind' in result)) {
          switch (result.offer) {
            case 'none': break;
            case 'single-remote':
            case 'multiple':
              resume = { book, result, session, flow };
              return;
          }
        }
      }
      await showBook(book);
    } catch (e) { fail(e); }
    finally { busy = false; }
  }

  /** Opens the reader from the committed state once the resume choice is made. */
  async function openChosen(book: BookMetadata) {
    resume = null;
    busy = true;
    try {
      await showBook(book);
      await tick();
      readerSurface?.focus();
    } catch (e) { fail(e); }
    finally { busy = false; }
  }

  async function confirmResume(selection: ResumeSelection): Promise<{ message: string } | null> {
    if (!resume) return null;
    const { book, result, session, flow } = resume;
    resumeAdopting = true;
    let confirmed;
    try { confirmed = await session.confirmResumeAdoption({ review: result.review, selection, flow }); }
    finally { resumeAdopting = false; }
    if (confirmed.kind === 'ignored') return null;
    const outcome = confirmed.outcome;
    lifecycleReport = {
      reviewedRevision: result.review.revision,
      publications: [{ bookId: book.id, outcome, entities: [] }],
    };
    if (flow.cancelled()) return null;
    if (outcome.kind === 'deferred' || outcome.kind === 'refused') {
      return { message: reasonMessage(outcome.reason) };
    }
    rememberAnswer(book.id, result.review.candidates.map(({ operationId }) => operationId));
    if (confirmed.leaseReleaseFailed) return { message: MATERIALIZATION_RELEASE_MESSAGE };
    await openChosen(book);
    return null;
  }

  function keepLocalPosition() {
    if (!resume) return;
    const { book, result, flow } = resume;
    flow.cancel();
    rememberAnswer(book.id, result.review.candidates.map(({ operationId }) => operationId));
    void openChosen(book);
  }

  async function cancelResume() {
    if (!resume) return;
    const { book, flow } = resume;
    flow.cancel();
    resume = null;
    linkedHighlight = null;
    await tick();
    libraryRows[book.id]?.focus();
  }

  /** The calls of one annotation review raised from the remote catalog. */
  function annotationFlow(bookId: string, highlightId: string): AnnotationFlow {
    const session = materializationSession();
    if (!session) {
      const unavailable = { kind: 'refused', reason: 'unavailable' } as const;
      return {
        load: async () => unavailable,
        confirm: async () => ({ applied: false, message: reasonMessage(unavailable.reason) }),
        cancel: () => {},
      };
    }
    const flow = reviewFlow(session);
    return {
      load: () => session.loadAnnotationReview(bookId, highlightId, flow),
      confirm: async (review, value) => {
        const confirmed = await session.confirmAnnotationResolution({ review, value, flow });
        // A settings change dismisses the session while this panel stays open.
        if (confirmed.kind === 'ignored') {
          return flow.cancelled() ? null : { applied: false, message: reasonMessage('cancelled') };
        }
        const outcome = confirmed.outcome;
        lifecycleReport = {
          reviewedRevision: review.revision,
          publications: [{ bookId, outcome, entities: [] }],
        };
        if (outcome.kind === 'deferred' || outcome.kind === 'refused') {
          return { applied: false, message: reasonMessage(outcome.reason) };
        }
        const refresh = confirmed.refresh.kind === 'failed' ? ` ${MATERIALIZATION_REFRESH_MESSAGE}` : '';
        const release = confirmed.leaseReleaseFailed ? ` ${MATERIALIZATION_RELEASE_MESSAGE}` : '';
        return { applied: true, message: `${syncStrings.annotationResolved}${refresh}${release}` };
      },
      cancel: flow.cancel,
    };
  }
  async function stopReader() {
    noteSheet?.flush(); // an unsaved draft is saved before anything else, while the session still takes saves
    commitPending(); // closing the book commits it, before the session stops taking saves
    const session = readerSession;
    readerSession = undefined; // Reject callbacks from this session before draining.
    stopSaveStatus?.(); stopSaveStatus = undefined; // Before the lease is released by close().
    saveStatus = { kind: 'idle' }; resumeFallback = false;
    ++locationVersion; resetPace();
    const previousEngine = engine;
    engine = undefined;
    current = null; reading = null; selection = null; barHighlight = null; noteTarget = null; cardActions = null; refusal = null; panel = null; exportOpen = false; controls = false; activeAnnotation = null;
    try { previousEngine?.dispose(); }
    finally { await session?.close(); }
  }
  async function closeBook() {
    if (busy || exportBusy || closingReader) return;
    closingReader = true;
    const bookId = current?.id ?? '';
    try { await stopReader(); } catch (e) { fail(e); }
    finally { closingReader = false; }
    // The session's saves have settled, so the card shows what was just read.
    void reloadMarks();
    await tick();
    focusBook(bookId);
    // The lease is released, so the book that was open can be filled now.
    void shelfRefresh.requestFill();
    // The library surface is visible again: re-read the credential-free snapshot so
    // the status cannot contradict a setup change made while the reader was open.
    void refreshForegroundSettings();
  }
  function changeTypography(change: Partial<Typography>) {
    resetPace();
    typography = normalizeTypography({...typography, ...change});
    try { saveTypography($state.snapshot(typography)); engine?.setAppearance(appearance, $state.snapshot(typography), moreContrast); } catch (e) { fail(e); }
  }
  function chooseExport(action: ExportAction) {
    if (action === 'update-copy') { noteInput?.click(); return; }
    const section = vault && (action === 'vault' || action === 'map') ? sectionToSetUp(action, vault, canvasFolder) : null;
    if (section) setUpExport(section); else void exportBookTo(action);
  }
  /** Settings takes the place of the export sheet, which keeps its book and comes back when Settings closes. */
  function setUpExport(section: ExportSection) {
    exportOpen = false;
    openSettings(section === 'map' ? 'map' : 'page');
    vaultWanted = section === 'vault';
    exportAfterSettings = true;
  }
  /**
   * What an export needs from a library book: the highlights and, when asked, the contents and the cover,
   * which the EPUB holds. The lease is released before anything is written, because a system dialog may stay
   * open for long. Null when the book is in use.
   */
  async function readExportSource(bookId: string, needs: { contents: boolean; cover: boolean }): Promise<ExportSource | null> {
    const session = await openReaderSession(bookId);
    if (!session) return null;
    try {
      const { highlights } = await session.readState();
      if (!needs.contents && !needs.cover) return { highlights, toc: [], sections: new Map(), cover: async () => null };
      const publication = await openPublication(new File([await session.readBook()], bookId + '.epub', { type: 'application/epub+zip' }));
      try {
        // A cover that cannot be read is left out: the export matters more.
        const cover = needs.cover ? await (async () => publication.getCover?.())().catch(() => null) ?? null : null;
        return { highlights, toc: publication.toc ?? [], sections: tocSections(publication), cover: async () => cover };
      } finally { publication.destroy?.(); }
    } finally { await session.close(); }
  }
  /** Exports the open book, or the library book the sheet was opened for. `file` is the note a browser copy is merged into. */
  async function exportBookTo(destination: 'vault' | 'map' | 'dialog' | 'share' | 'download', file?: File) {
    const book = exportBook ? metadataOf(exportBook) : current ? $state.snapshot(current) : null;
    if (!book || exportBusy) return;
    if (!exportBook) commitPending(); // the export holds what the reader sees
    exportBusy = true; exportOutcome = null; error = '';
    const open: ExportSource = { highlights: reading ? $state.snapshot(reading).highlights : [], toc: $state.snapshot(toc), sections: openSections, cover: openCover };
    try {
      const stored = await settings.load();
      const toMap = destination === 'map';
      const withCover = (toMap || destination === 'vault') && stored[toMap ? 'map.coversFolder' : 'obsidian.coversFolder'] !== '';
      const source = exportBook ? await readExportSource(book.id, { contents: toMap, cover: withCover }) : open;
      if (!source) { error = strings.actionBusy(book.title); return; }
      const cover = withCover ? source.cover : null;
      const details = await readBookDetails(books.find(({ id }) => id === book.id) ?? book);
      const draft = draftNote(book, source.highlights, stored, details, new Date());
      if (toMap) exportOutcome = await exportMap(draftMap(draft, source, stored), cover);
      else if (destination === 'vault') exportOutcome = await exportToVault(draft, cover);
      else if (destination === 'dialog') exportOutcome = await exportToFile(draft);
      else if (destination === 'share') exportOutcome = await shareBookNote(draft);
      else {
        // A refused read (size, encoding) is already an outcome; otherwise merge into the copy.
        const note = file ? await readNoteFile(file) : null;
        exportOutcome = note !== null && typeof note !== 'string'
          ? note
          : await exportSnapshot(draft, note, file?.name);
      }
    } catch (e) { fail(e); }
    finally { exportBusy = false; }
  }
  /**
   * Exports one highlight as a note of its own (OBS-014). A selection becomes a highlight first, with the
   * rules of Highlight; a refused merge has said why, and nothing is exported.
   */
  async function exportQuoteTargeted() {
    if (!current || !delivery || exportBusy) return;
    exportBusy = true; exportOutcome = null; error = '';
    const book = $state.snapshot(current);
    try {
      const target = barHighlight;
      const item = selection ? await highlight() : shownHighlights.find(h => h.cfi === target?.cfi);
      if (!item) return;
      const quoted = $state.snapshot(item);
      commitPending(); // the quote holds what the reader sees, and names a highlight that is saved
      dismissBar();
      const [stored, details] = await Promise.all([settings.load(), readBookDetails(books.find(({ id }) => id === book.id) ?? book)]);
      exportOutcome = await exportQuote(renderQuoteNote(book, quoted, stored, details, new Date()), delivery);
    } catch (e) { fail(e); }
    finally { exportBusy = false; }
  }
  function updateExisting(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void exportBookTo('download', file);
  }
  function downloadCopy() {
    if (exportCopy) exportOutcome = saveCopy(exportCopy);
  }
  /**
   * Highlight the selection, merging it with every highlight it overlaps or touches (spec 4.3 step 2).
   * Nothing but a plain creation is saved here: a merge waits in `pending` for its toast, like a removal.
   * Resolves with the highlight the passage now belongs to, or null when there is none.
   */
  async function highlight(intent: 'mark' | 'note' = 'mark'): Promise<Highlight | null> {
    if (!reading || !selection || !engine) return null;
    // Highlighting the passage just removed restores it, with its note.
    if (pending?.kind === 'removal' && pending.removed.cfi === selection.cfi) {
      const restored = pending.removed;
      selection.clear(); selection = null; undoPending();
      if (intent === 'note') openNote(restored);
      return restored;
    }
    const selected = selection;
    const session = readerSession;
    const visible = shownHighlights.filter(h => h.section === selected.section);
    const same = visible.find(h => h.cfi === selected.cfi);
    if (same) { selected.clear(); selection = null; if (intent === 'note') openNote(same); return same; }
    const spans = engine.measureSpans(selected.section, [selected.cfi, ...visible.map(h => h.cfi)]);
    const selectionSpan = spans.get(selected.cfi);
    const candidates = visible.flatMap(highlight => { const span = spans.get(highlight.cfi); return span ? [{ highlight, span }] : []; });
    const plan: HighlightPlan = selectionSpan
      ? planHighlight({ selection: selectionSpan, candidates, conflicted: new Set(annotationConflicts[current?.id ?? ''] ?? []) })
      : { kind: 'create' };
    selected.clear(); selection = null; focusPage();
    if (plan.kind === 'contained') { if (intent === 'note') openNote(plan.target); return plan.target; }
    if (plan.kind === 'refused') { refuse(plan.reason); return null; }
    if (plan.kind === 'create') {
      const item: Highlight = { id: crypto.randomUUID(), cfi: selected.cfi, text: selected.text, section: selected.section,
        chapter: selected.chapter, offset: selected.offset, note: '', createdAt: new Date().toISOString() };
      reading.highlights.push(item);
      engine.add(item);
      persist();
      if (intent === 'note') openNote(item);
      return item;
    }
    // Any other pending change is saved first; the visible set now equals reading.highlights, so the plan still holds.
    commitPending();
    let merge: MergeResult;
    try {
      const union = engine.unionRange(selected.section, [selected.cfi, ...plan.members.map(m => m.cfi)]);
      merge = finishMerge(plan, union, selected.chapter);
    } catch (e) { fail(e); return null; }
    if (merge.kind === 'refused') { refuse(merge.reason); return null; }
    refusal = null;
    pending = { kind: 'merge', before: merge.before, after: merge.after }; // before the await, so a stop during it commits it
    if (intent === 'note') openNote(merge.after); // the survivor; its toast and Undo wait for the first saved change
    try { await engine.replaceMarks(merge.before, [merge.after]); } catch (e) {
      if (!destroyed && readerSession === session) fail(e);
    }
    return merge.after;
  }
  /** A refused merge changes nothing: it saves what was pending and shows the fixed reason in the one toast slot. */
  function refuse(reason: MergeRefusal) {
    commitPending();
    refusal = annotationStrings.notMerged[reason];
  }
  /** Remove acts on the highlight the bar is beside; the shared delete path raises the toast and its Undo. */
  function removeTargeted() {
    const target = barHighlight;
    barHighlight = null;
    const item = target ? shownHighlights.find(h => h.cfi === target.cfi) : undefined;
    if (item) void deleteHighlight(item);
  }
  /** Opens the note sheet on the highlight the bar is beside. */
  function noteTargeted() {
    const target = barHighlight;
    const item = target ? shownHighlights.find(h => h.cfi === target.cfi) : undefined;
    if (item) openNote(item);
  }
  /** Opens the sheet on a highlight; the bar and any selection are done with. Opening saves nothing. */
  function openNote(item: Highlight) {
    selection?.clear(); selection = null; barHighlight = null;
    noteTarget = { id: item.id, note: item.note, anchor: mapOpen ? mapCard(item.id) : passageAnchor(item) };
  }
  /** The passage as the note card's anchor. A passage that left the page keeps the card where it last was. */
  function passageAnchor(item: Highlight): CardAnchor | undefined {
    let last = engine?.passageRect(item.section, item.cfi);
    return last ? { getBoundingClientRect: () => (last = engine?.passageRect(item.section, item.cfi) ?? last!) } : undefined;
  }
  /** A highlight's card on the book map. */
  function mapCard(id: string): HTMLElement | undefined {
    return readerSurface?.querySelector<HTMLElement>('.book-map [data-id="' + CSS.escape(id) + '"] .quote') ?? undefined;
  }
  /**
   * Saves a note from the sheet (spec 4.3 step 4). A pending change that holds the highlight is committed
   * in the same save, which ends its Undo: Undo would otherwise discard what was typed. A whitespace-only
   * note is stored as '' so the highlight stays plain (FR-17). One persist() for the whole step.
   */
  function saveNote(id: string, note: string) {
    if (!reading) return;
    let highlights = reading.highlights;
    if (pending && heldIds(pending).has(id)) {
      highlights = committedHighlights(highlights, pending);
      pending = null; toastHovered = toastFocused = false;
    }
    const stored = note.trim() === '' ? '' : note;
    reading.highlights = highlights.map(h => h.id === id ? { ...h, note: stored } : h);
    persist();
  }
  /** Saves an unsaved draft now; the sheet stays open. */
  function flushNote() { noteSheet?.flush(); }
  /** The sheet has saved and is going: focus returns to the text (FR-18), or to the card on the map. */
  function closeNote() {
    const id = noteTarget?.id;
    noteTarget = null;
    void tick().then(() => focusFront(id));
  }
  function barAction(action: SelectionBarAction) {
    if (action === 'highlight') void highlight();
    else if (action === 'add-note' || action === 'edit-note') { if (selection) void highlight('note'); else noteTargeted(); }
    else if (action === 'export-quote') void exportQuoteTargeted();
    else if (action === 'remove') removeTargeted();
  }
  /** Drops the bar and, for a selection, the selection under it; nothing is created. */
  function dismissBar() {
    selection?.clear(); selection = null; barHighlight = null;
    focusPage();
  }
  /** Ends the toast: only now is the deletion saved, so Undo never costs a sync operation. */
  function commitPending() {
    if (!pending || !reading) return;
    const held = toast?.contains(document.activeElement);
    reading.highlights = committedHighlights(reading.highlights, pending);
    pending = null; toastHovered = toastFocused = false;
    persist();
    if (held) void tick().then(() => focusFront());
  }
  /** Drops the pending change. Nothing was saved, so Undo never calls persist(). */
  function undoPending() {
    if (!pending) return;
    const restored = pending.kind === 'removal' ? pending.removed : null;
    if (restored) engine?.add(restored);
    if (pending.kind === 'merge') {
      const session = readerSession;
      engine?.replaceMarks([pending.after], pending.before).catch(e => { if (!destroyed && readerSession === session) fail(e); });
    }
    pending = null; toastHovered = toastFocused = false;
    void tick().then(() => focusFront(restored?.id));
  }
  /** Focus stays on the surface in front: the map card named by `id` or the map's Close, else the page. */
  function focusFront(id?: string) {
    if (!mapOpen) { focusPage(); return; }
    const card = id ? mapCard(id) : undefined;
    (card ?? readerSurface?.querySelector<HTMLElement>('.book-map .icon-button'))?.focus();
  }
  function closeCardActions() {
    const id = cardActions?.id;
    cardActions = null;
    void tick().then(() => focusFront(id));
  }
  function noteFromCard() {
    const item = cardActions;
    cardActions = null;
    if (item) openNote(item);
  }
  function deleteFromCard() {
    const item = cardActions;
    cardActions = null;
    if (item) void deleteHighlight(item);
  }
  async function deleteHighlight(item: Highlight) {
    const session = readerSession;
    if (!reading || !session) return;
    commitPending();
    refusal = null;
    pending = { kind: 'removal', removed: item }; // before the await, so a second Delete finds it
    // The pressed button is gone with its card, so Undo takes the focus.
    void tick().then(() => toast?.querySelector('button')?.focus({ preventScroll: true }));
    try { await engine?.remove(item); } catch (e) {
      if (!destroyed && readerSession === session) fail(e);
    }
  }
  /** Everything in the Appearance panel goes back to its default (bible §6.5). */
  function resetAppearance() {
    changeAppearance(defaultAppearance(appearancePreference));
    changeTypography({ ...DEFAULT_TYPOGRAPHY });
    changeExtras({ ...DEFAULT_PAGE_EXTRAS });
    changeStatusMode('time');
  }
  function changeExtras(change: Partial<PageExtras>) {
    extras = normalizePageExtras({ ...extras, ...change });
    try { savePageExtras(extras); } catch (e) { fail(e); }
  }
  function changeStatusMode(mode: StatusMode) {
    statusMode = mode;
    try { saveStatusMode(statusMode); } catch (e) { fail(e); }
  }
  /** The page's tap zones follow the preference, for the open book and the next one. */
  $effect(() => {
    const preset = extras.tapZones;
    untrack(() => { if (engine) engine.tapPreset = preset; });
  });
  /**
   * The minute timer runs only while something shows the time: the reader's clock, or Settings
   * and the sync details, which say when the last run was (and must not keep "today" past midnight). It ticks at the
   * minute's change so it never shows a stale minute, and nothing runs while neither is open.
   */
  $effect(() => {
    if (!(extras.clock && current) && !settingsOpen && !syncPanelOpen) return;
    // Local dates only: reading `now` here would make the effect re-run on its own writes.
    const untilNextMinute = (at: Date) => 60000 - at.getSeconds() * 1000 - at.getMilliseconds();
    const start = new Date();
    now = start;
    let timer = setTimeout(function tick() { const at = new Date(); now = at; timer = setTimeout(tick, untilNextMinute(at)); }, untilNextMinute(start));
    return () => clearTimeout(timer);
  });
  /** The battery level is read only while it is shown; the listener goes with it. */
  $effect(() => {
    if (!extras.battery || !current || !batterySupported) return;
    let manager: { level: number; addEventListener(type: string, listener: () => void): void; removeEventListener(type: string, listener: () => void): void } | null = null;
    let stopped = false;
    const update = () => { if (manager) batteryLevel = manager.level; };
    (navigator as Navigator & { getBattery(): Promise<NonNullable<typeof manager>> }).getBattery().then(value => {
      if (stopped) return;
      manager = value; update(); value.addEventListener('levelchange', update);
    }).catch(() => { batteryLevel = null; });
    return () => { stopped = true; manager?.removeEventListener('levelchange', update); };
  });
  function commitIfHidden() { if (document.hidden) commitPending(); }
  $effect(() => {
    if (refusal === null) return;
    const timer = setTimeout(() => { refusal = null; }, 6000);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    // The toast waits behind the open sheet, so closing it unchanged still leaves the Undo.
    if (!pending || toastHovered || toastFocused || noteTarget || cardActions) return;
    const timer = setTimeout(commitPending, 6000);
    return () => clearTimeout(timer);
  });
  function cycleStatus(event: MouseEvent) {
    // Scrolled, there are no pages to switch to; the choice waits for the Pages layout.
    if (!scrolledPage) changeStatusMode(nextStatusMode(statusMode));
    // After a tap the focus returns to the page, so Space turns it; a keyboard press stays on the button.
    if (event.detail > 0) focusPage();
  }
  function nav(direction: number) { engine?.navigate(direction).catch(fail); }
  /** Null where the shell has no volume keys to give: Linux, iOS and the browser preview. */
  const volumeKeys = shellVolumeKeys(window);
  /**
   * The volume keys are held only while a press turns something: a page, or a page of the E-ink book
   * map (bible §8.2). Under any other layer they are the volume again.
   */
  const volumeKeysHeld = $derived(!!current && volumeKeysTurnPages(extras, appearance) && !exportOpen && !settingsOpen && !noteTarget
    && !cardActions && (panel === null || (mapOpen && eink)));
  function turnWithVolume(key: VolumeKey): void {
    const forward = key === 'down';
    if (mapOpen) bookMap?.turnPage(forward ? 1 : -1);
    else nav(forward === (engine?.rtl ?? false) ? -1 : 1);
  }
  $effect(() => {
    if (!volumeKeys || !volumeKeysHeld) return;
    return untrack(() => followVolumeKeys(volumeKeys, turnWithVolume));
  });
  function go(target: string) { engine?.goTo(target).then(() => { panel = null; exportOpen = false; controls = false; }).catch(fail); }
  /**
   * Follows a link from an exported note (spec OBS-017). Another open book is closed first, as `Library`
   * does; the book then opens as from its card, so it may ask for the reading position before.
   */
  async function followLink({ bookId, highlightId }: HighlightLink): Promise<void> {
    error = '';
    if (current?.id === bookId) {
      flushNote();
      noteTarget = null; cardActions = null; settingsOpen = false;
      showLinked(highlightId);
      return;
    }
    const book = books.find(({ id }) => id === bookId);
    if (!book) { error = strings.linkedBookMissing; return; }
    if (current) await closeBook();
    linkedHighlight = highlightId;
    try { await openExisting(book); }
    finally { if (!resume) linkedHighlight = null; }
  }
  /** Goes to a highlight of the open book; one that was deleted, or merged into another, is reported and the page stays. */
  function showLinked(highlightId: string): void {
    const item = shownHighlights.find(({ id }) => id === highlightId);
    if (item) { refusal = null; go(item.cfi); } else refusal = readerStrings.linkedHighlightMissing;
  }
  $effect(() => {
    if (!openedLink || !canFollowLink) return;
    const link = openedLink;
    openedLink = null;
    untrack(() => void followLink(link));
  });
  function openView(): void {
    viewOpen = true;
  }

  function changeView(next: LibraryView): void {
    libraryView = next;
    // The choice applies even when it cannot be kept; only the next launch loses it (FR-20).
    try { saveLibraryView(next); } catch { /* no notice */ }
  }

  async function closeView(): Promise<void> {
    viewOpen = false;
    await tick();
    viewButton?.focus({ preventScroll: true });
  }

  function openSeriesFolder(key: string): void {
    openSeries = key;
  }

  async function closeSeriesFolder(): Promise<void> {
    const key = openSeries;
    openSeries = null;
    await tick();
    if (key !== null) folderCards.get(key)?.focus({ preventScroll: true });
  }

  /**
   * Closes the pending review and says whether there was one (bible §9.3). The sheet and the
   * confirmations are modal dialogs that take their own Escape and Back through the layers.
   */
  function escapeInner(): boolean {
    // The adoption is running: the dialog holds its dismissal, so Back does too.
    if (resumeAdopting) return true;
    if (resume) { void cancelResume(); return true; }
    return false;
  }
  const android = isTauri() && /Android/.test(navigator.userAgent);
  /** Whether Back has something of the app's to close. */
  const libraryLayers = $derived<LibraryLayers>({
    settings: settingsOpen,
    exportSheet: exportOpen,
    metadataForm: editing !== null,
    // An eviction runs without a question, so its plan is no layer.
    confirmation: pendingClear !== null || pendingMerge !== null || (lifecyclePlan !== null && lifecyclePlan.action !== 'evict'),
    bookActions: sheetModel !== null,
    review: resume !== null,
    viewSheet: viewOpen,
    seriesFolder: openSeries !== null,
    syncPanel: syncPanelOpen,
  });
  /** A link waits for what must not be interrupted: work under way, a question, or details being typed. */
  const canFollowLink = $derived(shelfRead && !busy && !exportBusy && !closingReader && !syncTransition && !lifecycleBusy
    && !libraryLayers.review && !libraryLayers.confirmation && !libraryLayers.metadataForm);
  const backNeeded = $derived(!!current || topLibraryLayer(libraryLayers) !== null);
  /** Opening moves the focus into the panel so a keyboard or screen-reader user lands on the status (bible §6.6). */
  async function openSyncPanel(): Promise<void> {
    syncPanelOpen = true;
    void refreshCatalog();
    await tick();
    syncPanelElement?.focus();
  }
  /** Closing hands the focus back to the sync line. */
  async function closeSyncPanel(): Promise<void> {
    syncPanelOpen = false;
    await tick();
    syncLineButton?.focus();
  }
  /** Closes the sync details and leaves the focus where the reader put it. */
  function dismissSyncPanel(): void {
    syncPanelOpen = false;
  }
  /**
   * The details float over the shelf, so tabbing on to the shelf closes them instead of hiding the focus under them.
   * Only Tab counts: an action inside the details may hand the focus to a card, and they stay open then.
   */
  function leaveSyncPanel(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || !syncPanelOpen || !(event.target instanceof Element)) return;
    if (!event.target.closest('.sync-panel, .sync-line, .library > header, dialog')) dismissSyncPanel();
  }
  /**
   * Opens Settings over the library or the open book. The sync details close first so two panels never stack, and a
   * native page opened before the first snapshot read finished asks for it once.
   */
  function openSettings(entry: SettingsEntry = 'page'): void {
    settingsEntry = entry;
    syncPanelOpen = false;
    vaultWanted = false;
    exportAfterSettings = false;
    settingsOpen = true;
    void exportSettings.load().then(showVault);
    if (isTauri() && !syncSnapshotReady) void refreshForegroundSettings();
    if (entry !== 'page') void refreshCatalog();
  }
  /** What the state asks for is done in Settings, at the page of that step. */
  function answerSync(action: OverviewAction): void {
    openSettings(action === 'connect' ? 'sync' : action);
  }
  async function closeSettings(): Promise<void> {
    if (!settingsOpen) return;
    settingsOpen = false;
    if (exportAfterSettings) { await openExport(exportBook); return; }
    await tick();
    (settingsEntry === 'page' ? gearButton : syncLineButton)?.focus();
  }
  /** Runs once the export settings are read: before that, there is no vault field to go to. */
  async function showVault(): Promise<void> {
    if (!vaultWanted) return;
    vaultWanted = false;
    await tick();
    exportMenu?.arrive();
  }
  /** Android Back closes the topmost layer and never more than one (bible §2). */
  function goBack(): void {
    if (!current) {
      switch (topLibraryLayer(libraryLayers)) {
        case 'settings': if (!settingsPage?.back()) void closeSettings(); break;
        case 'export': closeExport(); break;
        case 'metadata-form': void closeMetadataForm(); break;
        case 'confirmation': if (pendingClear) void cancelClear(); else if (pendingMerge) void cancelMerge(); else void cancelLifecycle(); break;
        case 'book-actions': void closeBookActions(); break;
        case 'review': escapeInner(); break;
        case 'view-sheet': void closeView(); break;
        case 'series-folder': void closeSeriesFolder(); break;
        case 'sync-panel': if (!choiceList?.back()) void closeSyncPanel(); break;
        case null: break;
      }
      return;
    }
    if (settingsOpen) { if (!settingsPage?.back()) void closeSettings(); }
    else if (noteTarget) { noteSheet?.flush(); closeNote(); }
    else if (cardActions) closeCardActions();
    else if (selection || barHighlight) dismissBar();
    else if (exportOpen) closeExport();
    else if (panel) { if (!appearancePanel?.back()) closePanel(); }
    else if (controls) toggle();
    else void closeBook();
  }
  $effect(() => {
    if (!android || !backNeeded) return;
    return untrack(() => followBackButton(handler => onBackButtonPress(handler), goBack, fail));
  });
  /** A plain, single press of a letter: a chord, an IME composition or a held key is not a command. */
  function isPlainKey(event: KeyboardEvent, letter: 'h' | 'n' | 'e'): boolean {
    return event.key.toLowerCase() === letter && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.repeat;
  }
  /** Keys from the window and, through the engine, from inside the book's frame. */
  function key(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (!current) {
      if (event.key !== 'Escape') return;
      // Settings, the sheets, the confirmations, the reviews and the folder are native dialogs and take their own Escape.
      if (topLibraryLayer(libraryLayers) === 'sync-panel') { event.preventDefault(); void closeSyncPanel(); }
      return;
    }
    if (settingsOpen) return; // a page of its own: no key of it turns the book behind
    const target = event.target as HTMLElement | null;
    // Text entry keeps its own keys; Escape must still work from buttons (FR-27). The status
    // button keeps page turns live, but Space and Enter press it like any button.
    if (target?.matches('input, textarea, select')) return;
    if (event.key === 'Escape') {
      if (selection || barHighlight) dismissBar();
      else if (exportOpen) closeExport();
      else if (panel) { if (!appearancePanel?.back()) closePanel(); }
      else toggle();
    }
    else if (isPlainKey(event, 'h') && (selection || barHighlight)) {
      // H is the bar's Highlight; on a highlight there is nothing to add, so it only closes the bar.
      event.preventDefault();
      if (selection) void highlight(); else dismissBar();
    }
    else if (isPlainKey(event, 'n') && (selection || barHighlight)) {
      event.preventDefault();
      if (selection) void highlight('note'); else noteTargeted();
    }
    else if (isPlainKey(event, 'e') && (selection || barHighlight)) {
      event.preventDefault();
      void exportQuoteTargeted();
    }
    else {
      // An open panel keeps its keys, so the book map scrolls instead of turning the page behind it.
      const action = keyAction(event, engine?.rtl ?? false, scrolledPage);
      const presses = event.key === ' ' || event.key === 'Enter';
      if (!action || panel || exportOpen || target?.closest(presses ? 'button, a, summary' : 'button:not(.status), summary')) return;
      event.preventDefault();
      if (action === 'up' || action === 'down') engine?.scrollLines(action === 'down' ? 1 : -1, event.repeat).catch(fail);
      else if (action !== 'controls') nav(action === 'left' ? -1 : 1);
      else if (!event.repeat) toggle();
    }
  }
</script>

<svelte:window onkeydown={key} onkeyup={leaveSyncPanel} />

{#snippet bookCard(item: ShelfEntry, caption: string | null)}
  {@const book = item.origin === 'local' ? item.entry : null}
  <BookCard
    entry={book ?? { id: item.key, title: item.book.title, author: item.book.authors.map(person => person.name).join(', ') }}
    availability={item.origin === 'local' ? undefined : 'not-on-device'}
    download={item.origin === 'local' ? undefined : downloadState(item.key)}
    coverUrl={coverUrls[item.key] ?? undefined}
    {caption}
    mark={marks.get(item.key)?.mark ?? { kind: 'none' }}
    {strings}
    disabled={book !== null && (busy || closingReader || resume !== null)}
    actionsOpen={bookActionsKey === item.key}
    onactions={trigger => openBookActions(item.key, trigger)}
    onopen={() => { if (item.origin === 'local') void openExisting(item.entry); else tapCloudBook(item); }}
    bind:element={() => libraryRows[item.key], value => { libraryRows[item.key] = value; }}
  />
{/snippet}

<!-- What a book asks or reports: rendered once, inside the open series folder or in the library. -->
{#snippet libraryFlows()}
  {#if resume}
    <ResumeReview result={resume.result} confirm={confirmResume} keepLocal={keepLocalPosition} cancel={cancelResume} />
  {/if}
  {#if lifecycleMessage}<p role="status" data-lifecycle-status>{lifecycleMessage}</p>{/if}
{/snippet}

<!-- The cloud that synchronizes (bible §6.2, §6.6), written once for the library header and the reader's
     top bar. It is aria-disabled, not disabled, while no run can start: a tap then shows the reason. -->
{#snippet syncCloud(describedBy: string)}
  <button class="icon-button" aria-label={syncStrings.synchronizeNow} aria-describedby={describedBy} aria-disabled={syncDisabledReason !== null} data-sync-mark={syncIconMark} onclick={tapSyncCloud}><Icon name="sync" mark={syncIconMark} /></button>
{/snippet}

<!-- The sync details, written once for the library and the reader (bible §6.2, §6.6). The reader leads to no setup:
     what needs one is said, and done from the library. -->
{#snippet syncDetails(inReader: boolean)}
  {#if !isTauri() || syncSnapshotReady || syncUnreadable}
    <SyncDetails state={syncStatusView.state} mark={syncIconMark} {facts} running={syncRunning} oncancel={cancelForegroundSync}
      overview={inReader && choices.length && syncIconMark === 'attention' && overview.text === syncStrings.overview.choicesText
        ? { ...overview, text: syncStrings.overview.choicesInLibrary } : overview}
      choices={inReader || !isTauri() ? undefined : syncChoiceList}
      onaction={inReader ? undefined : answerSync} onmanage={inReader || !isTauri() ? undefined : () => openSettings('sync')} />
  {/if}
{/snippet}
{#snippet syncChoiceList()}
  <SyncChoices bind:this={choiceList} {choices} catalog={shelvedCatalog} resolve={resolveCatalogConflict} resolveRemote={resolveRemoteCatalogConflict}
    refresh={refreshCatalog} {annotationFlow} disabled={busy || closingReader || lifecycleBusy || lifecyclePlan !== null || syncTransition || resume !== null} />
{/snippet}
{#snippet syncTechnical()}
  <SyncTechnical outcome={foregroundState?.outcome ?? null} materialization={lifecycleReport} lastSuccess={syncStatusView.lastSuccess}
    catalog={current ? null : shelvedCatalog} disabled={syncDisabledReason !== null || syncRunning} message={lifecycleMessage} onverify={verifyCopy} />
{/snippet}

{#snippet exportRows(onopen: (kind: ExportKind) => void)}
  <ExportMenu bind:this={exportMenu} form={exportSettings} strings={exportStrings} shared={delivery === 'share'} {onopen} />
{/snippet}
{#snippet exportForm(kind: ExportKind)}
  {@const values = exportSettings.values}
  {#if !values}
    <!-- An export that is not set up opens its menu before the settings are read. -->
    {#if exportSettings.unreadable}<p class="settings-note">{exportStrings.unreadable}</p>{/if}
  {:else if kind === 'note'}
    <NoteSettings form={exportSettings} {values} strings={exportStrings} />
  {:else if kind === 'map'}
    <MapSettings form={exportSettings} {values} strings={exportStrings} />
  {:else if kind === 'quote'}
    <QuoteSettings form={exportSettings} {values} strings={exportStrings} shared={delivery === 'share'} />
  {/if}
{/snippet}
{#snippet exportNotice()}
  {#if exportView}
    <div class="notice" role={exportView.success ? 'status' : 'alert'}>
      {exportView.text}
      {#if exportCopy}<button class="text-button" onclick={downloadCopy}>{exportStrings.downloadCopy}</button>{/if}
      <button class="text-button" onclick={() => exportOutcome = null}>{exportStrings.dismiss}</button>
    </div>
  {/if}
{/snippet}
<!-- The modal export sheet makes everything outside it inert, so it draws the notices itself. -->
{#snippet sheetNotices()}
  {@render exportNotice()}
  {@render appNotices()}
{/snippet}
{#snippet appNotices()}
  {#if busy}<div class="notice" role="status">{importProgress || strings.openingBook}</div>{/if}
  {#if libraryToast && !current}<div class="notice" role="status">{libraryToast}</div>{/if}
  {#if error}<div class="notice error" role="alert"><span class="error-text">{error}</span><button class="text-button" onclick={() => error = ''}>{strings.dismiss}</button></div>{/if}
{/snippet}

<!-- Both e-ink appearances share the rules of `eink`; only their colours differ, and those are custom properties. -->
<main data-appearance={eink ? 'eink' : appearance} class:reading={current !== null} style={Object.entries(pageVariables).map(([name, value]) => `${name}: ${value}`).join('; ')}>
  {#if !current}
    <section class="library">
      <!-- Header (bible §6.6): wordmark, sync now, import and settings. -->
      <header>
        <h1>minima</h1>
        {@render syncCloud('sync-line')}
        <button class="icon-button" aria-label={strings.importEpub} bind:this={importButton} onclick={() => { dismissSyncPanel(); input?.click(); }} disabled={busy || closingReader || resume !== null}><Icon name="import" /></button>
        <button class="icon-button" aria-label={settingsStrings.settings} bind:this={gearButton} onclick={() => openSettings()} disabled={busy || closingReader || (resume !== null && !resumeAdopting) || (lifecyclePlan !== null && !lifecycleBusy)}><Icon name="settings" /></button>
      </header>
      <!-- The state in words, and the way to the sync details, as the reader's title line is (bible §6.2, §6.6). -->
      <p class="sync-line" id="sync-line" aria-live="polite">
        {#if syncLine}<button aria-label={syncLine.replace(/\.$/, '') + '. ' + syncStrings.showStatus} aria-expanded={syncPanelOpen} bind:this={syncLineButton} onclick={() => void (syncPanelOpen ? closeSyncPanel() : openSyncPanel())}><span>{syncLine}</span><Icon name="forward" /></button>{/if}
      </p>
      <!-- The sync details (bible §6.6) float over the shelf, which never moves; the invisible layer behind them
           takes the press that closes them. -->
      {#if syncPanelOpen}<div class="sync-dismiss" aria-hidden="true" onclick={() => void closeSyncPanel()}></div>{/if}
      <div class="sync-panel" tabindex="-1" bind:this={syncPanelElement} hidden={!syncPanelOpen}>
        {#if syncPanelOpen}{@render syncDetails(false)}{/if}
      </div>
      <input type="file" accept={isTauri() ? undefined : '.epub,application/epub+zip'} bind:this={input} multiple onchange={importChosen} oncancel={importChosen} hidden />
      {#if shelfEntries.length === 0}
        <p class="empty">{strings.emptyLibrary}</p>
      {/if}
      {#if continueBook}
        {@const book = continueBook}
        {@const where = lastRead ? lastReadWhere(lastRead) : ''}
        <!-- Named "Continue reading" and described by the book, so the title names only its cover below. -->
        <button class="continue" bind:this={continueButton} aria-label={strings.continueReading} aria-describedby="continue-details" onclick={() => openExisting(book)} disabled={busy || closingReader || resume !== null}>
          <span class="continue-cover"><BookCover title={book.title} author={book.author} language={book.language} src={coverUrls[book.id]} /></span>
          <span class="continue-text" id="continue-details">
            <span class="eyebrow">{strings.continueReading}</span>
            <strong lang={book.language ?? undefined}>{book.title}</strong>
            {#if book.author}<span class="muted" lang={book.language ?? undefined}>{book.author}</span>{/if}
            {#if where}<span class="where">{where}</span>{/if}
          </span>
        </button>
      {/if}
      {#if shelfEntries.length}
        <LibraryGrid groups={arranged} groupBy={libraryView.groupBy} count={shelfEntries.length} entries={entriesByKey} {strings} book={bookCard}
          onview={openView} viewDisabled={resume !== null || lifecyclePlan !== null} bind:viewButton
          {coverUrls} {folderCards} onfolder={openSeriesFolder} folderDisabled={busy || closingReader || resume !== null} />
      {/if}
      {#if openFolder}
        <SeriesFolder name={openFolder.name} books={openFolder.books} entries={entriesByKey} {strings} book={bookCard} onclose={closeSeriesFolder}
          {escapeInner} flows={libraryFlows} notices={appNotices} />
      {/if}
      {#if pendingClear}
        {@const { plan, title } = pendingClear}
        <ConfirmDialog title={strings.clearTitle(plan.highlights, plan.notes)}
          body={isTauri() ? strings.clearBody(title, plan.highlights) : strings.clearBodyLocal(title, plan.highlights)}
          cancelLabel={strings.cancel} confirmLabel={strings.clearConfirm} pending={clearing} oncancel={cancelClear} onconfirm={confirmClear} />
      {/if}
      {#if pendingMerge}
        {@const { title, copyIds } = pendingMerge}
        <ConfirmDialog title={strings.mergeTitle(title)} body={strings.mergeBody(copyIds.length)} cancelLabel={strings.cancel}
          confirmLabel={strings.mergeConfirm} tone="primary" pending={lifecycleBusy} oncancel={cancelMerge} onconfirm={confirmMerge} />
      {/if}
      <!-- The one question of the lifecycle (bible §6.7): a modal dialog above the sheet and the folder. Eviction asks nothing. -->
      {#if lifecyclePlan && lifecyclePlan.action !== 'evict'}
        <ConfirmDialog title={lifecyclePlan.title} body={lifecyclePlan.consequence} cancelLabel={lifecyclePlan.cancelLabel}
          confirmLabel={lifecyclePlan.confirmLabel} tone={lifecyclePlan.action === 'remove' ? 'danger' : 'primary'}
          pending={lifecycleBusy} oncancel={cancelLifecycle} onconfirm={confirmLifecycle} />
      {/if}
      {#if bookActionsKey !== null && sheetModel}
        <BookActionsSheet model={sheetModel} {strings} onaction={runSheetRow} onclose={closeBookActions} notices={appNotices} />
      {/if}
      {#if editing}
        <MetadataSheet book={editing} {strings} onsave={saveMetadata} onclose={closeMetadataForm} notices={appNotices} />
      {/if}
      {#if viewOpen}
        <ViewSheet view={libraryView} {strings} anchor={viewButton} onchange={changeView} onclose={closeView} notices={appNotices} />
      {/if}
      {#if !openFolder}{@render libraryFlows()}{/if}
    </section>
  {:else}
    <section class="reader" class:has-toast={pending || refusal} class:has-running-head={extras.runningHead} aria-label={readerStrings.reader} tabindex="-1" bind:this={readerSurface}>
      <!-- Under the book map the page, its keyboard ways and the status line are inert, so Tab and a
           screen reader stay on the map (bible §9.3, §11). -->
      <div class="publication" bind:this={host} inert={mapOpen}></div>
      <!-- Keyboard and screen reader ways to what taps and arrow keys do; drawn only while
           focused, so the page keeps only the book and the status line (P1, bible §6.2). -->
      <button class="reveal" inert={mapOpen} onclick={() => nav(-1)}>{readerStrings.previousPage}</button>
      <button class="reveal" inert={mapOpen} onclick={revealControls} aria-expanded={controls}>{readerStrings.readingControls}</button>
      <!-- A tap switches between the time and the pages left (bible §4.5); it no longer opens the controls. -->
      <!-- Hidden, not removed, while the controls show it in the position row: its row keeps its
           height, so the publication never resizes (bible §6.1). -->
      <button class="status" class:concealed={controls && !mapOpen} inert={mapOpen} aria-label={statusName} bind:this={statusButton} onclick={cycleStatus}>{statusLine}</button>
      <!-- Opt-in page extras (bible §6.5): decoration for sighted readers, so hidden from screen readers. -->
      {#if extras.runningHead && chapterLabel && !controls}<p class="running-head" aria-hidden="true">{chapterLabel}</p>{/if}
      {#if extras.clock}<span class="page-extra clock" aria-hidden="true">{clockText(now)}</span>{/if}
      {#if extras.battery && batteryText(batteryLevel)}<span class="page-extra battery" aria-hidden="true">{batteryText(batteryLevel)}</span>{/if}
      <button class="reveal" inert={mapOpen} onclick={() => nav(1)}>{readerStrings.nextPage}</button>
      <!-- Notices are toasts and banners (bible §6.7); the wrapper is out of the grid flow so the
           saved line cannot resize the publication. -->
      <div style="position:absolute;top:calc(var(--inset-top) + var(--minima-touch-target) + 1rem + 2px);left:0;right:0;z-index:3">
        <ReaderNotices
          {saveStatus}
          {resumeFallback}
          onretry={() => { readerSession?.retry(); }}
          ondismissFallback={() => { resumeFallback = false; }}
        />
      </div>
      <!-- Outside the notices wrapper, whose stacking context would put it under the book map. -->
      {#if pending || refusal}
        <div class="notice reader-notice annotation-toast" role="status" bind:this={toast} bind:offsetHeight={toastHeight} out:fade={{ duration: motion.toast, easing: cubicOut }}
          style:--banners={(saveStatus.kind === 'failed' ? 1 : 0) + (resumeFallback ? 1 : 0)}
          onpointerenter={() => { toastHovered = true; }} onpointerleave={() => { toastHovered = false; }}
          onfocusin={e => { toastFocused = (e.target as Element).matches(':focus-visible'); }} onfocusout={() => { toastFocused = false; }}>
          <span id="removal-message">{pending ? (pending.kind === 'merge' ? annotationStrings.highlightsMerged : annotationStrings.highlightRemoved) : refusal}</span>
          <!-- Undo takes the focus, so its description says what happened. -->
          {#if pending}<button class="text-button" type="button" aria-describedby="removal-message" onclick={undoPending}>{annotationStrings.undo}</button>{/if}
        </div>
      {/if}
      {#if controls && !mapOpen}
        <header class="reader-top" out:fade={{ duration: motion.controlsOut, easing: cubicOut }}>
          <button class="icon-button" aria-label={readerStrings.library} bind:this={libraryButton} onclick={closeBook} disabled={busy || exportBusy || closingReader}><Icon name="library" /></button>
          <!-- The chapter and sync state is a 48 px button that opens the sync detail (bible §6.2). -->
          <button class="reader-title" aria-label={current.title + '. ' + (chapterLabel ? chapterLabel + ' · ' + readerSync : readerSync) + '. ' + syncStrings.showStatus} aria-expanded={panel === 'sync'} onclick={() => { panel = panel === 'sync' ? null : 'sync'; }}><span class="book-title">{current.title}</span><span class="chapter">{chapterLabel ? chapterLabel + ' · ' + readerSync : readerSync}</span></button>
          {@render syncCloud('reader-sync')}
          <!-- Says the outcome of a tap on the cloud, whose mark alone a screen reader does not hear. -->
          <span class="visually-hidden" id="reader-sync" role="status">{readerSync}</span>
        </header>
        <div class="reader-tools" out:fade={{ duration: motion.controlsOut, easing: cubicOut }}>
          <div class="position">
            <div class="track" aria-hidden="true"><span style:width={Math.round(bookFraction * 1000) / 10 + '%'}></span></div>
            <!-- While the controls are open the status line moves into this row, so nothing
                 sits under the bar (bible §6.2, approved mockup). -->
            <p><span>{chapterPosition(toc, chapterHref) ?? chapterLabel}</span><button class="status" aria-label={statusName} onclick={cycleStatus}>{statusLine}</button></p>
            <!-- On the controls' own surface, so it never lies over the book's text (bible §6.7). -->
            <SaveLine {saveStatus} />
          </div>
          <nav aria-label={readerStrings.readingControls} bind:this={toolsNav}>
            {#each [['toc', 'contents'], ['highlights', 'highlights'], ['appearance', 'appearance']] as const as [id, icon] (id)}
              <button class="tab" data-tab={id} aria-pressed={panel === id} onclick={() => openPanel(id)}><span class="tab-icon"><Icon name={icon} /></span><span>{PANEL_TITLES[id]}</span></button>
            {/each}
          </nav>
        </div>
      {/if}
      {#if selection}
        <SelectionBar anchor={selection.rect} obstructionTop={toastBottom} actions={selectionActions} strings={annotationStrings} onaction={barAction} />
      {:else if barHighlight}
        <SelectionBar anchor={barHighlight.rect} obstructionTop={toastBottom} actions={highlightActions} strings={annotationStrings} onaction={barAction} />
      {/if}
      {#if noteTarget}
        {@const target = noteTarget}
        <NoteSheet bind:this={noteSheet} note={target.note} anchor={target.anchor} strings={annotationStrings} onsave={note => saveNote(target.id, note)} onclose={closeNote} />
      {/if}
      {#if mapOpen && current && reading}
        <BookMap bind:this={bookMap} title={current.title} author={current.author} {toc} highlights={shownHighlights} {openings} strings={annotationStrings}
          filter={panel === 'highlights' ? 'highlights' : mapFilter} currentHref={chapterHref} fraction={bookFraction}
          remaining={statusBrief} activeCfi={activeAnnotation} paged={eink} covered={exportOpen} fadeOut={motion.controlsOut}
          onfilter={showMap} ongo={go} onactions={item => { cardActions = item; }} onclose={closePanel} onexport={() => void openExport(null)} />
      {/if}
      {#if cardActions}
        <HighlightActionsSheet hasNote={cardActions.note.trim() !== ''} strings={annotationStrings} anchor={mapCard(cardActions.id)}
          onnote={noteFromCard} ondelete={deleteFromCard} onclose={closeCardActions} />
      {/if}
      {#if panel === 'sync'}
        <aside class="panel" aria-label={PANEL_TITLES[panel]} out:fade={{ duration: motion.controlsOut, easing: cubicOut }}>
          <header><h2>{PANEL_TITLES[panel]}</h2><button class="icon-button" aria-label={readerStrings.close} onclick={closePanel}><Icon name="close" /></button></header>
            <!-- The same status the library's sync line opens (bible §6.2). -->
            {@render syncDetails(true)}
        </aside>
      {:else if panel === 'appearance'}
        <AppearancePanel bind:this={appearancePanel} fadeOut={motion.controlsOut} {appearance} preference={appearancePreference} {typography} {extras} {statusMode} {batterySupported} volumeKeysSupported={volumeKeys !== null}
          ontheme={name => changeAppearance(chooseTheme(appearancePreference, name))}
          onfollow={on => changeAppearance(setFollowSystem(appearancePreference, on))}
          ontypography={changeTypography} onextras={changeExtras} onstatus={changeStatusMode}
          onreset={resetAppearance} onclose={closePanel} />
      {/if}
    </section>
  {/if}
  <!-- Over the book map from its header, or over the library from the book actions (bible §6.3.1). -->
  {#if exportOpen}
    <ExportSheet strings={exportStrings} {delivery} {vault} {notesFolder} {canvasFolder} busy={exportBusy}
      anchor={exportAnchor} align={exportBook ? 'start' : 'end'}
      onaction={chooseExport} onclose={closeExport} notices={sheetNotices} />
    <input type="file" accept=".md,text/markdown" bind:this={noteInput} onchange={updateExisting} hidden />
  {:else}
    {@render exportNotice()}
  {/if}
  <!-- Opened by the library's gear, or by an export that is not set up yet; a modal page of its own (bible §6.8), above the library or the book. -->
  {#if settingsOpen}
    <SettingsPage bind:this={settingsPage} strings={settingsStrings} entry={settingsEntry} {eink} oneink={changeEink} preview={settingsPreview}
      ready={syncSnapshotReady} unreadable={syncUnreadable} snapshot={syncSnapshot}
      state={syncStatusView.state} mark={syncIconMark} {overview} lastSuccess={currentSuccess} {now} transition={syncTransition}
      onbeforechange={beginSyncSettingsChange} onchanged={endSyncSettingsChange} onrestore={restoreRemoved}
      cloud={cloudView} cloudUnread={catalogUnread} covers={coverUrls} cloudRestarted={foregroundState?.outcome?.reason === 'cloud-restarted'}
      onsyncopen={() => { void refreshCatalog(); }} oncleanup={cleanCloud} oncleanupcancel={cancelForegroundSync}
      onclose={closeSettings} notices={appNotices} exports={exportRows} {exportForm} {exportTitles} technical={syncTechnical} />
  {/if}
  <!-- Rendered once: inside the View sheet while it is open. -->
  {#if !viewOpen && !openFolder && !settingsOpen && !exportOpen}{@render appNotices()}{/if}
</main>
