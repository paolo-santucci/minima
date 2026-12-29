// SPDX-License-Identifier: MPL-2.0
/**
 * English and Italian entries for the export sheet and the export settings (bible §6.3.1, §6.8).
 * The templates themselves are the reader's own text and are never translated.
 */
import type { ExportRefusal } from './obsidian-export';
import { UI_LANGUAGE, type UiLanguage } from './ui-language';

export interface ExportStrings {
  sheetTitle: string; close: string;
  saveToVault: string;
  exportMap: string;
  /** Row detail: the kind of file, then the folder it goes to. */
  canvasIn(folder: string): string;
  /** Row detail: tapping opens Settings, because the destination is not chosen yet. */
  setUpInSettings: string;
  /** Row detail: the destination is chosen in a system dialog. */
  chooseDestination: string;
  exportMarkdown: string;
  /** The same action beside `Save to vault`, where it opens a dialog. */
  exportMarkdownTo: string;
  downloadNote: string;
  shareNote: string; shareNoteDetail: string;
  updateMarkdown: string; updateMarkdownDetail: string;
  vaultFooter(name: string): string;

  section: string;
  noteSection: string;
  /** Row detail of an export whose menu waits for the vault. */
  vaultFirst: string;
  /** Row detail of the map without its folder. */
  folderNeeded: string;
  /** Row detail of quotes that are shared, not saved. */
  shareSheet: string;
  /** Row detail of an export with a value that was refused. */
  needsCorrection: string;
  vaultFolder: string; notChosen: string; vaultHint: string;
  vaultUnreachable: string; vaultUnavailable: string; vaultFailed: string;
  notesFolder: string; notesHint: string;
  coversFolder: string; coversHint: string;
  outsideVault: string;
  /** Accessible name of the list that completes a folder path. */
  vaultFolders: string;
  noteTitleTemplate: string; noteTemplate: string;
  highlightTemplate: string; highlightHint: string;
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

  placeholders: string; highlightPlaceholders: string;
  /** What each placeholder gives, one line each. */
  placeholder: Readonly<Record<string, string>>;
  listExample: string;
  /** What a section of the highlight template does, above an example. */
  sectionExample: string;

  /** The toast after an export. */
  noteSaved: string; noteUnchanged: string; noteCopied: string;
  quoteSaved: string;
  mapSaved: string; mapUpdated: string; mapUnchanged: string;
  /** Parts of the `mapUpdated` line, left out at zero. */
  cardsAdded(cards: number): string; cardsUpdated(cards: number): string;
  cardsRemoved(cards: number): string; cardsKept(cards: number): string;
  exportCancelled: string;
  writeDenied: string; accessDenied: string; writeUnavailable: string; vaultDenied: string;
  /** Follows a refusal that carries a copy of the note. */
  copyOffered: string;
  downloadCopy: string; dismiss: string;
  refused: Readonly<Record<ExportRefusal, string>>;
  fileSystemError: string; detailsUnreadable: string;

  /** Inline errors of a setting; `name` is a placeholder without its braces. */
  placeholderOpen: string;
  placeholderUnknown(name: string): string;
  modifierUnknown(name: string): string;
  linkRefused(name: string): string;
  notInFileName(name: string): string;
  titleOneLine: string;
  highlightsAlone: string; highlightsOnce: string;
  highlightNeeded: string;
  /** `section` carries its # or /; `name` does not. */
  sectionAlone(section: string): string; sectionNotClosed(name: string): string; sectionNotOpen(name: string): string;
  valueForbidden: string; valueTooLong: string; valueRefused: string;
  folderInvalid: string;
}

const italianRules = new Intl.PluralRules('it');
const italianCards = (cards: number, one: string, other: string): string =>
  `${cards} ${italianRules.select(cards) === 'one' ? one : other}`;

export const EXPORT_CATALOG: Record<UiLanguage, ExportStrings> = {
  en: {
    sheetTitle: 'Export', close: 'Close',
    saveToVault: 'Save to vault',
    exportMap: 'Export map', canvasIn: (folder) => `Canvas · ${folder}`,
    setUpInSettings: 'Set it up in Settings',
    chooseDestination: 'Choose where to save the note',
    exportMarkdown: 'Export Markdown', exportMarkdownTo: 'Export Markdown…',
    downloadNote: 'Download the note',
    shareNote: 'Share note…', shareNoteDetail: 'As text and a Markdown file',
    updateMarkdown: 'Update Markdown copy', updateMarkdownDetail: 'Choose a note and download it updated',
    vaultFooter: (name) => `Vault: ${name}. Folders and templates are in Settings.`,

    section: 'Export', noteSection: 'Book note',
    vaultFirst: 'Choose the vault folder first', folderNeeded: 'Needs a folder',
    shareSheet: 'Opens the share sheet', needsCorrection: 'A value needs correcting',
    vaultFolder: 'Vault folder', notChosen: 'Not chosen',
    vaultHint: 'The Obsidian vault on this device. Every export below has its folders inside it.',
    vaultUnreachable: 'This folder can’t be reached. Choose it again.',
    vaultUnavailable: 'A vault folder can’t be chosen here. The templates still apply to the notes you export.',
    vaultFailed: 'This folder can’t be used. Nothing was changed.',
    notesFolder: 'Notes folder', notesHint: 'Leave empty to use the vault folder itself.',
    coversFolder: 'Covers folder', coversHint: 'Leave empty to export no covers.',
    outsideVault: 'Choose a folder inside the vault.',
    vaultFolders: 'Folders in the vault',
    noteTitleTemplate: 'Note title template', noteTemplate: 'Note template',
    highlightTemplate: 'Highlight template',
    highlightHint: 'How each highlight is written. A change reaches a note you already have at its next export.',
    mapSection: 'Book map',
    canvasFolder: 'Canvas folder', canvasHint: 'Export map saves here, and needs a folder.',
    mapCoversHint: 'Leave empty for a map without a cover.',
    canvasTitleTemplate: 'Canvas title template',
    quoteSection: 'Quotes',
    quotesFolder: 'Quotes folder', quotesHint: 'Leave empty to use the notes folder.',
    quotesShared: 'On iPhone, iPad and Android a quote opens the share sheet.',
    quoteTitleTemplate: 'Quote title template', quoteTemplate: 'Quote template',
    choose: 'Choose', chooseFor: (field) => `Choose: ${field}`,
    resetTemplates: 'Reset to default', undoReset: 'Undo reset',
    unreadable: 'These settings can’t be read.',
    saveFailed: 'This change couldn’t be saved. Try again.',

    placeholders: 'Placeholders', highlightPlaceholders: 'Highlight placeholders',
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
      highlight: 'the highlighted passage', quote: 'the highlighted passage', note: 'your note on it', chapter: 'the chapter it is in',
      highlight_id: 'the identity of the highlight', created: 'the date you made the highlight',
      minima_link: 'the address that opens minima at the highlight',
    },
    listExample: 'authors and genres become a list when they are the whole value of a property. Add |link to turn a value into Obsidian links:',
    sectionExample: 'Lines between these two, each alone on its line, are left out when there is no note. Any other placeholder works the same way:',

    noteSaved: 'Note saved.', noteUnchanged: 'Note already up to date.', noteCopied: 'A copy of the note was downloaded.',
    quoteSaved: 'Quote saved',
    mapSaved: 'Map saved', mapUpdated: 'Map updated', mapUnchanged: 'Map already up to date',
    cardsAdded: (cards) => `${cards} added`, cardsUpdated: (cards) => `${cards} updated`,
    cardsRemoved: (cards) => `${cards} removed`, cardsKept: (cards) => `${cards} kept as you edited it`,
    exportCancelled: 'Export cancelled. Nothing was written.',
    writeDenied: 'minima is not allowed to write that file.', accessDenied: 'minima is not allowed to access that file.',
    writeUnavailable: 'Writing to a chosen file is not available here.',
    vaultDenied: 'minima can’t write to the vault folder. Choose it again in Settings.',
    copyOffered: 'You can download a copy instead.',
    downloadCopy: 'Download a copy', dismiss: 'Dismiss',
    refused: {
      'managed-region-edited': 'The highlights section of this note was edited. Move your changes outside it and try again. The note was not changed.',
      'foreign-publication': 'This note belongs to a different book. The note was not changed.',
      'invalid-markers': 'This note has missing or damaged highlight markers. The note was not changed.',
      'invalid-encoding': 'This note is not valid UTF-8 text. The note was not changed.',
      'too-large': 'This note is larger than 8 MiB. The note was not changed.',
      'changed-since-selection': 'The note changed after you chose it. Export again. The note was not changed.',
      'invalid-selection': 'This file cannot be used for the export. Choose a regular Markdown file.',
      'ambiguous-note': 'Two notes claim this book. Keep one and export again.',
      'file-exists': 'A file with this name already exists. Choose another name. The file was not changed.',
      'ambiguous-map': 'Two maps claim this book. Keep one and export again.',
      'invalid-map': 'minima can’t update the map of this book. Move it out of the canvas folder and export again to make a new one. The map was not changed.',
      'map-changed': 'The map changed during the export. Export again. The map was not changed.',
      'map-too-large': 'This map is larger than 8 MiB. The map was not changed.',
    },
    fileSystemError: 'The note could not be exported because of a file system error.',
    detailsUnreadable: 'The book’s details could not be read. Export again.',

    placeholderOpen: 'A placeholder is not closed: expected }}.',
    placeholderUnknown: (name) => `Unknown placeholder {{${name}}}.`,
    modifierUnknown: (name) => `Unknown modifier in {{${name}}}. Only |link exists.`,
    linkRefused: (name) => `{{${name}}} does not accept |link.`,
    notInFileName: (name) => `{{${name}}} cannot be part of a file name.`,
    titleOneLine: 'A title template must be a single line.',
    highlightsAlone: '{{highlights}} must stand alone on its own line, outside the frontmatter.',
    highlightsOnce: 'A note template needs {{highlights}} exactly once.',
    highlightNeeded: 'A highlight template needs {{highlight}}.',
    sectionAlone: (section) => `{{${section}}} must stand alone on its own line.`,
    sectionNotClosed: (name) => `{{#${name}}} is not closed: expected {{/${name}}}.`,
    sectionNotOpen: (name) => `{{/${name}}} closes a section that is not open.`,
    valueForbidden: 'This value contains characters that cannot be stored.',
    valueTooLong: 'This value is too long.', valueRefused: 'This value cannot be saved.',
    folderInvalid: 'Enter a folder inside the vault, such as Books/Notes, or leave it empty.',
  },
  it: {
    sheetTitle: 'Esporta', close: 'Chiudi',
    saveToVault: 'Salva nel vault',
    exportMap: 'Esporta mappa', canvasIn: (folder) => `Canvas · ${folder}`,
    setUpInSettings: 'Da configurare nelle Impostazioni',
    chooseDestination: 'Scegli dove salvare la nota',
    exportMarkdown: 'Esporta Markdown', exportMarkdownTo: 'Esporta Markdown…',
    downloadNote: 'Scarica la nota',
    shareNote: 'Condividi nota…', shareNoteDetail: 'Come testo e file Markdown',
    updateMarkdown: 'Aggiorna copia Markdown', updateMarkdownDetail: 'Scegli una nota e scaricala aggiornata',
    vaultFooter: (name) => `Vault: ${name}. Cartelle e modelli sono nelle Impostazioni.`,

    section: 'Esportazione', noteSection: 'Nota del libro',
    vaultFirst: 'Scegli prima la cartella del vault', folderNeeded: 'Serve una cartella',
    shareSheet: 'Apre il foglio di condivisione', needsCorrection: 'Un valore è da correggere',
    vaultFolder: 'Cartella del vault', notChosen: 'Non scelta',
    vaultHint: 'Il vault di Obsidian su questo dispositivo. Le cartelle di ogni esportazione sono al suo interno.',
    vaultUnreachable: 'Questa cartella non è raggiungibile. Sceglila di nuovo.',
    vaultUnavailable: 'Qui non si può scegliere una cartella vault. I modelli valgono comunque per le note che esporti.',
    vaultFailed: 'Questa cartella non si può usare. Non è stato modificato nulla.',
    notesFolder: 'Cartella delle note', notesHint: 'Lascia vuoto per usare la cartella del vault.',
    coversFolder: 'Cartella delle copertine', coversHint: 'Lascia vuoto per non esportare le copertine.',
    outsideVault: 'Scegli una cartella dentro il vault.',
    vaultFolders: 'Cartelle nel vault',
    noteTitleTemplate: 'Modello del titolo della nota', noteTemplate: 'Modello della nota',
    highlightTemplate: 'Modello dell’evidenziazione',
    highlightHint: 'Come è scritta ogni evidenziazione. Una modifica arriva alle note che hai già alla prossima esportazione.',
    mapSection: 'Mappa del libro',
    canvasFolder: 'Cartella dei canvas', canvasHint: 'Esporta mappa salva qui: la cartella è necessaria.',
    mapCoversHint: 'Lascia vuoto per una mappa senza copertina.',
    canvasTitleTemplate: 'Modello del titolo del canvas',
    quoteSection: 'Citazioni',
    quotesFolder: 'Cartella delle citazioni', quotesHint: 'Lascia vuoto per usare la cartella delle note.',
    quotesShared: 'Su iPhone, iPad e Android una citazione apre il foglio di condivisione.',
    quoteTitleTemplate: 'Modello del titolo della citazione', quoteTemplate: 'Modello della citazione',
    choose: 'Scegli', chooseFor: (field) => `Scegli: ${field}`,
    resetTemplates: 'Ripristina predefiniti', undoReset: 'Annulla ripristino',
    unreadable: 'Queste impostazioni non sono leggibili.',
    saveFailed: 'Impossibile salvare questa modifica. Riprova.',

    placeholders: 'Segnaposto', highlightPlaceholders: 'Segnaposto dell’evidenziazione',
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
      highlight: 'il passo evidenziato', quote: 'il passo evidenziato', note: 'la tua nota sul passo', chapter: 'il capitolo in cui si trova',
      highlight_id: 'l’identità dell’evidenziazione', created: 'la data in cui hai evidenziato',
      minima_link: 'l’indirizzo che apre minima all’evidenziazione',
    },
    listExample: 'authors e genres diventano un elenco quando sono l’intero valore di una proprietà. Aggiungi |link per trasformare un valore in link di Obsidian:',
    sectionExample: 'Le righe tra questi due segnaposto, ognuno da solo sulla sua riga, sono omesse quando la nota non c’è. Funziona così con ogni altro segnaposto:',

    noteSaved: 'Nota salvata.', noteUnchanged: 'La nota è già aggiornata.', noteCopied: 'È stata scaricata una copia della nota.',
    quoteSaved: 'Citazione salvata',
    mapSaved: 'Mappa salvata', mapUpdated: 'Mappa aggiornata', mapUnchanged: 'La mappa è già aggiornata',
    cardsAdded: (cards) => italianCards(cards, 'aggiunta', 'aggiunte'), cardsUpdated: (cards) => italianCards(cards, 'aggiornata', 'aggiornate'),
    cardsRemoved: (cards) => italianCards(cards, 'rimossa', 'rimosse'), cardsKept: (cards) => italianCards(cards, 'lasciata come l’hai modificata', 'lasciate come le hai modificate'),
    exportCancelled: 'Esportazione annullata. Non è stato scritto nulla.',
    writeDenied: 'minima non ha il permesso di scrivere quel file.', accessDenied: 'minima non ha il permesso di accedere a quel file.',
    writeUnavailable: 'Qui non è possibile scrivere in un file scelto da te.',
    vaultDenied: 'minima non può scrivere nella cartella del vault. Sceglila di nuovo nelle Impostazioni.',
    copyOffered: 'Puoi invece scaricare una copia.',
    downloadCopy: 'Scarica una copia', dismiss: 'Ignora',
    refused: {
      'managed-region-edited': 'La sezione delle evidenziazioni di questa nota è stata modificata. Sposta le tue modifiche fuori dalla sezione e riprova. La nota non è stata modificata.',
      'foreign-publication': 'Questa nota appartiene a un altro libro. La nota non è stata modificata.',
      'invalid-markers': 'In questa nota mancano i marcatori delle evidenziazioni o sono danneggiati. La nota non è stata modificata.',
      'invalid-encoding': 'Questa nota non è un testo UTF-8 valido. La nota non è stata modificata.',
      'too-large': 'Questa nota supera gli 8 MiB. La nota non è stata modificata.',
      'changed-since-selection': 'La nota è cambiata dopo che l’hai scelta. Esporta di nuovo. La nota non è stata modificata.',
      'invalid-selection': 'Questo file non si può usare per l’esportazione. Scegli un normale file Markdown.',
      'ambiguous-note': 'Due note risultano di questo libro. Tienine una ed esporta di nuovo.',
      'file-exists': 'Esiste già un file con questo nome. Scegli un altro nome. Il file non è stato modificato.',
      'ambiguous-map': 'Due mappe risultano di questo libro. Tienine una ed esporta di nuovo.',
      'invalid-map': 'minima non può aggiornare la mappa di questo libro. Spostala fuori dalla cartella dei canvas ed esporta di nuovo per crearne una nuova. La mappa non è stata modificata.',
      'map-changed': 'La mappa è cambiata durante l’esportazione. Esporta di nuovo. La mappa non è stata modificata.',
      'map-too-large': 'Questa mappa supera gli 8 MiB. La mappa non è stata modificata.',
    },
    fileSystemError: 'Impossibile esportare la nota per un errore del file system.',
    detailsUnreadable: 'Impossibile leggere i dettagli del libro. Esporta di nuovo.',

    placeholderOpen: 'Un segnaposto non è chiuso: manca }}.',
    placeholderUnknown: (name) => `Segnaposto sconosciuto: {{${name}}}.`,
    modifierUnknown: (name) => `Modificatore sconosciuto in {{${name}}}. Esiste solo |link.`,
    linkRefused: (name) => `{{${name}}} non accetta |link.`,
    notInFileName: (name) => `{{${name}}} non può far parte di un nome di file.`,
    titleOneLine: 'Il modello di un titolo deve stare su una sola riga.',
    highlightsAlone: '{{highlights}} deve stare da solo sulla sua riga, fuori dal frontmatter.',
    highlightsOnce: 'Il modello di una nota deve contenere {{highlights}} una sola volta.',
    highlightNeeded: 'Il modello di un’evidenziazione deve contenere {{highlight}}.',
    sectionAlone: (section) => `{{${section}}} deve stare da solo sulla sua riga.`,
    sectionNotClosed: (name) => `{{#${name}}} non è chiuso: manca {{/${name}}}.`,
    sectionNotOpen: (name) => `{{/${name}}} chiude una sezione che non è aperta.`,
    valueForbidden: 'Questo valore contiene caratteri che non si possono salvare.',
    valueTooLong: 'Questo valore è troppo lungo.', valueRefused: 'Questo valore non si può salvare.',
    folderInvalid: 'Inserisci una cartella dentro il vault, per esempio Libri/Note, oppure lascia vuoto.',
  },
};

export const exportStrings: ExportStrings = EXPORT_CATALOG[UI_LANGUAGE];
