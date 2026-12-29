/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANNOTATION_CATALOG, CATALOG, SETTINGS_CATALOG, UI_LANGUAGE, annotationStrings, settingsStrings, strings,
  type AnnotationStrings, type LibraryStrings, type SettingsStrings,
} from './strings';
import { REASON_MESSAGES } from './sync/materialization-contract';

const plain: Record<'en' | 'it', Record<string, string>> = {
  en: {
    view: 'View', close: 'Close', back: 'Back', order: 'Order', groupBy: 'Group by', sortBy: 'Sort by',
    author: 'Author', publicationYear: 'Publication year', title: 'Title', publicationDate: 'Publication date',
    ascending: 'Ascending', descending: 'Descending', unknownAuthor: 'Unknown author', unknownYear: 'Unknown year',
    markFinished: 'finished', bookMenuFinish: 'Mark as finished', bookMenuUnfinish: 'Mark as unfinished',
    bookMenuClear: 'Clear highlights and notes', clearConfirm: 'Clear',
    actionFailed: 'That didn’t work. Nothing was changed.',
    stateNotOnDevice: 'not on this device',
    stateDownloadFailed: 'download failed',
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
    bookMenuExport: 'Export…', bookMenuEdit: 'Edit details…', editHeading: 'Edit details', editSave: 'Save', decimalSeparator: '.',
    editAuthorsHint: 'Separate the names with &. Write && for an ampersand inside a name.', editNumberHint: 'The book’s place in the series.', editNumberNeedsSeries: 'Write a series first.',
    bookMenuEvictHint: 'Highlights and notes stay. It downloads again when opened.',
    bookMenuRemove: 'Remove from library',
    bookMenuMergeHint: 'Highlights and notes come together in this one.',
    mergeConfirm: 'Merge',
    mergeConflict: 'A highlight in the other copy has two versions. Choose one in the sync details, then merge again. Nothing was changed.',
    mergeNotRemoved: 'The highlights are in this copy, but another copy is still in the library. Try again.',
    bookStateOnDevice: 'On this device',
    bookStateNotOnDevice: 'Not on this device',
    removeBody: 'Your highlights and notes stay. You can restore it in Settings → Synchronization.',
    removeConfirm: 'Remove',
    removedSuccess: 'Book removed. You can restore it in Settings → Synchronization.',
    removedLabel: 'Removed',
    resolved: 'Resolved',
    lifecycleDownloadTitle: 'Download this book?',
    lifecycleDownloadBody: 'Download this book to this device? You can then read it offline.',
    lifecycleDownloadConfirm: 'Confirm download',
    lifecycleRedownloadTitle: 'Download the book again?',
    lifecycleRedownloadBody: 'Download the book file again? Your highlights, notes and reading history stay on this device.',
    lifecycleRedownloadConfirm: 'Confirm redownload',
    lifecycleEvictTitle: 'Remove the downloaded copy?',
    lifecycleEvictBody: 'Remove the book file from this device? Your highlights, notes and reading position stay, and minima’s copy in the sync folder is not deleted.',
    lifecycleEvictConfirm: 'Remove downloaded copy',
    lifecycleVerifyTitle: 'Verify the remote copy?',
    lifecycleVerifyBody: 'Check that minima’s copy in the sync folder is intact? Nothing is downloaded or deleted, and your library is not synchronized.',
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
    reviewLoading: 'Loading review…',
    reviewFailed: 'The review could not be completed. Start a fresh review.',
    resumeChoosePrompt: 'Choose where to continue. No position is preselected.',
    resumeChecking: 'Checking the selected position…',
    resumeAdoptFailed: 'The position could not be adopted. Start a fresh review.',
    annotationChoosePrompt: 'Choose one alternative. Nothing changes until you confirm.',
    annotationResolving: 'Resolving…',
    annotationDelete: 'Delete the highlight',
    annotationDeletionNote: 'This alternative deletes the highlight.',
    thisDevice: 'This device',
    anotherDevice: 'Another device',
    reasonRemoved: 'This book was removed from the library. Restore it in Settings.',
    importEpub: 'Import EPUB', emptyLibrary: 'Nothing but the book. Import an EPUB to begin.',
    continueReading: 'Continue reading', library: 'Library', openingBook: 'Opening book…', dismiss: 'Dismiss',
    importUnavailable: 'The selected file could not be read.', nothingAdded: 'Nothing was added to the library.',
    detailsNotRead: 'Book details could not be read; the library still works.',
  },
  it: {
    view: 'Vista', close: 'Chiudi', back: 'Indietro', order: 'Ordine', groupBy: 'Raggruppa per', sortBy: 'Ordina per',
    author: 'Autore', publicationYear: 'Anno di pubblicazione', title: 'Titolo', publicationDate: 'Data di pubblicazione',
    ascending: 'Crescente', descending: 'Decrescente', unknownAuthor: 'Autore sconosciuto', unknownYear: 'Anno sconosciuto',
    markFinished: 'letto', bookMenuFinish: 'Segna come letto', bookMenuUnfinish: 'Segna come da leggere',
    bookMenuClear: 'Cancella evidenziazioni e note', clearConfirm: 'Cancella',
    actionFailed: 'Non è riuscito. Non è stato modificato nulla.',
    stateNotOnDevice: 'non su questo dispositivo',
    stateDownloadFailed: 'download non riuscito',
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
    bookMenuExport: 'Esporta…', bookMenuEdit: 'Modifica dettagli…', editHeading: 'Modifica dettagli', editSave: 'Salva', decimalSeparator: ',',
    editAuthorsHint: 'Separa i nomi con &. Scrivi && per una e commerciale dentro un nome.', editNumberHint: 'La posizione del libro nella serie.', editNumberNeedsSeries: 'Scrivi prima una serie.',
    bookMenuEvictHint: 'Evidenziazioni e note restano. Si scarica di nuovo quando lo apri.',
    bookMenuRemove: 'Rimuovi dalla libreria',
    bookMenuMergeHint: 'Evidenziazioni e note si riuniscono in questa.',
    mergeConfirm: 'Unisci',
    mergeConflict: 'Un’evidenziazione dell’altra copia ha due versioni. Scegline una nei dettagli della sincronizzazione, poi unisci di nuovo. Non è stato modificato nulla.',
    mergeNotRemoved: 'Le evidenziazioni sono in questa copia, ma un’altra copia è ancora nella libreria. Riprova.',
    bookStateOnDevice: 'Su questo dispositivo',
    bookStateNotOnDevice: 'Non su questo dispositivo',
    removeBody: 'Evidenziazioni e note restano. Puoi ripristinarlo in Impostazioni → Sincronizzazione.',
    removeConfirm: 'Rimuovi',
    removedSuccess: 'Libro rimosso. Puoi ripristinarlo in Impostazioni → Sincronizzazione.',
    removedLabel: 'Rimosso',
    resolved: 'Risolto',
    lifecycleDownloadTitle: 'Scaricare questo libro?',
    lifecycleDownloadBody: 'Scaricare questo libro su questo dispositivo? Potrai poi leggerlo offline.',
    lifecycleDownloadConfirm: 'Conferma download',
    lifecycleRedownloadTitle: 'Scaricare di nuovo il libro?',
    lifecycleRedownloadBody: 'Scaricare di nuovo il file del libro? Evidenziazioni, note e cronologia di lettura restano su questo dispositivo.',
    lifecycleRedownloadConfirm: 'Conferma nuovo download',
    lifecycleEvictTitle: 'Rimuovere la copia scaricata?',
    lifecycleEvictBody: 'Rimuovere il file del libro da questo dispositivo? Evidenziazioni, note e posizione di lettura restano, e la copia di minima nella cartella di sincronizzazione non viene eliminata.',
    lifecycleEvictConfirm: 'Rimuovi la copia scaricata',
    lifecycleVerifyTitle: 'Verificare la copia remota?',
    lifecycleVerifyBody: 'Controllare che la copia di minima nella cartella di sincronizzazione sia intatta? Nulla viene scaricato o eliminato e la tua libreria non viene sincronizzata.',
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
    reviewLoading: 'Caricamento revisione…',
    reviewFailed: 'Non è stato possibile completare la revisione. Inizia una nuova revisione.',
    resumeChoosePrompt: 'Scegli da dove continuare. Nessuna posizione è preselezionata.',
    resumeChecking: 'Controllo della posizione selezionata…',
    resumeAdoptFailed: 'Non è stato possibile adottare la posizione. Inizia una nuova revisione.',
    annotationChoosePrompt: 'Scegli un’alternativa. Nulla cambia finché non confermi.',
    annotationResolving: 'Risoluzione…',
    annotationDelete: 'Elimina l’evidenziazione',
    annotationDeletionNote: 'Questa alternativa elimina l’evidenziazione.',
    thisDevice: 'Questo dispositivo',
    anotherDevice: 'Un altro dispositivo',
    reasonRemoved: 'Questo libro è stato rimosso dalla libreria. Ripristinalo in Impostazioni.',
    importEpub: 'Importa EPUB', emptyLibrary: 'Nient’altro che il libro. Importa un EPUB per iniziare.',
    continueReading: 'Continua a leggere', library: 'Libreria', openingBook: 'Apertura del libro…', dismiss: 'Ignora',
    importUnavailable: 'Non è stato possibile leggere il file scelto.', nothingAdded: 'Non è stato aggiunto nulla alla libreria.',
    detailsNotRead: 'Non è stato possibile leggere i dettagli dei libri. La libreria funziona comunque.',
  },
};
const formatters = [
  'libraryHeading', 'books', 'booksInLibrary', 'bookNumber',
  'markRead', 'clearTitle', 'clearBody', 'clearBodyLocal', 'actionBusy', 'actionChanged', 'annotationCount',
  'stateDownloading', 'downloadPercent',
  'removeTitle', 'bookMenuMerge', 'mergeTitle', 'mergeBody', 'merged', 'mergeUnplaced', 'positionThroughBook', 'annotationKeepVersion', 'deviceNumbered', 'readAt',
  'importing', 'booksAdded', 'booksAlreadyHeld', 'filesNotImported',
] as const;
const counts = (format: (count: number) => string) => [0, 1, 2].map(format);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Keys that exist in one catalog and not in the other, in either direction. */
const keyDifference = (a: object, b: object): string[] => {
  const left = Object.keys(a);
  const right = Object.keys(b);
  return [...left.filter((k) => !right.includes(k)), ...right.filter((k) => !left.includes(k))];
};

describe('settings string catalog', () => {
  const en = SETTINGS_CATALOG.en;
  const it_ = SETTINGS_CATALOG.it;
  const textOf = (catalog: SettingsStrings): string[] => [
    ...Object.values(catalog).filter((v): v is string => typeof v === 'string'),
    catalog.providerName('dropbox'), catalog.providerName('webdav'),
    catalog.syncRow('Dropbox', 'today at 9:30'), catalog.syncRow('Dropbox', null), catalog.syncedWith('Today at 9:30', 'Dropbox'),
    catalog.feedbackDetail('a@b.example'), catalog.feedbackFailed('a@b.example'), catalog.supportFailed('a.example/b'),
    catalog.serviceInUse('dav.example/x'), catalog.connectTitle('Dropbox'), catalog.signInTitle('Dropbox'), catalog.disconnect('Dropbox'),
    catalog.cloudAsOf(null), catalog.cloudAsOf('today at 9:30'), catalog.cloudOnly(1), catalog.cloudOnDevice(2), catalog.cloudRemoved(3),
    ...Object.values(catalog.service).flatMap((texts) => Object.values(texts).filter((v): v is string => v !== null)),
    catalog.syncedToday('09:30'), catalog.syncedOn('3 Dec, 09:30'),
    catalog.shelfCounts(9, 2), catalog.disconnectTitle('Dropbox'), catalog.disconnectTitle('WebDAV'),
    catalog.removedBookCount(1), catalog.removedBookCount(2),
  ];

  it('defines the same keys in both languages', () => {
    expect(keyDifference(en, it_)).toEqual([]);
  });

  it('reports a key missing from an incomplete catalog', () => {
    const { disconnect: _omitted, ...incomplete } = en;
    expect(keyDifference(en, incomplete)).toEqual(['disconnect']);
  });

  it.each(['en', 'it'] as const)('holds no markup or draft marker in %s', (language) => {
    for (const value of textOf(SETTINGS_CATALOG[language])) {
      expect(value).not.toMatch(/[<>&]/);
      expect(value).not.toMatch(/TODO|\[ASSUMED\]/);
      expect(value).not.toBe('');
    }
  });

  it('keeps the approved English sentences verbatim', () => {
    expect(en.deviceLocal).toBe('These settings stay on this device.');
    expect(en.inviteText).toBe('Books, highlights and reading positions pass through a space of yours. No minima account is needed.');
    expect(en.oneAtATime).toBe('One at a time. If you change it, your books stay on this device.');
    expect(en.notConnected).toBe('Not connected');
    expect(en.previewUnavailable).toBe('Synchronization is available in the minima app, not in this preview.');
    expect(en.back).toBe('Back');
    expect(en.removedBooks).toBe('Removed books');
    expect(en.removedBooksEmpty).toBe('No removed books.');
    expect(en.restore).toBe('Restore');
    expect(en.restoreSuccess).toBe(
      'Book restored. It will appear on all devices after the next synchronization.',
    );
    expect(en.restoreFailed).toBe('Couldn’t restore. Nothing was changed.');
  });

  it.each([
    [0, '', ''],
    [1, '1 book', '1 libro'],
    [2, '2 books', '2 libri'],
    [7, '7 books', '7 libri'],
  ])('formats the removed books count for %i as %s / %s', (count, english, italian) => {
    expect(en.removedBookCount(count)).toBe(english);
    expect(it_.removedBookCount(count)).toBe(italian);
  });

  it('words the last-synchronized row as a title and a value', () => {
    expect(en.lastSynchronizedTitle).toBe('Last synchronized');
    expect(it_.lastSynchronizedTitle).toBe('Ultima sincronizzazione');
    expect(en.syncedToday('14:12')).toBe('Today at 14:12');
    expect(it_.syncedToday('14:12')).toBe('Oggi alle 14:12');
    expect(en.syncedOn('3 Dec, 09:30')).toBe('3 Dec, 09:30');
    expect(it_.syncedOn('3 dic, 09:30')).toBe('3 dic, 09:30');
  });

  it.each([
    [0, 0, '0 books', '0 libri'],
    [1, 0, '1 book', '1 libro'],
    [2, 0, '2 books', '2 libri'],
    [9, 2, '9 books, 2 not on this device', '9 libri, 2 non su questo dispositivo'],
    [3, 1, '3 books, 1 not on this device', '3 libri, 1 non su questo dispositivo'],
  ])('formats shelf counts for %i books, %i not on device', (books, away, english, italian) => {
    expect(en.shelfCounts(books, away)).toBe(english);
    expect(it_.shelfCounts(books, away)).toBe(italian);
  });

  it.each(['en', 'it'] as const)('includes the argument verbatim in %s', (language) => {
    const catalog = SETTINGS_CATALOG[language];
    for (const line of [catalog.feedbackDetail, catalog.feedbackFailed, catalog.supportFailed]) expect(line('a@b.example')).toContain('a@b.example');
    expect(catalog.serviceInUse('dav.example/minima')).toContain('dav.example/minima');
    expect(catalog.syncRow('Dropbox', 'today at 9:30')).toMatch(/Dropbox.*today at 9:30/);
    expect(catalog.syncedWith('Today at 9:30', 'Dropbox')).toMatch(/Today at 9:30.*Dropbox/);
    for (const title of [catalog.connectTitle, catalog.signInTitle, catalog.disconnect]) expect(title('WebDAV')).toContain('WebDAV');
    expect(catalog.disconnectTitle('Dropbox')).toContain('Dropbox');
    expect(catalog.disconnectTitle('WebDAV')).toContain('WebDAV');
  });

  it('translates every Italian sentence, leaving only brand names alike', () => {
    for (const key of Object.keys(en) as (keyof SettingsStrings)[]) {
      if (key === 'providerName') continue;
      const [english, italian] = [en[key], it_[key]];
      if (typeof english === 'string') expect(italian, key).not.toBe(english);
    }
    expect(it_.providerName('dropbox')).toBe('Dropbox');
    expect(it_.providerName('webdav')).toBe('WebDAV');
  });

  it.each([
    ['back', 'Indietro', 'Back'],
    ['removedBooks', 'Libri rimossi', 'Removed books'],
    ['removedBooksEmpty', 'Nessun libro rimosso.', 'No removed books.'],
    ['restore', 'Ripristina', 'Restore'],
  ] as const)('keeps the Italian for %s distinct and non-empty', (key, italian, english) => {
    expect(it_[key]).toBe(italian);
    expect(it_[key]).not.toBe(english);
    expect(it_[key]).not.toBe('');
    expect(it_[key]).not.toMatch(/TODO|\[ASSUMED\]/);
  });

  it('uses the reviewed Italian wording of the disconnect texts', () => {
    expect(it_.disconnectBody).toBe(
      'Libri, evidenziazioni e note restano su questo dispositivo. Dalla cartella di sincronizzazione non viene eliminato nulla.',
    );
    expect(it_.disconnectFailed).toBe('Impossibile disconnettere. Non è stato modificato nulla.');
  });

  it('says the provider is disconnected when only the stored credential is left, and never claims nothing changed', () => {
    expect(settingsStrings.disconnectCredentialKept).toBe(
      'Disconnected. The saved sign-in couldn’t be deleted from secure storage, but minima no longer uses it.',
    );
    expect(it_.disconnectCredentialKept).toBe(
      'Disconnesso. Impossibile eliminare i dati di accesso salvati dall’archivio sicuro, ma minima non li usa più.',
    );
    expect(settingsStrings.disconnectCredentialKept).not.toMatch(/nothing was changed/i);
    expect(it_.disconnectCredentialKept).not.toMatch(/non è stato modificato nulla/i);
    expect(settingsStrings.disconnectFailed).toMatch(/nothing was changed/i);
  });

  it('stays English', () => {
    expect(settingsStrings).toBe(SETTINGS_CATALOG.en);
  });
});

describe('string catalog', () => {
  it('defines the same non-empty entries in both languages', () => {
    expect(Object.keys(CATALOG.it).sort()).toEqual(Object.keys(CATALOG.en).sort());
    for (const catalog of [CATALOG.en, CATALOG.it]) {
      for (const value of Object.values(catalog) as LibraryStrings[keyof LibraryStrings][]) {
        // Formatters differ in arity; each one has its own wording test below.
        if (typeof value !== 'function') expect(value).not.toBe('');
      }
    }
  });

  it.each(['en', 'it'] as const)('uses the approved %s wording', (language) => {
    const words = Object.fromEntries(
      Object.entries(CATALOG[language]).filter(([key, value]) =>
        typeof value !== 'object' && !(formatters as readonly string[]).includes(key)),
    );
    expect(words).toEqual(plain[language]);
  });

  it('keeps the approved English sentences verbatim', () => {
    expect(CATALOG.en.removedSuccess).toBe(
      'Book removed. You can restore it in Settings → Synchronization.',
    );
    expect(CATALOG.en.removeTitle('Emma')).toBe(
      'Remove “Emma” from the library on all devices?',
    );
    expect(CATALOG.en.removeBody).toBe(
      'Your highlights and notes stay. You can restore it in Settings → Synchronization.',
    );
    expect(CATALOG.en.removeConfirm).toBe('Remove');
    expect(CATALOG.en.removedLabel).toBe('Removed');
    expect(CATALOG.en.resolved).toBe('Resolved');
    expect(CATALOG.en.reasonRemoved).toBe(
      'This book was removed from the library. Restore it in Settings.',
    );
    expect(CATALOG.en.bookStateOnDevice).toBe('On this device');
    expect(CATALOG.en.bookStateNotOnDevice).toBe('Not on this device');
    expect(CATALOG.en.resumeHeading).toBe('Resume reading');
    expect(CATALOG.en.resolveHighlightHeading).toBe('Resolve this highlight');
    expect(CATALOG.en.chooseVersionHeading).toBe('Choose a version');
    expect(CATALOG.en.useThisPosition).toBe('Use this position');
    expect(CATALOG.en.useThisVersion).toBe('Use this version');
    expect(CATALOG.en.keepThisDevicePosition).toBe('Keep this device’s position');
    expect(CATALOG.en.startFromBeginning).toBe('Start from the beginning');
    expect(CATALOG.en.positionSaved).toBe('Position saved');
    expect(CATALOG.en.positionThroughBook(42)).toBe('42% through the book');
  });

  it('holds distinct Italian for every string entry', () => {
    for (const [key, value] of Object.entries(CATALOG.en)) {
      if (typeof value !== 'string') continue;
      const italian = CATALOG.it[key as keyof LibraryStrings];
      expect(typeof italian, key).toBe('string');
      expect(italian, key).not.toBe(value);
      expect(italian, key).not.toBe('');
      expect(italian, key).not.toMatch(/TODO|\[ASSUMED\]/);
    }
  });

  it('words the merge for one copy and for more, in both languages', () => {
    for (const { bookMenuMerge, mergeTitle, mergeBody, merged, mergeUnplaced } of [CATALOG.en, CATALOG.it]) {
      for (const format of [bookMenuMerge, mergeBody, mergeUnplaced]) expect(format(1)).not.toBe(format(2));
      for (const format of [bookMenuMerge, mergeBody, mergeUnplaced]) expect(format(2)).toContain('2');
      for (const format of [mergeTitle, merged]) expect(format('Emma')).toContain('“Emma”');
    }
    expect(CATALOG.en.mergeUnplaced(1)).toMatch(/Nothing was changed/);
    expect(CATALOG.it.mergeUnplaced(1)).toMatch(/Non è stato modificato nulla/);
  });

  it('exposes every new key through the catalogs and formatters', () => {
    const libraryKeys = [
      'bookActions', 'bookMenuEvict', 'bookMenuMergeHint', 'mergeConfirm', 'mergeConflict', 'mergeNotRemoved', 'bookMenuRemove', 'bookStateOnDevice', 'bookStateNotOnDevice',
      'removeBody', 'removeConfirm', 'removedSuccess', 'removedLabel', 'resolved',
      'lifecycleDownloadTitle', 'lifecycleDownloadBody', 'lifecycleDownloadConfirm',
      'lifecycleRedownloadTitle', 'lifecycleRedownloadBody', 'lifecycleRedownloadConfirm',
      'lifecycleEvictTitle', 'lifecycleEvictBody', 'lifecycleEvictConfirm',
      'lifecycleVerifyTitle', 'lifecycleVerifyBody', 'lifecycleVerifyConfirm',
      'resumeHeading', 'resolveHighlightHeading', 'chooseVersionHeading',
      'useThisPosition', 'keepThisDevicePosition', 'startFromBeginning', 'useThisVersion',
      'cancel', 'positionSaved', 'reviewLoading', 'reviewFailed', 'resumeChoosePrompt',
      'resumeChecking', 'resumeAdoptFailed', 'annotationChoosePrompt', 'annotationResolving',
      'annotationDelete', 'annotationDeletionNote', 'thisDevice', 'anotherDevice',
      'reasonRemoved',
    ] as const;
    for (const key of libraryKeys) {
      expect(typeof CATALOG.en[key], key).toBe('string');
      expect(typeof CATALOG.it[key], key).toBe('string');
    }
    expect(CATALOG.en.removeTitle('Emma')).not.toBe('');
    expect(CATALOG.en.positionThroughBook(42)).not.toBe('');
    expect(CATALOG.en.annotationKeepVersion(2)).not.toBe('');
    expect(CATALOG.en.deviceNumbered(2)).not.toBe('');
    expect(CATALOG.en.readAt('9:30')).not.toBe('');
    expect(CATALOG.it.removeTitle('Emma')).not.toBe('');
    expect(CATALOG.it.positionThroughBook(42)).not.toBe('');
    expect(CATALOG.it.annotationKeepVersion(2)).not.toBe('');
    expect(CATALOG.it.deviceNumbered(2)).not.toBe('');
    expect(CATALOG.it.readAt('9:30')).not.toBe('');
    for (const key of [
      'back', 'removedBooks', 'removedBooksEmpty', 'restore', 'restoreSuccess', 'restoreFailed',
    ] as const) {
      expect(typeof SETTINGS_CATALOG.en[key], key).toBe('string');
      expect(typeof SETTINGS_CATALOG.it[key], key).toBe('string');
    }
    expect(typeof SETTINGS_CATALOG.en.removedBookCount).toBe('function');
    expect(typeof SETTINGS_CATALOG.it.removedBookCount).toBe('function');
  });

  it('formats English counts with plural forms', () => {
    expect(counts(CATALOG.en.books)).toEqual(['0 books', '1 book', '2 books']);
    expect(counts(CATALOG.en.booksInLibrary)).toEqual(
      ['0 books in your library', '1 book in your library', '2 books in your library']);
    expect(counts(CATALOG.en.libraryHeading)).toEqual(['Library · 0 books', 'Library · 1 book', 'Library · 2 books']);
    expect(CATALOG.en.libraryHeading(6)).toBe('Library · 6 books');
  });

  it('formats Italian counts with plural forms', () => {
    expect(counts(CATALOG.it.books)).toEqual(['0 libri', '1 libro', '2 libri']);
    expect(counts(CATALOG.it.booksInLibrary)).toEqual(
      ['0 libri nella tua libreria', '1 libro nella tua libreria', '2 libri nella tua libreria']);
    expect(counts(CATALOG.it.libraryHeading)).toEqual(['Libreria · 0 libri', 'Libreria · 1 libro', 'Libreria · 2 libri']);
    expect(CATALOG.it.libraryHeading(6)).toBe('Libreria · 6 libri');
  });

  it('formats a series position with the language decimal separator', () => {
    expect(CATALOG.en.bookNumber(1.5)).toBe('Book 1.5');
    expect(CATALOG.it.bookNumber(1.5)).toBe('Libro 1,5');
  });

  it('formats the progress accessible name', () => {
    expect(CATALOG.en.markRead(42)).toBe('42% read');
    expect(CATALOG.it.markRead(42)).toBe('Letto al 42%');
  });

  it('counts highlights and notes, and leaves out notes when there are none', () => {
    expect(CATALOG.en.annotationCount(42, 7)).toBe('42 highlights, 7 notes');
    expect(CATALOG.en.annotationCount(1, 0)).toBe('1 highlight');
    expect(CATALOG.it.annotationCount(2, 1)).toBe('2 evidenziazioni, 1 nota');
  });

  it.each([
    [1, 0, 'Clear 1 highlight?', 'Cancellare 1 evidenziazione?'],
    [1, 1, 'Clear 1 highlight and 1 note?', 'Cancellare 1 evidenziazione e 1 nota?'],
    [2, 0, 'Clear 2 highlights?', 'Cancellare 2 evidenziazioni?'],
    [2, 1, 'Clear 2 highlights and 1 note?', 'Cancellare 2 evidenziazioni e 1 nota?'],
    [42, 7, 'Clear 42 highlights and 7 notes?', 'Cancellare 42 evidenziazioni e 7 note?'],
    [0, 0, 'Clear 0 highlights?', 'Cancellare 0 evidenziazioni?'],
  ])('pluralizes the clear title for %i highlights and %i notes', (highlights, notes, en, italian) => {
    expect(CATALOG.en.clearTitle(highlights, notes)).toBe(en);
    expect(CATALOG.it.clearTitle(highlights, notes)).toBe(italian);
    expect(CATALOG.en.clearTitle(highlights, notes)).not.toMatch(/[<>&]/);
    expect(CATALOG.it.clearTitle(highlights, notes)).not.toMatch(/[<>&]/);
  });

  it('names the book and the reach of a synced clear, singular and plural', () => {
    expect(CATALOG.en.clearBody('Emma', 1)).toBe(
      'It is removed from “Emma” on all your devices. This can’t be undone. Your reading position stays.');
    expect(CATALOG.en.clearBody('Emma', 2)).toBe(
      'They are removed from “Emma” on all your devices. This can’t be undone. Your reading position stays.');
    expect(CATALOG.it.clearBody('Emma', 1)).toBe(
      'Viene rimossa da “Emma” su tutti i tuoi dispositivi. Non si può annullare. La posizione di lettura resta.');
    expect(CATALOG.it.clearBody('Emma', 2)).toBe(
      'Vengono rimosse da “Emma” su tutti i tuoi dispositivi. Non si può annullare. La posizione di lettura resta.');
  });

  it('does not mention other devices for a local clear', () => {
    expect(CATALOG.en.clearBodyLocal('Emma', 1)).toBe(
      'It is removed from “Emma”. This can’t be undone. Your reading position stays.');
    expect(CATALOG.en.clearBodyLocal('Emma', 2)).toBe(
      'They are removed from “Emma”. This can’t be undone. Your reading position stays.');
    expect(CATALOG.it.clearBodyLocal('Emma', 1)).toBe(
      'Viene rimossa da “Emma”. Non si può annullare. La posizione di lettura resta.');
    expect(CATALOG.it.clearBodyLocal('Emma', 2)).toBe(
      'Vengono rimosse da “Emma”. Non si può annullare. La posizione di lettura resta.');
  });

  it('names the book in action outcomes', () => {
    expect(CATALOG.en.actionBusy('Emma')).toBe('“Emma” is in use. Try again in a moment.');
    expect(CATALOG.it.actionBusy('Emma')).toBe('“Emma” è in uso. Riprova tra poco.');
    expect(CATALOG.en.actionChanged('Emma')).toBe('“Emma” changed. Nothing was changed. Try again.');
    expect(CATALOG.it.actionChanged('Emma')).toBe('“Emma” è cambiato. Non è stato modificato nulla. Riprova.');
  });

  it('names a download with its progress, or without when the total is unknown', () => {
    expect(CATALOG.en.stateDownloading(40)).toBe('downloading, 40%');
    expect(CATALOG.it.stateDownloading(40)).toBe('download in corso, 40%');
    expect(CATALOG.en.stateDownloading(0)).toBe('downloading, 0%');
    expect(CATALOG.en.stateDownloading(null)).toBe('downloading');
    expect(CATALOG.it.stateDownloading(null)).toBe('download in corso');
    expect(CATALOG.en.downloadPercent(40)).toBe('40%');
    expect(CATALOG.it.downloadPercent(40)).toBe('40%');
  });

  it('reuses the existing contention sentence for a refused cover tap', () => {
    expect(CATALOG.en.storageBusy).toBe(REASON_MESSAGES.contention);
  });

  it('pluralizes the clear body counts without markup', () => {
    for (const highlights of [1, 0, 42, 7]) {
      for (const text of [
        CATALOG.en.clearBody('Emma', highlights), CATALOG.en.clearBodyLocal('Emma', highlights),
        CATALOG.it.clearBody('Emma', highlights), CATALOG.it.clearBodyLocal('Emma', highlights),
      ]) {
        expect(text).not.toMatch(/[<>&]/);
        expect(text).toContain('Emma');
      }
    }
    expect(CATALOG.en.clearBody('Emma', 1)).toContain('It is removed');
    expect(CATALOG.en.clearBody('Emma', 42)).toContain('They are removed');
    expect(CATALOG.en.clearBodyLocal('Emma', 0)).toContain('They are removed');
    expect(CATALOG.it.clearBody('Emma', 1)).toContain('Viene rimossa');
    expect(CATALOG.it.clearBody('Emma', 7)).toContain('Vengono rimosse');
  });

  it('names the book verbatim in the removal title and never adds provider or note text', () => {
    const title = 'Emma & “Co” <draft>';
    for (const catalog of [CATALOG.en, CATALOG.it]) {
      const text = catalog.removeTitle(title);
      expect(text).toContain(title);
      expect(text).not.toContain('Dropbox');
      expect(text).not.toContain('WebDAV');
      expect(text).not.toContain('secret note');
      expect(text).not.toMatch(/https?:\/\//);
    }
    expect(CATALOG.en.removeTitle('Emma')).toBe('Remove “Emma” from the library on all devices?');
    expect(CATALOG.it.removeTitle('Emma')).toBe('Rimuovere “Emma” dalla libreria su tutti i dispositivi?');
  });
});

describe('annotation string catalog', () => {
  const en = ANNOTATION_CATALOG.en;
  const it_ = ANNOTATION_CATALOG.it;
  const textOf = (catalog: AnnotationStrings): string[] => [
    ...Object.values(catalog).filter((v): v is string => typeof v === 'string'),
    ...Object.values(catalog.notMerged),
  ];
  /** Italian words identical to the English ones on purpose. */
  const sameInBothLanguages: string[] = [];

  it('defines the same keys in both languages, including the four refusal reasons', () => {
    expect(keyDifference(en, it_)).toEqual([]);
    expect(keyDifference(en.notMerged, it_.notMerged)).toEqual([]);
    expect(Object.keys(en.notMerged).sort())
      .toEqual(['conflict', 'note-too-long', 'range-too-long', 'text-too-long']);
  });

  it.each(['en', 'it'] as const)('holds no markup, draft marker or empty value in %s', (language) => {
    for (const value of textOf(ANNOTATION_CATALOG[language])) {
      expect(value).not.toMatch(/[<>]/);
      expect(value).not.toMatch(/TODO/);
      expect(value).not.toBe('');
    }
  });

  it('keeps the bible wording in English and selects it while the UI language is en', () => {
    expect(UI_LANGUAGE).toBe('en');
    expect(en).toMatchObject({
      highlight: 'Highlight', addNote: 'Add note', editNote: 'Edit note', remove: 'Remove',
      highlightRemoved: 'Highlight removed', highlightsMerged: 'Highlights merged',
      undo: 'Undo', done: 'Done', barLabel: 'Annotation',
    });
    expect(annotationStrings).toBe(ANNOTATION_CATALOG.en);
  });

  it('translates every Italian value except an allow-listed one', () => {
    const pairs = textOf(en).map((value, index) => [value, textOf(it_)[index]]);
    for (const [english, italian] of pairs) {
      if (!sameInBothLanguages.includes(english)) expect(italian).not.toBe(english);
    }
  });

  it.each(['en', 'it'] as const)('keeps the three bar actions distinct in %s', (language) => {
    const { highlight, addNote, remove } = ANNOTATION_CATALOG[language];
    expect(new Set([highlight, addNote, remove]).size).toBe(3);
  });

  it.each(['en', 'it'] as const)('keeps the refusal reasons free of placeholders, paths, ids and note content in %s', (language) => {
    for (const value of Object.values(ANNOTATION_CATALOG[language].notMerged)) {
      expect(value).not.toMatch(/[{}$%\/\\]|\d|\bid\b/i);
    }
  });
});
