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
  /** Lowercase fragments appended to a cover's accessible name. */
  stateNotOnDevice: string;
  /** `percent` is a whole number; null while the size of the file is unknown. */
  stateDownloading(percent: number | null): string;
  stateDownloadFailed: string;

  /** The percentage E-ink draws in place of the progress ring. */
  downloadPercent(percent: number): string;
  downloadCancelled: string; anotherDownloading: string; offlineNotOnDevice: string;
  cannotDownloadYet: string; cannotOpen: string; removedBook: string;
  /** A cover tap refused admission; the English is the existing contention sentence. */
  storageBusy: string;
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

    stateNotOnDevice: 'not on this device',
    stateDownloading: (percent) => percent === null ? 'downloading' : `downloading, ${percent}%`,
    stateDownloadFailed: 'download failed',
    downloadPercent: (percent) => `${percent}%`,
    downloadCancelled: 'Download cancelled',
    anotherDownloading: 'Another book is downloading. Try again when it finishes.',
    offlineNotOnDevice: 'This book isn’t on this device yet. Connect to download it.',
    cannotDownloadYet: 'This book can’t be downloaded yet. Synchronize on a device that has it.',
    cannotOpen: 'This book can’t be opened. It’s protected or damaged.',
    removedBook: 'You removed this book, so it’s no longer shown.',
    storageBusy: 'Storage is busy. Start a fresh action.',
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

    stateNotOnDevice: 'non su questo dispositivo',
    stateDownloading: (percent) => percent === null ? 'download in corso' : `download in corso, ${percent}%`,
    stateDownloadFailed: 'download non riuscito',
    downloadPercent: (percent) => `${percent}%`,
    downloadCancelled: 'Download annullato',
    anotherDownloading: 'È in corso il download di un altro libro. Riprova quando è finito.',
    offlineNotOnDevice: 'Questo libro non è ancora su questo dispositivo. Connettiti per scaricarlo.',
    cannotDownloadYet: 'Questo libro non si può ancora scaricare. Sincronizza da un dispositivo che ce l’ha.',
    cannotOpen: 'Questo libro non si può aprire. È protetto o danneggiato.',
    removedBook: 'Hai rimosso questo libro, quindi non viene più mostrato.',
    storageBusy: 'L’archivio è occupato. Ripeti l’azione.',
  },
};

/** Fixed to English whatever the device language is; choosing a language is a later increment. */
export const UI_LANGUAGE: UiLanguage = 'en';

export const strings: LibraryStrings = CATALOG[UI_LANGUAGE];

/** The sync provider kinds the Settings page names. */
export type SettingsProvider = 'dropbox' | 'webdav';

/** Strings of the Settings page and its Synchronization sub-page (spec FR-04 to FR-36). */
export interface SettingsStrings {
  /** Accessible name of the gear that opens Settings. */
  settings: string;
  pageTitle: string;
  deviceLocal: string;
  syncSection: string;
  syncTitle: string;
  providerName(provider: SettingsProvider): string;
  notConnected: string;
  connectedDropbox: string;
  /** Names the Dropbox destination: the account root of an app-folder app has no name the API exposes. */
  dropboxFolder: string;
  connectedWebdav(destination: string): string;
  /** Row detail when a provider is configured but consent must be given again. */
  inactiveDetail(provider: string): string;
  /** None of the state texts below may say "Connected": only a verified connection does (OQ-03). */
  stateUnverified: string;
  stateFailed: string;
  stateNeedsAuthorization: string;
  stateNeedsApproval: string;
  stateSecureStorageUnavailable: string;
  lastSynchronizedTitle: string;
  /** Value of the last-synchronized row, e.g. `Today at 14:12`; the row title carries the meaning. */
  syncedToday(time: string): string;
  /** The same, inside a sentence after a comma, so lower case. */
  syncedTodayInline(time: string): string;
  syncedOn(dateTime: string): string;
  notYetSynchronized: string;
  /** The "not on this device" clause is left out when it is 0. */
  shelfCounts(books: number, notOnDevice: number): string;
  disconnect: string;
  disconnectTitle(provider: string): string;
  disconnectBody: string;
  cancel: string;
  unreadable: string;
  previewUnavailable: string;
  disconnectFailed: string;
}

export const SETTINGS_CATALOG: Record<UiLanguage, SettingsStrings> = {
  en: {
    settings: 'Settings',
    pageTitle: 'Settings',
    deviceLocal: 'These settings stay on this device.',
    syncSection: 'Synchronization',
    syncTitle: 'Synchronization',
    providerName: (provider) => (provider === 'dropbox' ? 'Dropbox' : 'WebDAV'),
    notConnected: 'Not connected',
    connectedDropbox: 'Connected · its own folder in Dropbox (Apps)',
    dropboxFolder: 'its own folder in Dropbox (Apps)',
    connectedWebdav: (destination) => `Connected · ${destination}`,
    inactiveDetail: (provider) => `${provider} · connect again to synchronize`,
    stateUnverified: 'Not verified yet. Synchronize to check the connection.',
    stateFailed: 'The last synchronization didn’t work.',
    stateNeedsAuthorization: 'Authorization is needed. Connect again to continue.',
    stateNeedsApproval: 'Your approval is needed before minima can synchronize.',
    stateSecureStorageUnavailable: 'Secure storage isn’t available on this device.',
    lastSynchronizedTitle: 'Last synchronized',
    syncedToday: (time) => `Today at ${time}`,
    syncedTodayInline: (time) => `today at ${time}`,
    syncedOn: (dateTime) => dateTime,
    notYetSynchronized: 'Not yet synchronized',
    shelfCounts: (books, notOnDevice) =>
      notOnDevice === 0 ? englishBooks(books) : `${englishBooks(books)}, ${notOnDevice} not on this device`,
    disconnect: 'Disconnect',
    disconnectTitle: (provider) => `Disconnect ${provider}?`,
    disconnectBody:
      'Your books, highlights and notes stay on this device. Nothing is deleted from the sync folder.',
    cancel: 'Cancel',
    unreadable: 'Can’t be read',
    previewUnavailable: 'Synchronization is available in the minima app, not in this preview.',
    disconnectFailed: 'Couldn’t disconnect. Nothing was changed.',
  },
  it: {
    settings: 'Impostazioni',
    pageTitle: 'Impostazioni',
    deviceLocal: 'Queste impostazioni restano su questo dispositivo.',
    syncSection: 'Sincronizzazione',
    syncTitle: 'Sincronizzazione',
    providerName: (provider) => (provider === 'dropbox' ? 'Dropbox' : 'WebDAV'),
    notConnected: 'Non connesso',
    connectedDropbox: 'Connesso · una cartella dedicata in Dropbox (Apps)',
    dropboxFolder: 'una cartella dedicata in Dropbox (Apps)',
    connectedWebdav: (destination) => `Connesso · ${destination}`,
    inactiveDetail: (provider) => `${provider} · connettiti di nuovo per sincronizzare`,
    stateUnverified: 'Non ancora verificato. Sincronizza per controllare la connessione.',
    stateFailed: 'L’ultima sincronizzazione non è riuscita.',
    stateNeedsAuthorization: 'Serve un’autorizzazione. Connettiti di nuovo per continuare.',
    stateNeedsApproval: 'Serve la tua approvazione prima che minima possa sincronizzare.',
    stateSecureStorageUnavailable: 'L’archivio sicuro non è disponibile su questo dispositivo.',
    lastSynchronizedTitle: 'Ultima sincronizzazione',
    syncedToday: (time) => `Oggi alle ${time}`,
    syncedTodayInline: (time) => `oggi alle ${time}`,
    syncedOn: (dateTime) => dateTime,
    notYetSynchronized: 'Non ancora sincronizzato',
    shelfCounts: (books, notOnDevice) =>
      notOnDevice === 0 ? italianBooks(books) : `${italianBooks(books)}, ${notOnDevice} non su questo dispositivo`,
    disconnect: 'Disconnetti',
    disconnectTitle: (provider) => `Disconnettere ${provider}?`,
    disconnectBody:
      'Libri, evidenziazioni e note restano su questo dispositivo. Dalla cartella di sincronizzazione non viene eliminato nulla.',
    cancel: 'Annulla',
    unreadable: 'Non leggibile',
    previewUnavailable: 'La sincronizzazione è disponibile nell’app minima, non in questa anteprima.',
    disconnectFailed: 'Impossibile disconnettere. Non è stato modificato nulla.',
  },
};

export const settingsStrings: SettingsStrings = SETTINGS_CATALOG[UI_LANGUAGE];
