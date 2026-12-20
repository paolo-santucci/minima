/* SPDX-License-Identifier: MPL-2.0 */

/**
 * English and Italian entries for the strings the library UI adds. Wording follows the UI design
 * bible §10 and, where it has none, the library grouping spec. Older app strings are not held here.
 */
export type UiLanguage = 'en' | 'it';

export interface LibraryStrings {
  view: string; close: string; back: string; order: string;
  groupBy: string; sortBy: string;
  author: string; publicationYear: string; title: string; publicationDate: string;
  ascending: string; descending: string;
  unknownAuthor: string; unknownYear: string;
  libraryHeading(count: number): string;
  books(count: number): string;
  booksInLibrary(count: number): string;
  /** A series position, which may be fractional, with the language's decimal separator. */
  bookNumber(position: number): string;
  /** Accessible name of a progress bar; the percentage is never drawn. */
  markRead(percent: number): string;
  markFinished: string;
  bookMenuFinish: string; bookMenuUnfinish: string; bookMenuClear: string;
  /** Title of the confirmation; the notes part is left out when there are none. */
  clearTitle(highlights: number, notes: number): string;
  /** Body for a clear that reaches every device. */
  clearBody(title: string, highlights: number): string;
  /** Body for a clear without sync, as in the browser preview. */
  clearBodyLocal(title: string, highlights: number): string;
  clearConfirm: string;
  actionBusy(title: string): string;
  actionChanged(title: string): string;
  actionFailed: string;
  /** Found files whose title is not read yet; the line is not drawn when the count is zero. */
  stillToCatalogue(count: number): string;
  /** Visible label on a cover that cannot be opened. */
  unsupportedLabel: string;
  /** Lowercase fragments appended to a cover's accessible name. */
  stateNotOnDevice: string;
  /** `percent` is a whole number; null while the size of the file is unknown. */
  stateDownloading(percent: number | null): string;
  stateDownloadFailed: string; stateUnsupported: string;
  /** The percentage E-ink draws in place of the progress ring. */
  downloadPercent(percent: number): string;
  downloadCancelled: string; anotherDownloading: string; offlineNotOnDevice: string;
  cannotDownloadYet: string; cannotOpen: string; removedBook: string;
  /** A cover tap refused admission; the English is the existing contention sentence. */
  storageBusy: string;
  /** Sync disclosure: when a source file in the folder disappears. */
  disclosureReupload: string;
  /** Sync panel: the folder listing row. */
  listingLabel: string; listingListed: string; listingFailed: string; listingOffline: string;
  listingIncomplete: string; listingTooLarge: string;
  /** Sync panel: the row for the reading phase. */
  readingLabel: string;
  readingProgress(recorded: number, total: number): string;
}

/** Counted nouns. Only the `one` and `other` plural categories are reachable for library sizes. */
function counter(language: UiLanguage, one: string, other: string): (count: number) => string {
  const rules = new Intl.PluralRules(language);
  return (count) => `${count} ${rules.select(count) === 'one' ? one : other}`;
}

const englishBooks = counter('en', 'book', 'books');
const italianBooks = counter('it', 'libro', 'libri');
const englishHighlights = counter('en', 'highlight', 'highlights');
const italianHighlights = counter('it', 'evidenziazione', 'evidenziazioni');
const englishNotes = counter('en', 'note', 'notes');
const italianNotes = counter('it', 'nota', 'note');
const englishRules = new Intl.PluralRules('en');
const italianRules = new Intl.PluralRules('it');
const englishPending = counter('en', 'book still to catalogue', 'books still to catalogue');
const italianPending = counter('it', 'libro ancora da catalogare', 'libri ancora da catalogare');
const englishPosition = new Intl.NumberFormat('en');
const italianPosition = new Intl.NumberFormat('it');

export const CATALOG: Record<UiLanguage, LibraryStrings> = {
  en: {
    view: 'View', close: 'Close', back: 'Back', order: 'Order',
    groupBy: 'Group by', sortBy: 'Sort by',
    author: 'Author', publicationYear: 'Publication year', title: 'Title', publicationDate: 'Publication date',
    ascending: 'Ascending', descending: 'Descending',
    unknownAuthor: 'Unknown author', unknownYear: 'Unknown year',
    libraryHeading: (count) => `Library · ${englishBooks(count)}`,
    books: englishBooks,
    booksInLibrary: (count) => `${englishBooks(count)} in your library`,
    bookNumber: (position) => `Book ${englishPosition.format(position)}`,
    markRead: (percent) => `${percent}% read`,
    markFinished: 'finished',
    bookMenuFinish: 'Mark as finished', bookMenuUnfinish: 'Mark as unfinished',
    bookMenuClear: 'Clear highlights and notes',
    clearTitle: (highlights, notes) =>
      `Clear ${englishHighlights(highlights)}${notes === 0 ? '' : ` and ${englishNotes(notes)}`}?`,
    clearBody: (title, highlights) =>
      `${englishRules.select(highlights) === 'one' ? 'It is' : 'They are'} removed from “${title}” on all your devices. This can’t be undone. Your reading position stays.`,
    clearBodyLocal: (title, highlights) =>
      `${englishRules.select(highlights) === 'one' ? 'It is' : 'They are'} removed from “${title}”. This can’t be undone. Your reading position stays.`,
    clearConfirm: 'Clear',
    actionBusy: (title) => `“${title}” is in use. Try again in a moment.`,
    actionChanged: (title) => `“${title}” changed. Nothing was changed. Try again.`,
    actionFailed: 'That didn’t work. Nothing was changed.',
    stillToCatalogue: englishPending,
    unsupportedLabel: 'Unsupported', stateNotOnDevice: 'not on this device',
    stateDownloading: (percent) => percent === null ? 'downloading' : `downloading, ${percent}%`,
    stateDownloadFailed: 'download failed', stateUnsupported: 'unsupported',
    downloadPercent: (percent) => `${percent}%`,
    downloadCancelled: 'Download cancelled',
    anotherDownloading: 'Another book is downloading. Try again when it finishes.',
    offlineNotOnDevice: 'This book isn’t on this device yet. Connect to download it.',
    cannotDownloadYet: 'This book can’t be downloaded yet. Synchronize on a device that has it.',
    cannotOpen: 'This book can’t be opened. It’s protected or damaged.',
    removedBook: 'You removed this book, so it’s no longer shown.',
    storageBusy: 'Storage is busy. Start a fresh action.',
    disclosureReupload: 'If a book file you put in the folder disappears, a device that has the book uploads its own copy.',
    listingLabel: 'Sync folder', listingListed: 'Checked',
    listingFailed: 'The folder couldn’t be listed. Synchronize again.',
    listingOffline: 'The folder couldn’t be listed while offline. Check the connection and synchronize again.',
    listingIncomplete: 'Only part of the folder was listed. Synchronize again.',
    listingTooLarge: 'The sync folder holds more books than minima lists; some were left out.',
    readingLabel: 'Titles and covers',
    readingProgress: (recorded, total) => `Reading titles and covers: ${recorded} of ${total}`,
  },
  it: {
    view: 'Vista', close: 'Chiudi', back: 'Indietro', order: 'Ordine',
    groupBy: 'Raggruppa per', sortBy: 'Ordina per',
    author: 'Autore', publicationYear: 'Anno di pubblicazione', title: 'Titolo', publicationDate: 'Data di pubblicazione',
    ascending: 'Crescente', descending: 'Decrescente',
    unknownAuthor: 'Autore sconosciuto', unknownYear: 'Anno sconosciuto',
    libraryHeading: (count) => `Libreria · ${italianBooks(count)}`,
    books: italianBooks,
    booksInLibrary: (count) => `${italianBooks(count)} nella tua libreria`,
    bookNumber: (position) => `Libro ${italianPosition.format(position)}`,
    markRead: (percent) => `Letto al ${percent}%`,
    markFinished: 'letto',
    bookMenuFinish: 'Segna come letto', bookMenuUnfinish: 'Segna come da leggere',
    bookMenuClear: 'Cancella evidenziazioni e note',
    clearTitle: (highlights, notes) =>
      `Cancellare ${italianHighlights(highlights)}${notes === 0 ? '' : ` e ${italianNotes(notes)}`}?`,
    clearBody: (title, highlights) =>
      `${italianRules.select(highlights) === 'one' ? 'Viene rimossa' : 'Vengono rimosse'} da “${title}” su tutti i tuoi dispositivi. Non si può annullare. La posizione di lettura resta.`,
    clearBodyLocal: (title, highlights) =>
      `${italianRules.select(highlights) === 'one' ? 'Viene rimossa' : 'Vengono rimosse'} da “${title}”. Non si può annullare. La posizione di lettura resta.`,
    clearConfirm: 'Cancella',
    actionBusy: (title) => `“${title}” è in uso. Riprova tra poco.`,
    actionChanged: (title) => `“${title}” è cambiato. Non è stato modificato nulla. Riprova.`,
    actionFailed: 'Non è riuscito. Non è stato modificato nulla.',
    stillToCatalogue: italianPending,
    unsupportedLabel: 'Non supportato', stateNotOnDevice: 'non su questo dispositivo',
    stateDownloading: (percent) => percent === null ? 'download in corso' : `download in corso, ${percent}%`,
    stateDownloadFailed: 'download non riuscito', stateUnsupported: 'non supportato',
    downloadPercent: (percent) => `${percent}%`,
    downloadCancelled: 'Download annullato',
    anotherDownloading: 'È in corso il download di un altro libro. Riprova quando è finito.',
    offlineNotOnDevice: 'Questo libro non è ancora su questo dispositivo. Connettiti per scaricarlo.',
    cannotDownloadYet: 'Questo libro non si può ancora scaricare. Sincronizza da un dispositivo che ce l’ha.',
    cannotOpen: 'Questo libro non si può aprire. È protetto o danneggiato.',
    removedBook: 'Hai rimosso questo libro, quindi non viene più mostrato.',
    storageBusy: 'L’archivio è occupato. Ripeti l’azione.',
    disclosureReupload: 'Se il file di un libro che hai messo nella cartella scompare, un dispositivo che ha il libro carica la propria copia.',
    listingLabel: 'Cartella di sincronizzazione', listingListed: 'Controllata',
    listingFailed: 'Non è stato possibile elencare la cartella. Sincronizza di nuovo.',
    listingOffline: 'Non è stato possibile elencare la cartella senza connessione. Controlla la connessione e sincronizza di nuovo.',
    listingIncomplete: 'È stata elencata solo una parte della cartella. Sincronizza di nuovo.',
    listingTooLarge: 'La cartella di sincronizzazione contiene più libri di quanti minima ne elenchi; alcuni sono stati esclusi.',
    readingLabel: 'Titoli e copertine',
    readingProgress: (recorded, total) => `Lettura di titoli e copertine: ${recorded} di ${total}`,
  },
};

/** Fixed to English whatever the device language is; choosing a language is a later increment. */
export const UI_LANGUAGE: UiLanguage = 'en';

export const strings: LibraryStrings = CATALOG[UI_LANGUAGE];
