/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, UI_LANGUAGE, strings, type LibraryStrings } from './strings';
import { REASON_MESSAGES } from './sync/materialization-contract';

const plain: Record<'en' | 'it', Record<string, string>> = {
  en: {
    view: 'View', close: 'Close', back: 'Back', order: 'Order', groupBy: 'Group by', sortBy: 'Sort by',
    author: 'Author', publicationYear: 'Publication year', title: 'Title', publicationDate: 'Publication date',
    ascending: 'Ascending', descending: 'Descending', unknownAuthor: 'Unknown author', unknownYear: 'Unknown year',
    markFinished: 'finished', bookMenuFinish: 'Mark as finished', bookMenuUnfinish: 'Mark as unfinished',
    bookMenuClear: 'Clear highlights and notes', clearConfirm: 'Clear',
    actionFailed: 'That didn’t work. Nothing was changed.',
    unsupportedLabel: 'Unsupported', stateNotOnDevice: 'not on this device',
    stateDownloadFailed: 'download failed', stateUnsupported: 'unsupported',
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
  },
  it: {
    view: 'Vista', close: 'Chiudi', back: 'Indietro', order: 'Ordine', groupBy: 'Raggruppa per', sortBy: 'Ordina per',
    author: 'Autore', publicationYear: 'Anno di pubblicazione', title: 'Titolo', publicationDate: 'Data di pubblicazione',
    ascending: 'Crescente', descending: 'Decrescente', unknownAuthor: 'Autore sconosciuto', unknownYear: 'Anno sconosciuto',
    markFinished: 'letto', bookMenuFinish: 'Segna come letto', bookMenuUnfinish: 'Segna come da leggere',
    bookMenuClear: 'Cancella evidenziazioni e note', clearConfirm: 'Cancella',
    actionFailed: 'Non è riuscito. Non è stato modificato nulla.',
    unsupportedLabel: 'Non supportato', stateNotOnDevice: 'non su questo dispositivo',
    stateDownloadFailed: 'download non riuscito', stateUnsupported: 'non supportato',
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
  },
};
const formatters = [
  'libraryHeading', 'books', 'booksInLibrary', 'bookNumber',
  'markRead', 'clearTitle', 'clearBody', 'clearBodyLocal', 'actionBusy', 'actionChanged',
  'stillToCatalogue', 'stateDownloading', 'downloadPercent', 'readingProgress',
] as const;
const counts = (format: (count: number) => string) => [0, 1, 2].map(format);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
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
      Object.entries(CATALOG[language]).filter(([key]) => !(formatters as readonly string[]).includes(key)),
    );
    expect(words).toEqual(plain[language]);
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

  it.each([
    [1, 0, 'Clear 1 highlight?', 'Cancellare 1 evidenziazione?'],
    [1, 1, 'Clear 1 highlight and 1 note?', 'Cancellare 1 evidenziazione e 1 nota?'],
    [2, 0, 'Clear 2 highlights?', 'Cancellare 2 evidenziazioni?'],
    [2, 1, 'Clear 2 highlights and 1 note?', 'Cancellare 2 evidenziazioni e 1 nota?'],
    [42, 7, 'Clear 42 highlights and 7 notes?', 'Cancellare 42 evidenziazioni e 7 note?'],
  ])('pluralizes the clear title for %i highlights and %i notes', (highlights, notes, en, italian) => {
    expect(CATALOG.en.clearTitle(highlights, notes)).toBe(en);
    expect(CATALOG.it.clearTitle(highlights, notes)).toBe(italian);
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

  it('counts the files still to catalogue', () => {
    expect([1, 3].map(CATALOG.en.stillToCatalogue)).toEqual(['1 book still to catalogue', '3 books still to catalogue']);
    expect([1, 3].map(CATALOG.it.stillToCatalogue)).toEqual(['1 libro ancora da catalogare', '3 libri ancora da catalogare']);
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

  it('reports how many titles have been read', () => {
    expect(CATALOG.en.readingProgress(3, 20)).toBe('Reading titles and covers: 3 of 20');
    expect(CATALOG.it.readingProgress(3, 20)).toBe('Lettura di titoli e copertine: 3 di 20');
  });

  it('discloses that a holding device uploads its own copy when a source file disappears', () => {
    expect(CATALOG.en.disclosureReupload).toBe(
      'If a book file you put in the folder disappears, a device that has the book uploads its own copy.');
    expect(CATALOG.it.disclosureReupload).toBe(
      'Se il file di un libro che hai messo nella cartella scompare, un dispositivo che ha il libro carica la propria copia.');
  });

  it('reuses the existing contention sentence for a refused cover tap', () => {
    expect(CATALOG.en.storageBusy).toBe(REASON_MESSAGES.contention);
  });

  it('stays English on an Italian device', async () => {
    vi.stubGlobal('navigator', { language: 'it-IT' });
    vi.resetModules();
    const fresh = await import('./strings');
    expect(UI_LANGUAGE).toBe('en');
    expect(fresh.strings.view).toBe('View');
    expect(strings).toBe(CATALOG.en);
  });
});
