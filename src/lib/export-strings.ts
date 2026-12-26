// SPDX-License-Identifier: MPL-2.0
/**
 * English and Italian entries for the export sheet and the export settings (bible §6.3.1, §6.8).
 * The app shows English; the Italian is provisional until the translator review.
 */
import { UI_LANGUAGE, type UiLanguage } from './strings';

export interface ExportStrings {
  sheetTitle: string; close: string;
  saveToVault: string;
  exportMap: string;
  /** Row detail: the kind of file, then the folder it goes to. */
  canvasIn(folder: string): string;
  /** Row detail: the destination is chosen in a system dialog. */
  chooseDestination: string;
  exportMarkdown: string;
  /** The same action beside `Save to vault`, where it opens a dialog. */
  exportMarkdownTo: string;
  downloadNote: string;
  shareNote: string; shareNoteDetail: string;
  updateMarkdown: string; updateMarkdownDetail: string;
  vaultFooter(name: string): string;
  noVaultFooter: string;

  section: string;
  vaultFolder: string; notChosen: string; vaultHint: string;
  vaultUnreachable: string; vaultUnavailable: string; vaultFailed: string;
  notesFolder: string; notesHint: string;
  coversFolder: string; coversHint: string;
  outsideVault: string;
  /** Accessible name of the list that completes a folder path. */
  vaultFolders: string;
  noteTitleTemplate: string; noteTemplate: string;
  mapSection: string;
  canvasFolder: string; canvasHint: string;
  mapCoversHint: string;
  canvasTitleTemplate: string;
  quoteSection: string;
  quotesFolder: string; quotesHint: string;
  /** In place of the folder where a quote is shared, not saved. */
  quotesShared: string;
  quoteTitleTemplate: string; quoteTemplate: string;
  choose: string;
  /** Accessible name of a `Choose` button: the visible word first, then its field. */
  chooseFor(field: string): string;
  resetTemplates: string; undoReset: string;
  unreadable: string; saveFailed: string;

  placeholders: string;
  /** What each placeholder gives, one line each. */
  placeholder: Readonly<Record<string, string>>;
  listExample: string;
}

export const EXPORT_CATALOG: Record<UiLanguage, ExportStrings> = {
  en: {
    sheetTitle: 'Export', close: 'Close',
    saveToVault: 'Save to vault',
    exportMap: 'Export map', canvasIn: (folder) => `Canvas · ${folder}`,
    chooseDestination: 'Choose where to save the note',
    exportMarkdown: 'Export Markdown', exportMarkdownTo: 'Export Markdown…',
    downloadNote: 'Download the note',
    shareNote: 'Share note…', shareNoteDetail: 'As text and a Markdown file',
    updateMarkdown: 'Update Markdown copy', updateMarkdownDetail: 'Choose a note and download it updated',
    vaultFooter: (name) => `Vault: ${name}. Folders and templates are in Settings.`,
    noVaultFooter: 'Choose a vault folder in Settings to save there directly.',

    section: 'Obsidian',
    vaultFolder: 'Vault folder', notChosen: 'Not chosen',
    vaultHint: 'The vault on this device. The folders below are inside it.',
    vaultUnreachable: 'This folder can’t be reached. Choose it again.',
    vaultUnavailable: 'A vault folder can’t be chosen here. The templates below still apply to the notes you export.',
    vaultFailed: 'This folder can’t be used. Nothing was changed.',
    notesFolder: 'Notes folder', notesHint: 'Leave empty to use the vault folder itself.',
    coversFolder: 'Covers folder', coversHint: 'Leave empty to export no covers.',
    outsideVault: 'Choose a folder inside the vault.',
    vaultFolders: 'Folders in the vault',
    noteTitleTemplate: 'Note title template', noteTemplate: 'Note template',
    mapSection: 'Book map',
    canvasFolder: 'Canvas folder', canvasHint: 'Leave empty to use the vault folder itself.',
    mapCoversHint: 'Leave empty for a map without a cover.',
    canvasTitleTemplate: 'Canvas title template',
    quoteSection: 'Quote export',
    quotesFolder: 'Quotes folder', quotesHint: 'Leave empty to use the notes folder.',
    quotesShared: 'On iPhone, iPad and Android a quote opens the share sheet.',
    quoteTitleTemplate: 'Quote title template', quoteTemplate: 'Quote template',
    choose: 'Choose', chooseFor: (field) => `Choose: ${field}`,
    resetTemplates: 'Reset to default', undoReset: 'Undo reset',
    unreadable: 'These settings can’t be read.',
    saveFailed: 'This change couldn’t be saved. Try again.',

    placeholders: 'Placeholders',
    placeholder: {
      title: 'the book’s title', subtitle: 'the subtitle',
      authors: 'the authors, as a list', author: 'the authors, separated by commas',
      author_sort: 'the first author’s name as sorted, such as Austen, Jane',
      year: 'the publication year', published: 'the full publication date',
      publisher: 'the publisher', language: 'the language code, such as en',
      pages: 'the number of pages', genres: 'the subjects, as a list',
      series: 'the series name', number: 'the book’s number in the series',
      isbn: 'the ISBN-10', isbn13: 'the ISBN-13',
      minima_id: 'the identity minima finds the note by', export_date: 'the date of the export',
      cover: 'the path of the exported cover', highlights: 'your highlights and notes, alone on its line',
      quote: 'the highlighted passage', note: 'your note on it', chapter: 'the chapter it is in',
      highlight_id: 'the identity of the highlight', created: 'the date you made the highlight',
    },
    listExample: 'authors and genres become a list when they are the whole value of a property. Add |link to turn a value into Obsidian links:',
  },
  it: {
    sheetTitle: 'Esporta', close: 'Chiudi',
    saveToVault: 'Salva nel vault',
    exportMap: 'Esporta mappa', canvasIn: (folder) => `Canvas · ${folder}`,
    chooseDestination: 'Scegli dove salvare la nota',
    exportMarkdown: 'Esporta Markdown', exportMarkdownTo: 'Esporta Markdown…',
    downloadNote: 'Scarica la nota',
    shareNote: 'Condividi nota…', shareNoteDetail: 'Come testo e file Markdown',
    updateMarkdown: 'Aggiorna copia Markdown', updateMarkdownDetail: 'Scegli una nota e scaricala aggiornata',
    vaultFooter: (name) => `Vault: ${name}. Cartelle e modelli sono nelle Impostazioni.`,
    noVaultFooter: 'Scegli una cartella vault nelle Impostazioni per salvarci direttamente.',

    section: 'Obsidian',
    vaultFolder: 'Cartella del vault', notChosen: 'Non scelta',
    vaultHint: 'Il vault su questo dispositivo. Le cartelle qui sotto sono al suo interno.',
    vaultUnreachable: 'Questa cartella non è raggiungibile. Sceglila di nuovo.',
    vaultUnavailable: 'Qui non si può scegliere una cartella vault. I modelli qui sotto valgono comunque per le note che esporti.',
    vaultFailed: 'Questa cartella non si può usare. Non è stato modificato nulla.',
    notesFolder: 'Cartella delle note', notesHint: 'Lascia vuoto per usare la cartella del vault.',
    coversFolder: 'Cartella delle copertine', coversHint: 'Lascia vuoto per non esportare le copertine.',
    outsideVault: 'Scegli una cartella dentro il vault.',
    vaultFolders: 'Cartelle nel vault',
    noteTitleTemplate: 'Modello del titolo della nota', noteTemplate: 'Modello della nota',
    mapSection: 'Mappa del libro',
    canvasFolder: 'Cartella dei canvas', canvasHint: 'Lascia vuoto per usare la cartella del vault.',
    mapCoversHint: 'Lascia vuoto per una mappa senza copertina.',
    canvasTitleTemplate: 'Modello del titolo del canvas',
    quoteSection: 'Esportazione citazioni',
    quotesFolder: 'Cartella delle citazioni', quotesHint: 'Lascia vuoto per usare la cartella delle note.',
    quotesShared: 'Su iPhone, iPad e Android una citazione apre il foglio di condivisione.',
    quoteTitleTemplate: 'Modello del titolo della citazione', quoteTemplate: 'Modello della citazione',
    choose: 'Scegli', chooseFor: (field) => `Scegli: ${field}`,
    resetTemplates: 'Ripristina predefiniti', undoReset: 'Annulla ripristino',
    unreadable: 'Queste impostazioni non sono leggibili.',
    saveFailed: 'Impossibile salvare questa modifica. Riprova.',

    placeholders: 'Segnaposto',
    placeholder: {
      title: 'il titolo del libro', subtitle: 'il sottotitolo',
      authors: 'gli autori, come elenco', author: 'gli autori, separati da virgole',
      author_sort: 'il nome del primo autore come ordinato, per esempio Austen, Jane',
      year: 'l’anno di pubblicazione', published: 'la data di pubblicazione completa',
      publisher: 'l’editore', language: 'il codice della lingua, per esempio it',
      pages: 'il numero di pagine', genres: 'gli argomenti, come elenco',
      series: 'il nome della serie', number: 'il numero del libro nella serie',
      isbn: 'l’ISBN-10', isbn13: 'l’ISBN-13',
      minima_id: 'l’identità con cui minima ritrova la nota', export_date: 'la data di esportazione',
      cover: 'il percorso della copertina esportata', highlights: 'le tue evidenziazioni e note, da solo sulla sua riga',
      quote: 'il passo evidenziato', note: 'la tua nota sul passo', chapter: 'il capitolo in cui si trova',
      highlight_id: 'l’identità dell’evidenziazione', created: 'la data in cui hai evidenziato',
    },
    listExample: 'authors e genres diventano un elenco quando sono l’intero valore di una proprietà. Aggiungi |link per trasformare un valore in link di Obsidian:',
  },
};

export const exportStrings: ExportStrings = EXPORT_CATALOG[UI_LANGUAGE];
