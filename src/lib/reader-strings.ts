// SPDX-License-Identifier: MPL-2.0
/**
 * English and Italian entries for the reading view: its controls, the status line, the book map,
 * the Appearance panel and its notices (bible §4.5, §6.1 to §6.5, §6.7).
 */
import type { ThemeName } from './appearance';
import type { MapFilter } from './book-map';
import type { TapPreset } from './tap-zones';
import type { Typography } from './typography';
import { counter, UI_LANGUAGE, type UiLanguage } from './ui-language';

export const APPEARANCE_PAGES = ['text', 'spacing', 'page', 'turning'] as const;
export type AppearancePage = typeof APPEARANCE_PAGES[number];

export interface ReaderStrings {
  /** Accessible name of the reading view. */
  reader: string;
  previousPage: string; nextPage: string; readingControls: string;
  library: string; close: string; dismiss: string;
  contents: string; highlights: string; appearance: string; synchronization: string;

  /** Chapter time and pages. The short forms leave out "in chapter", since they sit under the chapter. */
  chapterTimeUnknown: string; endOfChapter: string;
  timeLeftInChapter(time: string): string; timeLeft(time: string): string;
  lastPageOfChapter: string; lastPage: string;
  pagesLeftInChapter(pages: number): string; pagesLeft(pages: number): string;
  /** What a tap on the status line does, after its text in the accessible name. */
  showTimeLeft: string; showPagesLeft: string;

  chapterOf(chapter: number, chapters: number): string;
  percentRead(percent: number): string;
  highlightCount(highlights: number): string;
  mapFilter: Readonly<Record<MapFilter, string>>;
  /** Accessible name of the filter group. */
  show: string;
  exportBook: string;
  youAreHere: string;
  noHighlights: string; noContents: string;
  mapPages: string; previousMapPage: string; nextMapPage: string;
  pageOf(page: number, pages: number): string;

  appearanceName: Readonly<Record<ThemeName, string>>;
  followSystem: string;
  font: string; fontName: Readonly<Record<Typography['font'], string>>;
  textSize: string; smallerText: string; largerText: string;
  back: string;
  /** The inner pages of the panel (bible §6.5). */
  appearancePage: Readonly<Record<AppearancePage, string>>;
  /** The − and + buttons of a setting, after its name and value. */
  less(setting: string): string; greater(setting: string): string;
  alignment: string; justified: string; raggedRight: string;
  lineSpacing(ratio: number): string;
  margins(pixels: number): string;
  /** Null while the book's own spacing is kept. */
  paragraphSpacing(ratio: number | null): string;
  pageExtras: string; showChapterTitle: string; showClock: string; showBattery: string;
  statusLine: string; statusTime: string; statusPages: string;
  tapZones: string; tapZone: Readonly<Record<TapPreset, string>>;
  resetAppearance: string;

  /** Said to screen readers only; a failed save is `positionNotSaved`. */
  saveIdle: string; saving: string; saved: string;
  positionNotSaved: string; retry: string;
  positionNotRestored: string;
  /** The book cannot open while a synchronization holds it. */
  bookSynchronizing: string;
  /** A link from a note names a highlight the book no longer has. */
  linkedHighlightMissing: string;
}

const englishPagesLeft = counter('en', 'page left', 'pages left');
const italianPagesLeft = counter('it', 'pagina', 'pagine');
const englishHighlights = counter('en', 'highlight', 'highlights');
const italianHighlights = counter('it', 'evidenziazione', 'evidenziazioni');
const englishRatio = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const italianRatio = new Intl.NumberFormat('it', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const READER_CATALOG: Record<UiLanguage, ReaderStrings> = {
  en: {
    reader: 'Reader',
    previousPage: 'Previous page', nextPage: 'Next page', readingControls: 'Reading controls',
    library: 'Library', close: 'Close', dismiss: 'Dismiss',
    contents: 'Contents', highlights: 'Highlights', appearance: 'Appearance', synchronization: 'Synchronization',

    chapterTimeUnknown: 'Chapter time unavailable', endOfChapter: 'End of chapter',
    timeLeftInChapter: (time) => `${time} left in chapter`, timeLeft: (time) => `${time} left`,
    lastPageOfChapter: 'Last page of chapter', lastPage: 'Last page',
    pagesLeftInChapter: (pages) => `${englishPagesLeft(pages)} in chapter`, pagesLeft: englishPagesLeft,
    showTimeLeft: 'Show time left', showPagesLeft: 'Show pages left',

    chapterOf: (chapter, chapters) => `Chapter ${chapter} of ${chapters}`,
    percentRead: (percent) => `${percent}% read`,
    highlightCount: (highlights) => highlights === 0 ? 'No highlights' : englishHighlights(highlights),
    mapFilter: { everything: 'Everything', chapters: 'Chapters', highlights: 'Highlights' },
    show: 'Show',
    exportBook: 'Export',
    youAreHere: 'You are here',
    noHighlights: 'No highlights yet.', noContents: 'No table of contents.',
    mapPages: 'Map pages', previousMapPage: 'Previous map page', nextMapPage: 'Next map page',
    pageOf: (page, pages) => `Page ${page} of ${pages}`,

    appearanceName: { paper: 'Paper', night: 'Night' },
    followSystem: 'Follow system',
    font: 'Font', fontName: { serif: 'Serif', sans: 'Sans', original: 'Original' },
    textSize: 'Text size', smallerText: 'Smaller text', largerText: 'Larger text',
    back: 'Back',
    appearancePage: { text: 'Text', spacing: 'Spacing', page: 'Page', turning: 'Page turning' },
    less: (setting) => `${setting}, decrease`, greater: (setting) => `${setting}, increase`,
    alignment: 'Alignment', justified: 'Justified', raggedRight: 'Ragged right',
    lineSpacing: (ratio) => `Line spacing (${englishRatio.format(ratio)})`,
    margins: (pixels) => `Margins (${pixels}px)`,
    paragraphSpacing: (ratio) => `Paragraph spacing (${ratio === null ? 'as in the book' : ratio === 0 ? 'none' : englishRatio.format(ratio)})`,
    pageExtras: 'Page extras', showChapterTitle: 'Show chapter title', showClock: 'Show clock', showBattery: 'Show battery',
    statusLine: 'Status line', statusTime: 'Time', statusPages: 'Pages',
    tapZones: 'Tap zones', tapZone: { edges: 'Edges', forward: 'Forward anywhere' },
    resetAppearance: 'Reset appearance',

    saveIdle: 'Not saved yet', saving: 'Saving…', saved: 'Saved',
    positionNotSaved: 'Reading position could not be saved.', retry: 'Retry',
    positionNotRestored: 'Your saved position could not be restored. The book opened at a nearby position.',
    bookSynchronizing: 'Book is being synchronized; please retry.',
    linkedHighlightMissing: 'This highlight is no longer in the book.',
  },
  it: {
    reader: 'Lettura',
    previousPage: 'Pagina precedente', nextPage: 'Pagina successiva', readingControls: 'Comandi di lettura',
    library: 'Libreria', close: 'Chiudi', dismiss: 'Ignora',
    contents: 'Indice', highlights: 'Evidenziazioni', appearance: 'Aspetto', synchronization: 'Sincronizzazione',

    chapterTimeUnknown: 'Tempo del capitolo non disponibile', endOfChapter: 'Fine del capitolo',
    timeLeftInChapter: (time) => `${time} alla fine del capitolo`, timeLeft: (time) => `${time} alla fine`,
    lastPageOfChapter: 'Ultima pagina del capitolo', lastPage: 'Ultima pagina',
    pagesLeftInChapter: (pages) => `${italianPagesLeft(pages)} alla fine del capitolo`,
    pagesLeft: (pages) => `${italianPagesLeft(pages)} alla fine`,
    showTimeLeft: 'Mostra il tempo rimasto', showPagesLeft: 'Mostra le pagine rimaste',

    chapterOf: (chapter, chapters) => `Capitolo ${chapter} di ${chapters}`,
    percentRead: (percent) => `Letto al ${percent}%`,
    highlightCount: (highlights) => highlights === 0 ? 'Nessuna evidenziazione' : italianHighlights(highlights),
    mapFilter: { everything: 'Tutto', chapters: 'Capitoli', highlights: 'Evidenziazioni' },
    show: 'Mostra',
    exportBook: 'Esporta',
    youAreHere: 'Sei qui',
    noHighlights: 'Nessuna evidenziazione per ora.', noContents: 'Questo libro non ha un indice.',
    mapPages: 'Pagine della mappa', previousMapPage: 'Pagina precedente della mappa', nextMapPage: 'Pagina successiva della mappa',
    pageOf: (page, pages) => `Pagina ${page} di ${pages}`,

    appearanceName: { paper: 'Carta', night: 'Notte' },
    followSystem: 'Segui il sistema',
    font: 'Carattere', fontName: { serif: 'Serif', sans: 'Sans', original: 'Originale' },
    textSize: 'Dimensione del testo', smallerText: 'Testo più piccolo', largerText: 'Testo più grande',
    back: 'Indietro',
    appearancePage: { text: 'Testo', spacing: 'Spazi', page: 'Pagina', turning: 'Cambio pagina' },
    less: (setting) => `${setting}, diminuisci`, greater: (setting) => `${setting}, aumenta`,
    alignment: 'Allineamento', justified: 'Giustificato', raggedRight: 'A sinistra',
    lineSpacing: (ratio) => `Interlinea (${italianRatio.format(ratio)})`,
    margins: (pixels) => `Margini (${pixels} px)`,
    paragraphSpacing: (ratio) => `Spazio tra i paragrafi (${ratio === null ? 'come nel libro' : ratio === 0 ? 'nessuno' : italianRatio.format(ratio)})`,
    pageExtras: 'Extra sulla pagina', showChapterTitle: 'Mostra il titolo del capitolo', showClock: 'Mostra l’ora', showBattery: 'Mostra la batteria',
    statusLine: 'Riga di stato', statusTime: 'Tempo', statusPages: 'Pagine',
    tapZones: 'Zone di tocco', tapZone: { edges: 'Bordi', forward: 'Avanti ovunque' },
    resetAppearance: 'Ripristina aspetto',

    saveIdle: 'Non ancora salvata', saving: 'Salvataggio in corso…', saved: 'Salvata',
    positionNotSaved: 'Impossibile salvare la posizione di lettura.', retry: 'Riprova',
    positionNotRestored: 'Impossibile ripristinare la posizione salvata. Il libro si è aperto in un punto vicino.',
    bookSynchronizing: 'Il libro è in fase di sincronizzazione. Riprova tra poco.',
    linkedHighlightMissing: 'Questa evidenziazione non è più nel libro.',
  },
};

export const readerStrings: ReaderStrings = READER_CATALOG[UI_LANGUAGE];
