/* SPDX-License-Identifier: MPL-2.0 */

/**
 * English and Italian entries for the library, Settings and the annotation tools. Wording follows the
 * UI design bible §10. The reading view, synchronization and export have catalogs of their own
 * (`reader-strings.ts`, `sync/sync-strings.ts`, `export-strings.ts`).
 */
import type { MetadataField, MetadataProblem } from './metadata-edit';
import type { ImportRefusal } from './publication-import';
import { counter, UI_LANGUAGE, type UiLanguage } from './ui-language';

export { UI_LANGUAGE, type UiLanguage };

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
  bookMenuExport: string;
  /** Opens the form that edits the metadata (LIB-021). */
  bookMenuEdit: string;
  editHeading: string;
  editFields: Readonly<Record<MetadataField, string>>;
  /** Under the authors: how several names are written. */
  editAuthorsHint: string;
  editNumberHint: string;
  /** Under the disabled number of a book without a series. */
  editNumberNeedsSeries: string;
  editProblems: Readonly<Record<MetadataProblem, string>>;
  editSave: string;
  /** How a fractional series number is shown in its field. */
  decimalSeparator: string;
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
  /** A link from a note names a book that is not here. */
  linkedBookMissing: string;
  /** A cover tap refused admission; the English is the existing contention sentence. */
  storageBusy: string;

  /** Book-actions sheet heading, also the accessible name of its focus-only trigger. */
  bookActions: string;
  bookMenuEvict: string; bookMenuRemove: string;
  /** Folds the other copies of the book, `count` of them, into this one. */
  bookMenuMerge(count: number): string;
  /** Line under `bookMenuMerge`: which copy is kept. */
  bookMenuMergeHint: string;
  mergeTitle(title: string): string;
  mergeBody(count: number): string;
  mergeConfirm: string;
  merged(title: string): string;
  /** Every refusal says that nothing was changed. */
  mergeUnplaced(count: number): string;
  mergeConflict: string;
  /** The highlights were moved and a copy could not be removed. */
  mergeNotRemoved: string;
  /** Line under `bookMenuEvict`: what the eviction keeps. */
  bookMenuEvictHint: string;
  /** Sheet header, after the copy's state; the notes part is left out when there are none. */
  annotationCount(highlights: number, notes: number): string;
  /** Sheet header state decided by the shelf entry's origin. */
  bookStateOnDevice: string; bookStateNotOnDevice: string;
  /** Named removal confirmation; only the supplied title is interpolated. */
  removeTitle(title: string): string;
  removeBody: string;
  /** Plain confirming verb for removal, drawn in the danger tone. */
  removeConfirm: string;
  /** Removal success; says the book can be restored in Settings, never that deletion is final. */
  removedSuccess: string;
  /** Title fallback for a removed book with neither metadata title nor filename. */
  removedLabel: string;
  /** Plain status label for a review that has been resolved. */
  resolved: string;

  /** Lifecycle copy moved out of `content-lifecycle.ts` (spec §5.1.5). */
  lifecycleDownloadTitle: string; lifecycleDownloadBody: string; lifecycleDownloadConfirm: string;
  lifecycleRedownloadTitle: string; lifecycleRedownloadBody: string; lifecycleRedownloadConfirm: string;
  lifecycleEvictTitle: string; lifecycleEvictBody: string; lifecycleEvictConfirm: string;
  lifecycleVerifyTitle: string; lifecycleVerifyBody: string; lifecycleVerifyConfirm: string;

  /** Review dialog headings, choices and in-dialog status/error sentences. */
  resumeHeading: string; resolveHighlightHeading: string; chooseVersionHeading: string;
  useThisPosition: string; keepThisDevicePosition: string; startFromBeginning: string;
  useThisVersion: string; cancel: string;
  positionSaved: string;
  /** Progress through the book, e.g. `42% through the book`; the caller owns rounding. */
  positionThroughBook(percent: number): string;
  reviewLoading: string; reviewFailed: string;
  resumeChoosePrompt: string; resumeChecking: string; resumeAdoptFailed: string;
  annotationChoosePrompt: string; annotationResolving: string;
  annotationDelete: string; annotationDeletionNote: string;
  annotationKeepVersion(version: number): string;
  thisDevice: string; anotherDevice: string;
  /** Device labels number remote devices only when several exist. */
  deviceNumbered(device: number): string;
  readAt(time: string): string;

  /** Fixed removed reason; points to restoring in Settings. */
  reasonRemoved: string;

  /** The library frame: its header, the empty shelf and the Continue reading card. */
  importEpub: string; emptyLibrary: string; continueReading: string;
  /** Accessible name of the shelf. */
  library: string;
  openingBook: string; dismiss: string;
  /** The file being imported, by its position in the selection. */
  importing(position: number, total: number): string;
  booksAdded(count: number): string;
  booksAlreadyHeld(count: number): string;
  /** Introduces the list of the files that were not imported. */
  filesNotImported(count: number): string;
  /** Why a file was not imported. */
  importRefused: Readonly<Record<ImportRefusal, string>>;
  importUnavailable: string;
  /** Follows the reason when the only file chosen was not imported. */
  nothingAdded: string;
  /** The catalog metadata could not be filled in at start. */
  detailsNotRead: string;
}

const englishBooks = counter('en', 'book', 'books');
const italianBooks = counter('it', 'libro', 'libri');
const englishHighlights = counter('en', 'highlight', 'highlights');
const italianHighlights = counter('it', 'evidenziazione', 'evidenziazioni');
const englishNotes = counter('en', 'note', 'notes');
const italianNotes = counter('it', 'nota', 'note');
const englishFiles = counter('en', 'file was', 'files were');
const italianFiles = counter('it', 'file non è stato', 'file non sono stati');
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
    bookMenuExport: 'Export…',
    bookMenuEdit: 'Edit details…', editHeading: 'Edit details',
    editFields: { title: 'Title', authors: 'Authors', year: 'Year', series: 'Series', number: 'Number' },
    editAuthorsHint: 'Separate the names with &. Write && for an ampersand inside a name.',
    editNumberHint: 'The book’s place in the series.', editNumberNeedsSeries: 'Write a series first.',
    editProblems: {
      'title-missing': 'Write a title.', 'too-long': 'This is too long.',
      'not-a-year': 'Write the year with four digits, for example 1984.',
      'not-a-number': 'Write a number, for example 3 or 1.5.',
    },
    editSave: 'Save', decimalSeparator: '.',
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
    linkedBookMissing: 'The book of this link isn’t on this device.',
    storageBusy: 'Storage is busy. Start a fresh action.',

    bookActions: 'Book actions',
    bookMenuEvict: 'Remove downloaded copy',
    bookMenuEvictHint: 'Highlights and notes stay. It downloads again when opened.',
    annotationCount: (highlights, notes) => englishHighlights(highlights) + (notes === 0 ? '' : `, ${englishNotes(notes)}`),
    bookMenuRemove: 'Remove from library',
    bookMenuMerge: (count) => count === 1 ? 'Merge with the other copy' : `Merge with the other ${count} copies`,
    bookMenuMergeHint: 'Highlights and notes come together in this one.',
    mergeTitle: (title) => `Merge the copies of “${title}”?`,
    mergeBody: (count) =>
      `Highlights and notes move to this copy. ${count === 1 ? 'The other copy is' : `The other ${count} copies are`} removed on all devices; you can restore ${count === 1 ? 'it' : 'them'} in Settings → Synchronization. If another device has newer highlights, synchronize it first.`,
    mergeConfirm: 'Merge',
    merged: (title) => `The copies of “${title}” are now one book.`,
    mergeUnplaced: (count) =>
      `${count === 1 ? '1 highlight has' : `${count} highlights have`} no matching passage in this copy. Nothing was changed. It may be a different edition.`,
    mergeConflict: 'A highlight in the other copy has two versions. Choose one in the sync details, then merge again. Nothing was changed.',
    mergeNotRemoved: 'The highlights are in this copy, but another copy is still in the library. Try again.',
    bookStateOnDevice: 'On this device',
    bookStateNotOnDevice: 'Not on this device',
    removeTitle: (title) => `Remove “${title}” from the library on all devices?`,
    removeBody:
      'Your highlights and notes stay. You can restore it in Settings → Synchronization.',
    removeConfirm: 'Remove',
    removedSuccess:
      'Book removed. You can restore it in Settings → Synchronization.',
    removedLabel: 'Removed',
    resolved: 'Resolved',

    lifecycleDownloadTitle: 'Download this book?',
    lifecycleDownloadBody: 'Download this book to this device? You can then read it offline.',
    lifecycleDownloadConfirm: 'Confirm download',
    lifecycleRedownloadTitle: 'Download the book again?',
    lifecycleRedownloadBody:
      'Download the book file again? Your highlights, notes and reading history stay on this device.',
    lifecycleRedownloadConfirm: 'Confirm redownload',
    lifecycleEvictTitle: 'Remove the downloaded copy?',
    lifecycleEvictBody:
      'Remove the book file from this device? Your highlights, notes and reading position stay, and minima’s copy in the sync folder is not deleted.',
    lifecycleEvictConfirm: 'Remove downloaded copy',
    lifecycleVerifyTitle: 'Verify the remote copy?',
    lifecycleVerifyBody:
      'Check that minima’s copy in the sync folder is intact? Nothing is downloaded or deleted, and your library is not synchronized.',
    lifecycleVerifyConfirm: 'Confirm verification',

    resumeHeading: 'Resume reading',
    resolveHighlightHeading: 'Resolve this highlight',
    chooseVersionHeading: 'Choose a version',
    useThisPosition: 'Use this position',
    keepThisDevicePosition: 'Keep this device’s position',
    startFromBeginning: 'Start from the beginning',
    useThisVersion: 'Use this version',
    cancel: 'Cancel',
    positionSaved: 'Position saved',
    positionThroughBook: (percent) => `${percent}% through the book`,
    reviewLoading: 'Loading review…',
    reviewFailed: 'The review could not be completed. Start a fresh review.',
    resumeChoosePrompt: 'Choose where to continue. No position is preselected.',
    resumeChecking: 'Checking the selected position…',
    resumeAdoptFailed: 'The position could not be adopted. Start a fresh review.',
    annotationChoosePrompt: 'Choose one alternative. Nothing changes until you confirm.',
    annotationResolving: 'Resolving…',
    annotationDelete: 'Delete the highlight',
    annotationDeletionNote: 'This alternative deletes the highlight.',
    annotationKeepVersion: (version) => `Keep version ${version}`,
    thisDevice: 'This device',
    anotherDevice: 'Another device',
    deviceNumbered: (device) => `Device ${device}`,
    readAt: (time) => `Read ${time}`,

    reasonRemoved: 'This book was removed from the library. Restore it in Settings.',

    importEpub: 'Import EPUB', emptyLibrary: 'Nothing but the book. Import an EPUB to begin.',
    continueReading: 'Continue reading', library: 'Library',
    openingBook: 'Opening book…', dismiss: 'Dismiss',
    importing: (position, total) => total === 1 ? 'Importing book…'
      : `Importing book ${englishPosition.format(position)} of ${englishPosition.format(total)}…`,
    booksAdded: (count) => `${englishBooks(count)} added to the library.`,
    booksAlreadyHeld: (count) => `${englishBooks(count)} ${count === 1 ? 'was' : 'were'} already in the library.`,
    filesNotImported: (count) => `${englishFiles(count)} not imported:`,
    importRefused: {
      'too-large': 'This EPUB is too large to import.',
      protected: 'This EPUB is protected and cannot be imported.',
      'unsafe-path': 'This EPUB contains unsafe file paths.',
      removed: 'This book was removed from the synchronized library.',
      'invalid-encoding': 'This file is not a readable EPUB.',
      'invalid-metadata': 'This EPUB has invalid metadata.',
      'identity-mismatch': 'This EPUB could not be verified.',
      malformed: 'This EPUB is damaged or malformed.',
      limits: 'This EPUB exceeds the supported limits.',
      'not-epub': 'This file is not an EPUB.',
      'unreadable-epub': 'This file could not be opened as an EPUB.',
    },
    importUnavailable: 'The selected file could not be read.',
    nothingAdded: 'Nothing was added to the library.',
    detailsNotRead: 'Book details could not be read; the library still works.',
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
    bookMenuExport: 'Esporta…',
    bookMenuEdit: 'Modifica dettagli…', editHeading: 'Modifica dettagli',
    editFields: { title: 'Titolo', authors: 'Autori', year: 'Anno', series: 'Serie', number: 'Numero' },
    editAuthorsHint: 'Separa i nomi con &. Scrivi && per una e commerciale dentro un nome.',
    editNumberHint: 'La posizione del libro nella serie.', editNumberNeedsSeries: 'Scrivi prima una serie.',
    editProblems: {
      'title-missing': 'Scrivi un titolo.', 'too-long': 'Il testo è troppo lungo.',
      'not-a-year': 'Scrivi l’anno con quattro cifre, per esempio 1984.',
      'not-a-number': 'Scrivi un numero, per esempio 3 o 1,5.',
    },
    editSave: 'Salva', decimalSeparator: ',',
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
    linkedBookMissing: 'Il libro di questo link non è su questo dispositivo.',
    storageBusy: 'L’archivio è occupato. Ripeti l’azione.',

    bookActions: 'Azioni libro',
    bookMenuEvict: 'Rimuovi la copia scaricata',
    bookMenuEvictHint: 'Evidenziazioni e note restano. Si scarica di nuovo quando lo apri.',
    annotationCount: (highlights, notes) => italianHighlights(highlights) + (notes === 0 ? '' : `, ${italianNotes(notes)}`),
    bookMenuRemove: 'Rimuovi dalla libreria',
    bookMenuMerge: (count) => count === 1 ? 'Unisci con l’altra copia' : `Unisci con le altre ${count} copie`,
    bookMenuMergeHint: 'Evidenziazioni e note si riuniscono in questa.',
    mergeTitle: (title) => `Unire le copie di “${title}”?`,
    mergeBody: (count) =>
      `Evidenziazioni e note passano a questa copia. ${count === 1 ? 'L’altra copia viene rimossa' : `Le altre ${count} copie vengono rimosse`} da tutti i dispositivi; puoi ${count === 1 ? 'ripristinarla' : 'ripristinarle'} in Impostazioni → Sincronizzazione. Se un altro dispositivo ha evidenziazioni più recenti, sincronizzalo prima.`,
    mergeConfirm: 'Unisci',
    merged: (title) => `Le copie di “${title}” ora sono un solo libro.`,
    mergeUnplaced: (count) =>
      `${count === 1 ? '1 evidenziazione non trova' : `${count} evidenziazioni non trovano`} il passaggio in questa copia. Non è stato modificato nulla. Potrebbe essere un’altra edizione.`,
    mergeConflict: 'Un’evidenziazione dell’altra copia ha due versioni. Scegline una nei dettagli della sincronizzazione, poi unisci di nuovo. Non è stato modificato nulla.',
    mergeNotRemoved: 'Le evidenziazioni sono in questa copia, ma un’altra copia è ancora nella libreria. Riprova.',
    bookStateOnDevice: 'Su questo dispositivo',
    bookStateNotOnDevice: 'Non su questo dispositivo',
    removeTitle: (title) => `Rimuovere “${title}” dalla libreria su tutti i dispositivi?`,
    removeBody:
      'Evidenziazioni e note restano. Puoi ripristinarlo in Impostazioni → Sincronizzazione.',
    removeConfirm: 'Rimuovi',
    removedSuccess:
      'Libro rimosso. Puoi ripristinarlo in Impostazioni → Sincronizzazione.',
    removedLabel: 'Rimosso',
    resolved: 'Risolto',

    lifecycleDownloadTitle: 'Scaricare questo libro?',
    lifecycleDownloadBody:
      'Scaricare questo libro su questo dispositivo? Potrai poi leggerlo offline.',
    lifecycleDownloadConfirm: 'Conferma download',
    lifecycleRedownloadTitle: 'Scaricare di nuovo il libro?',
    lifecycleRedownloadBody:
      'Scaricare di nuovo il file del libro? Evidenziazioni, note e cronologia di lettura restano su questo dispositivo.',
    lifecycleRedownloadConfirm: 'Conferma nuovo download',
    lifecycleEvictTitle: 'Rimuovere la copia scaricata?',
    lifecycleEvictBody:
      'Rimuovere il file del libro da questo dispositivo? Evidenziazioni, note e posizione di lettura restano, e la copia di minima nella cartella di sincronizzazione non viene eliminata.',
    lifecycleEvictConfirm: 'Rimuovi la copia scaricata',
    lifecycleVerifyTitle: 'Verificare la copia remota?',
    lifecycleVerifyBody:
      'Controllare che la copia di minima nella cartella di sincronizzazione sia intatta? Nulla viene scaricato o eliminato e la tua libreria non viene sincronizzata.',
    lifecycleVerifyConfirm: 'Conferma verifica',

    resumeHeading: 'Riprendi la lettura',
    resolveHighlightHeading: 'Risolvi questa evidenziazione',
    chooseVersionHeading: 'Scegli una versione',
    useThisPosition: 'Usa questa posizione',
    keepThisDevicePosition: 'Mantieni la posizione di questo dispositivo',
    startFromBeginning: 'Inizia dall’inizio',
    useThisVersion: 'Usa questa versione',
    cancel: 'Annulla',
    positionSaved: 'Posizione salvata',
    positionThroughBook: (percent) => `${percent}% del libro`,
    reviewLoading: 'Caricamento revisione…',
    reviewFailed:
      'Non è stato possibile completare la revisione. Inizia una nuova revisione.',
    resumeChoosePrompt: 'Scegli da dove continuare. Nessuna posizione è preselezionata.',
    resumeChecking: 'Controllo della posizione selezionata…',
    resumeAdoptFailed:
      'Non è stato possibile adottare la posizione. Inizia una nuova revisione.',
    annotationChoosePrompt: 'Scegli un’alternativa. Nulla cambia finché non confermi.',
    annotationResolving: 'Risoluzione…',
    annotationDelete: 'Elimina l’evidenziazione',
    annotationDeletionNote: 'Questa alternativa elimina l’evidenziazione.',
    annotationKeepVersion: (version) => `Mantieni la versione ${version}`,
    thisDevice: 'Questo dispositivo',
    anotherDevice: 'Un altro dispositivo',
    deviceNumbered: (device) => `Dispositivo ${device}`,
    readAt: (time) => `Letto ${time}`,

    reasonRemoved: 'Questo libro è stato rimosso dalla libreria. Ripristinalo in Impostazioni.',

    importEpub: 'Importa EPUB', emptyLibrary: 'Nient’altro che il libro. Importa un EPUB per iniziare.',
    continueReading: 'Continua a leggere', library: 'Libreria',
    openingBook: 'Apertura del libro…', dismiss: 'Ignora',
    importing: (position, total) => total === 1 ? 'Importazione del libro…'
      : `Importazione del libro ${italianPosition.format(position)} di ${italianPosition.format(total)}…`,
    booksAdded: (count) => `${italianBooks(count)} ${count === 1 ? 'aggiunto' : 'aggiunti'} alla libreria.`,
    booksAlreadyHeld: (count) => `${italianBooks(count)} ${count === 1 ? 'era' : 'erano'} già nella libreria.`,
    filesNotImported: (count) => `${italianFiles(count)} importat${count === 1 ? 'o' : 'i'}:`,
    importRefused: {
      'too-large': 'Questo EPUB è troppo grande da importare.',
      protected: 'Questo EPUB è protetto e non si può importare.',
      'unsafe-path': 'Questo EPUB contiene percorsi di file non sicuri.',
      removed: 'Questo libro è stato rimosso dalla libreria sincronizzata.',
      'invalid-encoding': 'Questo file non è un EPUB leggibile.',
      'invalid-metadata': 'Questo EPUB ha metadati non validi.',
      'identity-mismatch': 'Non è stato possibile verificare questo EPUB.',
      malformed: 'Questo EPUB è danneggiato o malformato.',
      limits: 'Questo EPUB supera i limiti supportati.',
      'not-epub': 'Questo file non è un EPUB.',
      'unreadable-epub': 'Non è stato possibile aprire questo file come EPUB.',
    },
    importUnavailable: 'Non è stato possibile leggere il file scelto.',
    nothingAdded: 'Non è stato aggiunto nulla alla libreria.',
    detailsNotRead: 'Non è stato possibile leggere i dettagli dei libri. La libreria funziona comunque.',
  },
};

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
  /** What kind of screen this is (bible §6.8, §8.1). */
  displaySection: string; einkMode: string; einkModeDetail: string;
  /** The feedback row: an email to minima, its subject and the line over the facts it holds. */
  feedback: string; feedbackSubject: string; feedbackNote: string;
  feedbackDetail(address: string): string;
  feedbackFailed(address: string): string;
  /** The support row: the Ko-fi page of minima. */
  support: string; supportDetail: string;
  supportFailed(address: string): string;
  providerName(provider: SettingsProvider): string;
  notConnected: string;
  /** Detail of the Synchronization row: the service and its last success, or that there was none yet. */
  syncRow(provider: string, when: string | null): string;
  /** Under the state, on the Synchronization page: when, and with what. */
  syncedWith(when: string, provider: string): string;
  /** The Synchronization page before a cloud is connected. */
  invite: string; inviteText: string; chooseService: string;
  books: string; services: string; oneAtATime: string;
  /** Detail of the service in use: its place, or what it needs. */
  serviceInUse(detail: string): string;
  /** What each cloud is called for in the list, on its connect page and while it waits. */
  service: Readonly<Record<SettingsProvider, {
    hint: string;
    connectText: string | null;
    sends: string;
    waiting: string; waitingText: string;
  }>>;
  connectTitle(provider: string): string;
  signInTitle(provider: string): string;
  inUse: string; folder: string;
  signInAgain: string; signInAgainDetail: string;
  changeFolder: string; changeFolderDetail: string;
  passesHere: string;
  disconnectNote: string;
  /** Names the Dropbox destination: the account root of an app-folder app has no name the API exposes. */
  dropboxFolder: string;
  /** The same, as the value of `folder`. */
  dropboxFolderFact: string;
  stateSecureStorageUnavailable: string;
  lastSynchronizedTitle: string;
  /** Value of the last-synchronized row, e.g. `Today at 14:12`; the row title carries the meaning. */
  syncedToday(time: string): string;
  /** The same, inside a sentence after a comma, so lower case. */
  syncedTodayInline(time: string): string;
  syncedOn(dateTime: string): string;
  /** The "not on this device" clause is left out when it is 0. */
  shelfCounts(books: number, notOnDevice: number): string;
  disconnect(provider: string): string;
  disconnectConfirm: string;
  disconnectTitle(provider: string): string;
  disconnectBody: string;
  cancel: string;
  unreadable: string;
  previewUnavailable: string;
  /** Nothing was revoked: the provider is still connected. */
  disconnectFailed: string;
  /** The provider is disconnected; only the stored credential could not be deleted. */
  disconnectCredentialKept: string;
  /** Back, one level at a time. */
  back: string;
  /** Row title and heading of the books in the cloud while no cloud is in use; the detail carries the count. */
  removedBooks: string;
  /** Detail line: empty at zero, pluralized when there are removed books. */
  removedBookCount(count: number): string;
  removedBooksEmpty: string;
  restore: string;
  /** Restore success; follows the next synchronization, never claims instant remote deletion. */
  restoreSuccess: string;
  /** Fixed alert when a Restore cannot be applied; nothing changed. */
  restoreFailed: string;
  /** The Books in the cloud level and its cleanups (LIB-018, LIB-019). */
  cloudAsOf(when: string | null): string;
  cloudBooks: string;
  cloudBooksEmpty: string;
  /** The lists of this device could not be read. */
  cloudUnread: string;
  /** Section labels, with how many books each holds. */
  cloudOnly(count: number): string;
  cloudOnDevice(count: number): string;
  cloudRemoved(count: number): string;
  cloudDelete: string;
  /** Drawn only for two books or more. */
  cloudDeleteAll(count: number): string;
  cloudDeleted: string;
  cloudDeleteTitle(count: number, title: string): string;
  cloudDeleteBody(count: number): string;
  cloudWorst: string;
  cloudRestartNote: string;
  cloudRestart: string;
  cloudRestartTitle: string;
  cloudRestartBody(onlyInCloud: number, removed: number): string;
  cloudRestartConfirm: string;
  cloudRejoin: string;
  cloudRejoinNote: string;
  cloudRejoinDevice: string;
  cloudRejoinDeviceDetail: string;
  cloudRejoinCloud: string;
  cloudRejoinCloudDetail: string;
  cloudRejoinDeviceTitle: string;
  cloudRejoinDeviceBody: string;
  cloudRejoinCloudTitle: string;
  cloudRejoinCloudBody: string;
  cloudRejoinDeviceConfirm: string;
  cloudRejoinCloudConfirm: string;
  cloudWorking: string;
  cloudPurged: string;
  cloudRestarted: string;
  cloudRejoined: string;
  cloudBookOpen: string;
  cloudBusy: string;
  cloudFailed(reason: string | null): string;
}

export const SETTINGS_CATALOG: Record<UiLanguage, SettingsStrings> = {
  en: {
    settings: 'Settings',
    pageTitle: 'Settings',
    deviceLocal: 'These settings stay on this device.',
    syncSection: 'Synchronization',
    displaySection: 'Display', einkMode: 'E-ink mode', einkModeDetail: 'For e-paper screens: pure black and white, no animations, pages instead of scrolling.',
    feedback: 'Send feedback', feedbackSubject: 'Feedback on minima', feedbackNote: 'These lines help to understand a problem. You can delete them.',
    feedbackDetail: (address) => `Opens an email to ${address}`,
    feedbackFailed: (address) => `No email app opened. You can write to ${address}.`,
    support: 'Support the project', supportDetail: 'Opens Ko-fi in the browser',
    supportFailed: (address) => `The browser did not open. The page is ${address}.`,
    providerName: (provider) => (provider === 'dropbox' ? 'Dropbox' : 'WebDAV'),
    notConnected: 'Not connected',
    syncRow: (provider, when) => when === null ? `${provider}, not yet synchronized` : `${provider}, synchronized ${when}`,
    syncedWith: (when, provider) => `${when}, with ${provider}`,
    invite: 'Read on more devices',
    inviteText: 'Books, highlights and reading positions pass through a space of yours. No minima account is needed.',
    chooseService: 'Choose a service',
    books: 'Books', services: 'Services',
    oneAtATime: 'One at a time. If you change it, your books stay on this device.',
    serviceInUse: (detail) => `In use · ${detail}`,
    service: {
      dropbox: {
        hint: 'Sign in from the browser',
        connectText: 'The browser opens: sign in to Dropbox, then come back here. minima sees only its own folder, not your other files.',
        sends: 'To minima’s folder in Dropbox (Apps):',
        waiting: 'Waiting for Dropbox', waitingText: 'Finish signing in in the browser, then come back here. This page goes on by itself.',
      },
      webdav: {
        hint: 'Nextcloud or another server', connectText: null, sends: 'To this folder:',
        waiting: 'Connecting to WebDAV', waitingText: 'minima is checking the folder.',
      },
    },
    connectTitle: (provider) => `Connect ${provider}`,
    signInTitle: (provider) => `Sign in to ${provider}`,
    inUse: 'In use', folder: 'Folder',
    signInAgain: 'Sign in again', signInAgainDetail: 'If you changed your password or removed minima’s access',
    changeFolder: 'Change folder', changeFolderDetail: 'Synchronize with another address',
    passesHere: 'What passes through here',
    disconnectNote: 'Books, highlights and notes stay on this device.',
    dropboxFolder: 'minima’s folder, in Apps',
    dropboxFolderFact: 'minima’s own, in Apps',
    stateSecureStorageUnavailable: 'Secure storage isn’t available on this device.',
    lastSynchronizedTitle: 'Last synchronized',
    syncedToday: (time) => `Today at ${time}`,
    syncedTodayInline: (time) => `today at ${time}`,
    syncedOn: (dateTime) => dateTime,
    shelfCounts: (books, notOnDevice) =>
      notOnDevice === 0 ? englishBooks(books) : `${englishBooks(books)}, ${notOnDevice} not on this device`,
    disconnect: (provider) => `Disconnect ${provider}`,
    disconnectConfirm: 'Disconnect',
    disconnectTitle: (provider) => `Disconnect ${provider}?`,
    disconnectBody:
      'Your books, highlights and notes stay on this device. Nothing is deleted from the sync folder.',
    cancel: 'Cancel',
    unreadable: 'Can’t be read',
    previewUnavailable: 'Synchronization is available in the minima app, not in this preview.',
    disconnectFailed: 'Couldn’t disconnect. Nothing was changed.',
    disconnectCredentialKept: 'Disconnected. The saved sign-in couldn’t be deleted from secure storage, but minima no longer uses it.',
    back: 'Back',
    removedBooks: 'Removed books',
    removedBookCount: (count) => count === 0 ? '' : englishBooks(count),
    removedBooksEmpty: 'No removed books.',
    restore: 'Restore',
    restoreSuccess: 'Book restored. It will appear on all devices after the next synchronization.',
    restoreFailed: 'Couldn’t restore. Nothing was changed.',
    cloudAsOf: (when) => when === null ? 'As of the last synchronization.' : `As of the last synchronization, ${when}.`,
    cloudBooks: 'Books in the cloud',
    cloudBooksEmpty: 'No books in the cloud.',
    cloudUnread: 'The list couldn’t be read. Open this page again to retry.',
    cloudOnly: (count) => `Not on this device · ${count}`,
    cloudOnDevice: (count) => `Also on this device · ${count}`,
    cloudRemoved: (count) => `Removed from the library · ${count}`,
    cloudDelete: 'Delete forever',
    cloudDeleteAll: (count) => `Delete forever ${count} removed books`,
    cloudDeleted: 'Files deleted from the cloud',
    cloudDeleteTitle: (count, title) => count === 1 ? `Delete “${title}” from the cloud forever?` : `Delete ${englishBooks(count)} from the cloud forever?`,
    cloudDeleteBody: (count) => `${count === 1 ? 'Its files are' : 'Their files are'} deleted from the sync folder. After this, ${count === 1 ? 'it' : 'each'} can be restored only from a device that still has a copy.`,
    cloudWorst: 'If something is wrong',
    cloudRestartNote: 'Rebuilds the cloud with only the books you have here. It first says what is lost. Update minima on every device before.',
    cloudRestart: 'Start over from this device',
    cloudRestartTitle: 'Start the cloud over from this device?',
    cloudRestartBody: (onlyInCloud, removed) => `The cloud keeps only the books, highlights and notes of this device. ${onlyInCloud === 0 ? '' : `${englishBooks(onlyInCloud)} that ${onlyInCloud === 1 ? 'is' : 'are'} only in the cloud will be deleted. `}${removed === 0 ? '' : `${englishBooks(removed)} you removed can no longer be restored. `}What other devices have not synchronized here is not included. Each of them will ask what to keep.`,
    cloudRestartConfirm: 'Start over',
    cloudRejoin: 'This cloud has a different history',
    cloudRejoinNote: 'Another device may have started it over. Choose what this device keeps; until then it doesn’t synchronize.',
    cloudRejoinDevice: 'Add the books of this device',
    cloudRejoinDeviceDetail: 'Keeps the books here and adds them to the cloud.',
    cloudRejoinCloud: 'Use the books of the cloud',
    cloudRejoinCloudDetail: 'Removes from this device what the cloud doesn’t have.',
    cloudRejoinDeviceTitle: 'Add the books of this device to the cloud?',
    cloudRejoinDeviceBody: 'The books, highlights and notes of this device join those in the cloud. Books removed when the cloud was started over come back if this device has them.',
    cloudRejoinCloudTitle: 'Use the books of the cloud on this device?',
    cloudRejoinCloudBody: 'Books that are not in the cloud are deleted from this device, with their highlights and notes. For the other books, the highlights and notes of the cloud replace those here. This can’t be undone.',
    cloudRejoinDeviceConfirm: 'Add',
    cloudRejoinCloudConfirm: 'Use the cloud',
    cloudWorking: 'Working on the cloud… Keep minima open.',
    cloudPurged: 'Files deleted from the cloud.',
    cloudRestarted: 'Done. The cloud now holds the books of this device.',
    cloudRejoined: 'Done. This device synchronizes with the cloud again.',
    cloudBookOpen: 'Close the book first, then try again.',
    cloudBusy: 'A synchronization is running. Try again when it ends.',
    cloudFailed: (reason) => `Not finished. ${reason ?? 'Try again.'}`,
  },
  it: {
    settings: 'Impostazioni',
    pageTitle: 'Impostazioni',
    deviceLocal: 'Queste impostazioni restano su questo dispositivo.',
    syncSection: 'Sincronizzazione',
    displaySection: 'Schermo', einkMode: 'Modalità e-ink', einkModeDetail: 'Per gli schermi e-paper: bianco e nero puro, nessuna animazione, pagine al posto dello scorrimento.',
    feedback: 'Invia feedback', feedbackSubject: 'Feedback su minima', feedbackNote: 'Queste righe aiutano a capire un problema. Puoi cancellarle.',
    feedbackDetail: (address) => `Apre un’email a ${address}`,
    feedbackFailed: (address) => `Non si è aperta nessuna app per le email. Puoi scrivere a ${address}.`,
    support: 'Sostieni il progetto', supportDetail: 'Apre Ko-fi nel browser',
    supportFailed: (address) => `Il browser non si è aperto. La pagina è ${address}.`,
    providerName: (provider) => (provider === 'dropbox' ? 'Dropbox' : 'WebDAV'),
    notConnected: 'Non connesso',
    syncRow: (provider, when) => when === null ? `${provider}, non ancora sincronizzato` : `${provider}, sincronizzato ${when}`,
    syncedWith: (when, provider) => `${when}, con ${provider}`,
    invite: 'Leggi su più dispositivi',
    inviteText: 'Libri, evidenziazioni e segni di lettura passano da uno spazio tuo. Non serve un account minima.',
    chooseService: 'Scegli un servizio',
    books: 'Libri', services: 'Servizi',
    oneAtATime: 'Uno alla volta. Cambiando, i libri restano su questo dispositivo.',
    serviceInUse: (detail) => `In uso · ${detail}`,
    service: {
      dropbox: {
        hint: 'Accedi dal browser',
        connectText: 'Si apre il browser: accedi a Dropbox e torna qui. minima vede solo la sua cartella, non gli altri tuoi file.',
        sends: 'Nella cartella di minima in Dropbox (App):',
        waiting: 'In attesa di Dropbox', waitingText: 'Completa l’accesso nel browser, poi torna qui. Questa pagina va avanti da sola.',
      },
      webdav: {
        hint: 'Nextcloud o un altro server', connectText: null, sends: 'In questa cartella:',
        waiting: 'Connessione a WebDAV', waitingText: 'minima sta controllando la cartella.',
      },
    },
    connectTitle: (provider) => `Connetti ${provider}`,
    signInTitle: (provider) => `Accedi a ${provider}`,
    inUse: 'In uso', folder: 'Cartella',
    signInAgain: 'Accedi di nuovo', signInAgainDetail: 'Se hai cambiato password o tolto l’accesso a minima',
    changeFolder: 'Cambia cartella', changeFolderDetail: 'Sincronizza con un altro indirizzo',
    passesHere: 'Che cosa passa da qui',
    disconnectNote: 'Libri, evidenziazioni e note restano su questo dispositivo.',
    dropboxFolder: 'cartella di minima, in App',
    dropboxFolderFact: 'quella di minima, in App',
    stateSecureStorageUnavailable: 'L’archivio sicuro non è disponibile su questo dispositivo.',
    lastSynchronizedTitle: 'Ultima sincronizzazione',
    syncedToday: (time) => `Oggi alle ${time}`,
    syncedTodayInline: (time) => `oggi alle ${time}`,
    syncedOn: (dateTime) => dateTime,
    shelfCounts: (books, notOnDevice) =>
      notOnDevice === 0 ? italianBooks(books) : `${italianBooks(books)}, ${notOnDevice} non su questo dispositivo`,
    disconnect: (provider) => `Disconnetti ${provider}`,
    disconnectConfirm: 'Disconnetti',
    disconnectTitle: (provider) => `Disconnettere ${provider}?`,
    disconnectBody:
      'Libri, evidenziazioni e note restano su questo dispositivo. Dalla cartella di sincronizzazione non viene eliminato nulla.',
    cancel: 'Annulla',
    unreadable: 'Non leggibile',
    previewUnavailable: 'La sincronizzazione è disponibile nell’app minima, non in questa anteprima.',
    disconnectFailed: 'Impossibile disconnettere. Non è stato modificato nulla.',
    disconnectCredentialKept: 'Disconnesso. Impossibile eliminare i dati di accesso salvati dall’archivio sicuro, ma minima non li usa più.',
    back: 'Indietro',
    removedBooks: 'Libri rimossi',
    removedBookCount: (count) => count === 0 ? '' : italianBooks(count),
    removedBooksEmpty: 'Nessun libro rimosso.',
    restore: 'Ripristina',
    restoreSuccess: 'Libro ripristinato. Comparirà su tutti i dispositivi dopo la prossima sincronizzazione.',
    restoreFailed: 'Impossibile ripristinare. Non è stato modificato nulla.',
    cloudAsOf: (when) => when === null ? 'Aggiornato all’ultima sincronizzazione.' : `Aggiornato all’ultima sincronizzazione, ${when}.`,
    cloudBooks: 'Libri nel cloud',
    cloudBooksEmpty: 'Nessun libro nel cloud.',
    cloudUnread: 'Impossibile leggere l’elenco. Riapri questa pagina per riprovare.',
    cloudOnly: (count) => `Non su questo dispositivo · ${count}`,
    cloudOnDevice: (count) => `Anche su questo dispositivo · ${count}`,
    cloudRemoved: (count) => `Rimossi dalla libreria · ${count}`,
    cloudDelete: 'Elimina per sempre',
    cloudDeleteAll: (count) => `Elimina per sempre ${count} libri rimossi`,
    cloudDeleted: 'File eliminati dal cloud',
    cloudDeleteTitle: (count, title) => count === 1 ? `Eliminare per sempre «${title}» dal cloud?` : `Eliminare per sempre ${italianBooks(count)} dal cloud?`,
    cloudDeleteBody: (count) => `${count === 1 ? 'I suoi file vengono eliminati' : 'I loro file vengono eliminati'} dalla cartella di sincronizzazione. Dopo potrai ${count === 1 ? 'ripristinarlo' : 'ripristinarli'} solo da un dispositivo che ne ha ancora una copia.`,
    cloudWorst: 'Se qualcosa non va',
    cloudRestartNote: 'Ricrea il cloud con i soli libri che hai qui. Prima ti dice che cosa si perde. Aggiorna minima su tutti i dispositivi prima di farlo.',
    cloudRestart: 'Ricomincia da questo dispositivo',
    cloudRestartTitle: 'Ricominciare il cloud da questo dispositivo?',
    cloudRestartBody: (onlyInCloud, removed) => `Nel cloud restano solo i libri, le evidenziazioni e le note di questo dispositivo. ${onlyInCloud === 0 ? '' : onlyInCloud === 1 ? '1 libro che è solo nel cloud verrà eliminato. ' : `${italianBooks(onlyInCloud)} che sono solo nel cloud verranno eliminati. `}${removed === 0 ? '' : removed === 1 ? '1 libro rimosso non si potrà più ripristinare. ' : `${italianBooks(removed)} rimossi non si potranno più ripristinare. `}Ciò che gli altri dispositivi non hanno ancora sincronizzato qui non è incluso. Ognuno ti chiederà che cosa tenere.`,
    cloudRestartConfirm: 'Ricomincia',
    cloudRejoin: 'Questo cloud ha una storia diversa',
    cloudRejoinNote: 'Forse un altro dispositivo ha ricominciato da capo. Scegli che cosa tenere su questo dispositivo: fino ad allora non si sincronizza.',
    cloudRejoinDevice: 'Aggiungi i libri di questo dispositivo',
    cloudRejoinDeviceDetail: 'Tiene i libri che sono qui e li aggiunge al cloud.',
    cloudRejoinCloud: 'Usa i libri del cloud',
    cloudRejoinCloudDetail: 'Toglie da questo dispositivo ciò che il cloud non ha.',
    cloudRejoinDeviceTitle: 'Aggiungere al cloud i libri di questo dispositivo?',
    cloudRejoinDeviceBody: 'I libri, le evidenziazioni e le note di questo dispositivo si aggiungono a quelli del cloud. I libri tolti ricominciando da capo tornano, se questo dispositivo li ha.',
    cloudRejoinCloudTitle: 'Usare i libri del cloud su questo dispositivo?',
    cloudRejoinCloudBody: 'I libri che non sono nel cloud vengono eliminati da questo dispositivo, con evidenziazioni e note. Per gli altri libri, le evidenziazioni e le note del cloud sostituiscono quelle che sono qui. Non si può annullare.',
    cloudRejoinDeviceConfirm: 'Aggiungi',
    cloudRejoinCloudConfirm: 'Usa il cloud',
    cloudWorking: 'Lavoro sul cloud in corso… Tieni aperta minima.',
    cloudPurged: 'File eliminati dal cloud.',
    cloudRestarted: 'Fatto. Il cloud ora contiene i libri di questo dispositivo.',
    cloudRejoined: 'Fatto. Questo dispositivo si sincronizza di nuovo con il cloud.',
    cloudBookOpen: 'Prima chiudi il libro, poi riprova.',
    cloudBusy: 'È in corso una sincronizzazione. Riprova quando finisce.',
    cloudFailed: (reason) => `Non completato. ${reason ?? 'Riprova.'}`,
  },
};

export const settingsStrings: SettingsStrings = SETTINGS_CATALOG[UI_LANGUAGE];

/** Why a merge of overlapping highlights is refused (spec §5.1 A); declared here to keep this module free of reader code. */
export type MergeRefusal = 'conflict' | 'note-too-long' | 'text-too-long' | 'range-too-long';

/** Strings of the annotation bar, the note sheet and their toasts (spec §5.1 G, FR-35). */
export interface AnnotationStrings {
  /** Accessible name of the annotation toolbar. */
  barLabel: string;
  highlight: string;
  addNote: string;
  editNote: string;
  exportQuote: string;
  remove: string;
  /** The sheet a long press on a map card opens, and the name of its focus-only button. */
  highlightActions: string;
  deleteHighlight: string;
  noteTitle: string;
  noteLabel: string;
  done: string;
  highlightRemoved: string;
  highlightsMerged: string;
  undo: string;
  /** Toast per refusal reason; none carries a placeholder or user content. */
  notMerged: Record<MergeRefusal, string>;
}

export const ANNOTATION_CATALOG: Record<UiLanguage, AnnotationStrings> = {
  en: {
    barLabel: 'Annotation',
    highlight: 'Highlight',
    addNote: 'Add note',
    editNote: 'Edit note',
    exportQuote: 'Export quote',
    remove: 'Remove',
    highlightActions: 'Highlight actions',
    deleteHighlight: 'Delete',
    noteTitle: 'Note',
    noteLabel: 'Note',
    done: 'Done',
    highlightRemoved: 'Highlight removed',
    highlightsMerged: 'Highlights merged',
    undo: 'Undo',
    notMerged: {
      conflict: 'Not merged: a highlight has versions to review.',
      'note-too-long': 'Not merged: the combined note is too long.',
      'text-too-long': 'Not merged: the combined passage is too long.',
      'range-too-long': 'Not merged: the combined passage is too long.',
    },
  },
  it: {
    barLabel: 'Annotazione',
    highlight: 'Evidenzia',
    addNote: 'Aggiungi nota',
    editNote: 'Modifica nota',
    exportQuote: 'Esporta citazione',
    remove: 'Rimuovi',
    highlightActions: 'Azioni evidenziazione',
    deleteHighlight: 'Elimina',
    noteTitle: 'Nota',
    noteLabel: 'Nota',
    done: 'Fine',
    highlightRemoved: 'Evidenziazione rimossa',
    highlightsMerged: 'Evidenziazioni unite',
    undo: 'Annulla',
    notMerged: {
      conflict: 'Non unite: un’evidenziazione ha versioni da esaminare.',
      'note-too-long': 'Non unite: la nota combinata è troppo lunga.',
      'text-too-long': 'Non unite: il passo combinato è troppo lungo.',
      'range-too-long': 'Non unite: il passo combinato è troppo lungo.',
    },
  },
};

export const annotationStrings: AnnotationStrings = ANNOTATION_CATALOG[UI_LANGUAGE];
