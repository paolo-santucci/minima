/* SPDX-License-Identifier: MPL-2.0 */
/**
 * English and Italian entries for synchronization: the setup form and its disclosure, the status
 * surfaces, the Synchronized books list, the reviews' technical details and every fixed sentence
 * a closed error code maps to (bible §6.2, §6.6 to §6.8). It imports types only, so the
 * protocol modules can read it without a runtime dependency.
 */
import type { OutcomeReason } from './materialization-contract';
import type { StatusReason, SyncDisplayState } from './foreground-status';
import type { DisclosureCategories, SyncErrorCode } from './provider-session';
import { counter, UI_LANGUAGE, type UiLanguage } from '../ui-language';

export interface SyncStrings {
  /** One label per displayed state; `conflict` is the library catalog's `conflictMessage`. */
  state: Readonly<Record<Exclude<SyncDisplayState, 'conflict'>, string>>;
  /** The quiet lines of the library header and of the reader's top bar. */
  syncOff: string; syncing: string; notSyncedYet: string; synced: string;
  syncedWith(provider: string, ago: string): string;
  justNow: string;
  minutesAgo(minutes: number): string; hoursAgo(hours: number): string; daysAgo(days: number): string;
  statusUnavailable: string;
  /** What a tap on a sync line does, after its text in the accessible name. */
  showStatus: string;
  synchronizeNow: string;

  /** The sentence for each native error code. */
  errors: Readonly<Record<SyncErrorCode, string>>;
  /** An error code outside the closed set. */
  errorUnknown: string;
  requestFailed: string;
  /** Status sentences that differ from `errors`, or have no native code. */
  statusReasons: Readonly<Partial<Record<StatusReason, string>>>;
  statusReasonUnknown: string;
  cancelPending: string; cancelled: string;

  /** Status panel. */
  statusRegion: string;
  synchronizingChanges(changes: number): string;
  cancelSynchronization: string;
  retention: string;
  lastJournal(where: string, when: string | null): string;
  /** A provider kind outside the known ones. */
  provider: string;
  journalRow: string; contentRow: string; applicationRow: string;
  notApplied: string;
  journalConverged: string; journalIncomplete: string; journalNotAttempted: string;
  notVerified: string; notChecked: string;
  newReferencesVerified(objects: number): string;
  newReferencesIncomplete(objects: number): string;
  materialization: string; publication: string; entity: string;
  notEvaluated: string; resultUnavailable: string;

  /** Outcomes of an action on a synchronized book. */
  reasons: Readonly<Record<Exclude<OutcomeReason, 'removed'>, string>>;
  selectionInvalid: string;
  applied: string; upToDate: string;
  committedNotRefreshed: string; committedNotReleased: string;
  changesNotApplied: string;
  bookStateUnreadable: string;
  downloaded: string; redownloaded: string; evicted: string; copyVerified: string;
  actionIncomplete: string;
  annotationResolved: string;

  /** Synchronized books list. */
  books: string; booksIntro: string; refreshList: string; closeList: string; updatingList: string;
  listUnavailable: string; listPending: string; listUnreadable: string;
  conflictResolved: string; bookBusy: string; reviewOutdated: string; resolutionUnknown: string;
  version(number: number): string;
  reviewVersion: string;
  keepVersionQuestion: string; keepsLocalBytes: string; staysUndownloaded: string;
  reviewAnnotation: string;
  removeFromLibrary: string; verifyCopy: string;
  noBooks: string;
  bookRemoved: string; bookInConflict: string; bookPending: string; bookRemovedElsewhere: string; bookSynchronized: string;
  onDevice: string; notDownloaded: string; availabilityUnknown: string;

  /** Technical details of the reviews: a label, then an identifier or a timestamp. */
  technicalDetails: string;
  none: string; noneDeletion: string;
  detail: Readonly<Record<
    | 'version' | 'publication' | 'journalRevision' | 'locator' | 'operation' | 'declaredCreation' | 'parents'
    | 'bookHeads' | 'highlightHeads' | 'device' | 'position' | 'snapshotTime' | 'headOperations' | 'localPosition', string>>;
  provenance: string;

  /** Setup form. */
  setupRegion: string; setupIntro: string;
  connecting: string; reauthorizing: string; switching: string; switchPending: string;
  dropboxAppKey: string; webdavFolder: string; webdavAuthentication: string;
  basic: string; bearer: string;
  webdavUser: string; webdavPassword: string; webdavToken: string;
  disclosureTitle: string;
  /** The sentence around the destination, which is drawn between the two parts. */
  disclosureBefore: string; disclosureAfter: string;
  disclosureNoFolder: string;
  categories: Readonly<Record<DisclosureCategories[number], string>>;
  approveTitle: string; approveNote: string; confirmSwitch: string; keepSetup: string;
  connect: string; reauthorize: string; switchProvider: string; cancel: string;
}

const englishChanges = counter('en', 'change', 'changes');
const italianChanges = counter('it', 'modifica', 'modifiche');
const englishObjects = counter('en', 'object', 'objects');
const italianObjects = counter('it', 'oggetto', 'oggetti');
const englishDays = counter('en', 'day', 'days');
const italianDays = counter('it', 'giorno', 'giorni');

export const SYNC_CATALOG: Record<UiLanguage, SyncStrings> = {
  en: {
    state: {
      disabled: 'Synchronization disabled',
      authorizing: 'Authorizing the provider',
      idle: 'Ready to synchronize',
      pending: 'Pending changes',
      synchronizing: 'Synchronizing',
      offline: 'Provider unreachable',
      'needs authorization': 'Authorization required',
      error: 'Synchronization failed',
    },
    syncOff: 'Sync off', syncing: 'Syncing…', notSyncedYet: 'Not synced yet', synced: 'Synced',
    syncedWith: (provider, ago) => `Synced with ${provider} ${ago}`,
    justNow: 'just now',
    minutesAgo: (minutes) => `${minutes} min ago`,
    hoursAgo: (hours) => `${hours} h ago`,
    daysAgo: (days) => `${englishDays(days)} ago`,
    statusUnavailable: 'Sync status unavailable',
    showStatus: 'Show synchronization status',
    synchronizeNow: 'Synchronize now',

    errors: {
      'invalid-destination':
        'Enter the folder as an HTTPS address with no query, fragment, user name or password.',
      'invalid-credential': 'Enter a user name and password, or a bearer token, for this folder.',
      'invalid-app-key': 'Enter the Dropbox app key exactly as the app console shows it.',
      'invalid-request': 'The sync request was rejected before it was sent.',
      'caller-authorization-rejected':
        'The request carried credentials from the wrong layer and was refused.',
      'destination-mismatch': 'The saved folder no longer matches this request; reconnect the provider.',
      'stale-session': 'The provider session expired; reconnect to continue syncing.',
      unapproved: 'No folder is approved for sync yet; connect a provider first.',
      unverified: 'Provider setup is not verified yet; finish connecting the provider.',
      'verification-failed': 'Provider verification failed; reconnect the provider to retry.',
      inactive: 'The provider is disconnected; connect it before syncing.',
      'credential-absent': 'No credential is stored; reconnect the provider.',
      'secure-storage-unavailable': 'This system has no secure credential store; sync is disabled.',
      'secure-storage-denied':
        'Access to the secure credential store was denied; allow it and retry.',
      'secure-storage-error': 'The secure credential store reported a failure; retry the operation.',
      'reauthorization-required':
        'The provider rejected the stored credential; reconnect the provider.',
      'webdav-folder-unusable': 'The WebDAV folder is missing or not a collection; check the address.',
      'provider-request-failed': 'The provider request failed; check the connection and retry.',
      offline: 'The provider cannot be reached; check the connection and retry.',
      'journal-contention': 'The journal changed concurrently; retry the synchronization.',
      'authorization-in-progress':
        'Another authorization is already running; finish or cancel it first.',
      'authorization-denied': 'The authorization was denied; nothing was saved.',
      cancelled: 'The operation was cancelled; nothing was changed.',
      'timed-out': 'The provider did not answer in time; retry the operation.',
      'port-unavailable':
        'The local callback port is in use; close the other authorization and retry.',
      contention: 'Another settings change is in progress; retry in a moment.',
      'storage-error': 'The local settings store reported a failure; retry the operation.',
      'runtime-unavailable':
        'Synchronization is unavailable on this system; no provider request was sent.',
    },
    errorUnknown: 'The sync operation failed; retry in a moment.',
    requestFailed: 'The synchronization request failed.',
    statusReasons: {
      'setup-absent': 'No provider is set up yet; connect one to enable synchronization.',
      'consent-missing':
        'No destination consent is recorded; disconnect and reconnect the provider to approve what may be sent.',
      'preparation-missing':
        'Required book-file preparation is unavailable; synchronization stays disabled.',
      'runtime-unavailable':
        'Synchronization is unavailable in this runtime; no provider request was sent.',
      'invalid-credential':
        'The stored credential is not usable; reconnect the provider.',
      'capture-budget':
        'More changes are staged than one synchronization can send; run it again to continue.',
      'foreground-cancelled':
        'Synchronization was cancelled; staged changes remain for a later run.',
      offline:
        'The provider is unreachable; check the connection and retry, and offline reading remains available.',
      'journal-contention':
        'The remote journal changed during synchronization; review the conflict and retry.',
      'cloud-restarted':
        'This cloud has a different history from this device, for example because another device started it over. Choose what to keep in Settings → Synchronization → Cloud content.',
      cancelled: 'The previous synchronization was cancelled; local work remains available.',
    },
    statusReasonUnknown: 'The synchronization status is unavailable; retry the action.',
    cancelPending: 'Cancellation requested; the current operation will settle before synchronization stops.',
    cancelled: 'Synchronization ended cancelled; settled work is preserved and no later stage started.',

    statusRegion: 'Synchronization status',
    synchronizingChanges: (changes) => `Synchronizing ${englishChanges(changes)}.`,
    cancelSynchronization: 'Cancel synchronization',
    retention:
      'Local books, reading state and notes stay on this device, and edits made during a run remain staged for a later synchronization; remote content is outside this status.',
    lastJournal: (where, when) =>
      `Last journal synchronization for the current configuration: ${where}${when === null ? '' : `, ${when}`}. Journal synchronized; book files and reading state not verified.`,
    provider: 'Provider',
    journalRow: 'Journal', contentRow: 'Book files', applicationRow: 'Reading state',
    notApplied: 'Not applied',
    journalConverged: 'Synchronized (journal only)',
    journalIncomplete: 'Incomplete; run again to continue',
    journalNotAttempted: 'Not attempted',
    notVerified: 'Not verified', notChecked: 'Not checked',
    newReferencesVerified: (objects) => `New references verified only (${englishObjects(objects)})`,
    newReferencesIncomplete: (objects) => `New references not all verified (${objects} verified)`,
    materialization: 'Materialization', publication: 'Publication', entity: 'Entity',
    notEvaluated: 'Not evaluated',
    resultUnavailable: 'The result is unavailable. Synchronize again.',

    reasons: {
      'stale-revision': 'Library changed. Review again.',
      'local-divergence': 'Local changes differ. Review again.',
      'pending-capture': 'Some changes are not synchronized yet. Synchronize, then try again.',
      'reader-busy': 'Close the reader and start a fresh action.',
      contention: 'Storage is busy. Start a fresh action.',
      'annotation-conflict': 'A highlight has two versions. Choose one.',
      'stale-review': 'This review is out of date. Review again.',
      'invalid-selection': 'Choose a displayed value or its deletion. Review again.',
      'invalid-locator': 'This reading position cannot be opened.',
      'content-absent': 'Download this book before continuing.',
      'already-present': 'This book is already on this device.',
      'book-conflict': 'This book has two versions. Choose one.',
      'not-recoverable': 'No verified remote copy is recorded. Keep the local copy.',
      'evidence-stale': 'Remote-copy verification is out of date. Verify again.',
      'only-known-copy': 'This may be the only copy. Keep it on this device.',
      unavailable: 'This action is unavailable.',
      cancelled: 'Action cancelled. Nothing was committed.',
      offline: 'Connection unavailable. Start a fresh action when connected.',
      'unsupported-content': 'This publication is unsupported or protected.',
      'journal-limit': 'Journal capacity reached. Nothing was changed.',
    },
    selectionInvalid: 'This selection is invalid. Review again.',
    applied: 'Applied.', upToDate: 'Already up to date.',
    committedNotRefreshed: 'The action was committed, but the library could not refresh. Reread to continue.',
    committedNotReleased:
      'The action was committed, but the book could not be released. Restart minima if it stays busy.',
    changesNotApplied: 'Synchronized changes could not be applied on this device. Synchronize again to retry.',
    bookStateUnreadable: 'Could not read the current book state. Refresh and try again.',
    downloaded: 'Book downloaded to this device.',
    redownloaded: 'Book downloaded again on this device.',
    evicted: 'Downloaded copy removed from this device.',
    copyVerified: 'Remote copy verified.',
    actionIncomplete: 'The action did not complete. Review the catalog and start a fresh action.',
    annotationResolved: 'Annotation conflict resolved on this device.',

    books: 'Synchronized books',
    booksIntro:
      'The books as of the last synchronization. Where two versions differ you can choose one. Nothing is downloaded or removed until you confirm.',
    refreshList: 'Refresh list', closeList: 'Close list', updatingList: 'Updating the list…',
    listUnavailable: 'The list is not available on this device.',
    listPending: 'Local changes are pending. Refresh after synchronization.',
    listUnreadable: 'The list could not be read. Refresh to try again.',
    conflictResolved: 'Conflict resolved on this device.',
    bookBusy: 'Book is busy. Review again when available.',
    reviewOutdated: 'This review is out of date. Review the refreshed list.',
    resolutionUnknown: 'Could not confirm the resolution result. Refresh and review before retrying.',
    version: (number) => `Version ${number}`,
    reviewVersion: 'Review this version',
    keepVersionQuestion: 'Keep this version and resolve all displayed competing versions?',
    keepsLocalBytes: 'Local EPUB bytes will be kept.',
    staysUndownloaded: 'The book will remain undownloaded.',
    reviewAnnotation: 'Review annotation conflict',
    removeFromLibrary: 'Remove from synchronized library', verifyCopy: 'Verify remote copy',
    noBooks: 'No synchronized books.',
    bookRemoved: 'Removed from the library on all devices',
    bookInConflict: 'Two versions: choose one',
    bookPending: 'Changes waiting to synchronize',
    bookRemovedElsewhere: 'Removed on another device',
    bookSynchronized: 'Synchronized',
    onDevice: 'On this device', notDownloaded: 'Not downloaded', availabilityUnknown: 'Availability unknown',

    technicalDetails: 'Technical details',
    none: 'none', noneDeletion: 'none (deletion)',
    detail: {
      version: 'Version', publication: 'Publication', journalRevision: 'Journal revision',
      locator: 'Locator:', operation: 'Operation:', declaredCreation: 'Declared creation time:', parents: 'Causal parents:',
      bookHeads: 'Book heads:', highlightHeads: 'Highlight heads:',
      device: 'Device', position: 'Position', snapshotTime: 'Declared metadata, snapshot time:',
      headOperations: 'Head operations:', localPosition: 'Current local position:',
    },
    provenance:
      'Declared metadata: operation ID, declared creation time and causal parents; never orders, ranks or selects an alternative.',

    setupRegion: 'Synchronization settings',
    setupIntro: 'Approve one provider for this device. The native application keeps the credential; this page never stores it.',
    connecting: 'Connecting to the provider…', reauthorizing: 'Reauthorizing the provider…', switching: 'Switching the provider…',
    switchPending: 'The new destination needs your approval before the switch continues.',
    dropboxAppKey: 'Dropbox app key', webdavFolder: 'WebDAV folder', webdavAuthentication: 'WebDAV authentication',
    basic: 'Basic', bearer: 'Bearer',
    webdavUser: 'WebDAV user name', webdavPassword: 'WebDAV password', webdavToken: 'WebDAV bearer token',
    disclosureTitle: 'What the next synchronization may send',
    disclosureBefore: 'The next synchronization to', disclosureAfter: 'may send:',
    disclosureNoFolder: 'The next synchronization may send, once a valid folder is entered:',
    categories: {
      'library-metadata': 'Library metadata',
      'highlights-and-notes': 'Highlights and notes',
      'per-device-progress': 'Per-device reading progress',
      'referenced-epub-files': 'Referenced EPUB files',
      'book-covers': 'Cover images of your books',
    },
    approveTitle: 'Approve the new destination',
    approveNote: 'The former setup is disconnected first, and nothing is sent before you confirm.',
    confirmSwitch: 'Confirm switch', keepSetup: 'Keep current setup',
    connect: 'Connect', reauthorize: 'Reauthorize', switchProvider: 'Switch provider or destination', cancel: 'Cancel',
  },
  it: {
    state: {
      disabled: 'Sincronizzazione disattivata',
      authorizing: 'Autorizzazione del servizio in corso',
      idle: 'Pronto per sincronizzare',
      pending: 'Modifiche in attesa',
      synchronizing: 'Sincronizzazione in corso',
      offline: 'Servizio non raggiungibile',
      'needs authorization': 'Serve un’autorizzazione',
      error: 'Sincronizzazione non riuscita',
    },
    syncOff: 'Sync disattivata', syncing: 'Sincronizzazione…', notSyncedYet: 'Mai sincronizzato', synced: 'Sincronizzato',
    syncedWith: (provider, ago) => `Sincronizzato con ${provider} ${ago}`,
    justNow: 'proprio ora',
    minutesAgo: (minutes) => `${minutes} min fa`,
    hoursAgo: (hours) => `${hours} h fa`,
    daysAgo: (days) => `${italianDays(days)} fa`,
    statusUnavailable: 'Stato della sincronizzazione non disponibile',
    showStatus: 'Mostra lo stato della sincronizzazione',
    synchronizeNow: 'Sincronizza ora',

    errors: {
      'invalid-destination':
        'Inserisci la cartella come indirizzo HTTPS, senza query, frammento, nome utente o password.',
      'invalid-credential': 'Inserisci nome utente e password, oppure un token bearer, per questa cartella.',
      'invalid-app-key': 'Inserisci la chiave dell’app Dropbox esattamente come la mostra la console delle app.',
      'invalid-request': 'La richiesta di sincronizzazione è stata respinta prima dell’invio.',
      'caller-authorization-rejected':
        'La richiesta conteneva dati di accesso del livello sbagliato ed è stata respinta.',
      'destination-mismatch': 'La cartella salvata non corrisponde più a questa richiesta. Riconnetti il servizio.',
      'stale-session': 'La sessione del servizio è scaduta. Riconnettiti per continuare a sincronizzare.',
      unapproved: 'Nessuna cartella è ancora approvata per la sincronizzazione. Connetti prima un servizio.',
      unverified: 'La configurazione del servizio non è ancora verificata. Completa la connessione.',
      'verification-failed': 'La verifica del servizio non è riuscita. Riconnetti il servizio per riprovare.',
      inactive: 'Il servizio è disconnesso. Connettilo prima di sincronizzare.',
      'credential-absent': 'Non ci sono dati di accesso salvati. Riconnetti il servizio.',
      'secure-storage-unavailable': 'Questo sistema non ha un archivio sicuro per i dati di accesso. La sincronizzazione è disattivata.',
      'secure-storage-denied':
        'L’accesso all’archivio sicuro è stato negato. Consentilo e riprova.',
      'secure-storage-error': 'L’archivio sicuro ha segnalato un errore. Riprova.',
      'reauthorization-required':
        'Il servizio ha rifiutato i dati di accesso salvati. Riconnetti il servizio.',
      'webdav-folder-unusable': 'La cartella WebDAV non esiste o non è una raccolta. Controlla l’indirizzo.',
      'provider-request-failed': 'La richiesta al servizio non è riuscita. Controlla la connessione e riprova.',
      offline: 'Il servizio non è raggiungibile. Controlla la connessione e riprova.',
      'journal-contention': 'Il registro è cambiato nel frattempo. Sincronizza di nuovo.',
      'authorization-in-progress':
        'È già in corso un’altra autorizzazione. Prima completala o annullala.',
      'authorization-denied': 'L’autorizzazione è stata negata. Non è stato salvato nulla.',
      cancelled: 'L’operazione è stata annullata. Non è stato modificato nulla.',
      'timed-out': 'Il servizio non ha risposto in tempo. Riprova.',
      'port-unavailable':
        'La porta locale per la risposta è occupata. Chiudi l’altra autorizzazione e riprova.',
      contention: 'È in corso un’altra modifica delle impostazioni. Riprova tra poco.',
      'storage-error': 'L’archivio locale delle impostazioni ha segnalato un errore. Riprova.',
      'runtime-unavailable':
        'La sincronizzazione non è disponibile su questo sistema. Non è stata inviata nessuna richiesta al servizio.',
    },
    errorUnknown: 'La sincronizzazione non è riuscita. Riprova tra poco.',
    requestFailed: 'La richiesta di sincronizzazione non è riuscita.',
    statusReasons: {
      'setup-absent': 'Nessun servizio è ancora configurato. Connettine uno per attivare la sincronizzazione.',
      'consent-missing':
        'Manca il tuo consenso per la destinazione. Disconnetti e riconnetti il servizio per approvare che cosa può essere inviato.',
      'preparation-missing':
        'La preparazione dei file dei libri non è disponibile. La sincronizzazione resta disattivata.',
      'runtime-unavailable':
        'La sincronizzazione non è disponibile in questo ambiente. Non è stata inviata nessuna richiesta al servizio.',
      'invalid-credential':
        'I dati di accesso salvati non sono utilizzabili. Riconnetti il servizio.',
      'capture-budget':
        'Ci sono più modifiche di quante se ne possano inviare in una sincronizzazione. Sincronizza di nuovo per continuare.',
      'foreground-cancelled':
        'La sincronizzazione è stata annullata. Le modifiche restano in attesa della prossima.',
      offline:
        'Il servizio non è raggiungibile. Controlla la connessione e riprova. Puoi continuare a leggere offline.',
      'journal-contention':
        'Il registro remoto è cambiato durante la sincronizzazione. Esamina il conflitto e riprova.',
      'cloud-restarted':
        'Questo cloud ha una storia diversa da quella di questo dispositivo, per esempio perché un altro dispositivo ha ricominciato da capo. Scegli che cosa tenere in Impostazioni → Sincronizzazione → Contenuto del cloud.',
      cancelled: 'La sincronizzazione precedente è stata annullata. Il lavoro locale resta disponibile.',
    },
    statusReasonUnknown: 'Lo stato della sincronizzazione non è disponibile. Riprova.',
    cancelPending: 'Annullamento richiesto. L’operazione in corso finisce prima che la sincronizzazione si fermi.',
    cancelled: 'La sincronizzazione è stata annullata. Il lavoro già completato resta e non è iniziata nessun’altra fase.',

    statusRegion: 'Stato della sincronizzazione',
    synchronizingChanges: (changes) => `Sincronizzazione di ${italianChanges(changes)} in corso.`,
    cancelSynchronization: 'Annulla sincronizzazione',
    retention:
      'I libri locali, lo stato di lettura e le note restano su questo dispositivo. Le modifiche fatte durante una sincronizzazione restano in attesa della successiva. Questo stato non riguarda i contenuti remoti.',
    lastJournal: (where, when) =>
      `Ultima sincronizzazione del registro per la configurazione attuale: ${where}${when === null ? '' : `, ${when}`}. Registro sincronizzato; file dei libri e stato di lettura non verificati.`,
    provider: 'Servizio',
    journalRow: 'Registro', contentRow: 'File dei libri', applicationRow: 'Stato di lettura',
    notApplied: 'Non applicato',
    journalConverged: 'Sincronizzato (solo il registro)',
    journalIncomplete: 'Incompleto: sincronizza di nuovo per continuare',
    journalNotAttempted: 'Non tentato',
    notVerified: 'Non verificato', notChecked: 'Non controllato',
    newReferencesVerified: (objects) => `Verificati solo i nuovi riferimenti (${italianObjects(objects)})`,
    newReferencesIncomplete: (objects) => `Nuovi riferimenti non tutti verificati (verificati: ${objects})`,
    materialization: 'Applicazione su questo dispositivo', publication: 'Pubblicazione', entity: 'Elemento',
    notEvaluated: 'Non valutata',
    resultUnavailable: 'Il risultato non è disponibile. Sincronizza di nuovo.',

    reasons: {
      'stale-revision': 'La libreria è cambiata. Ripeti la revisione.',
      'local-divergence': 'Le modifiche locali sono diverse. Ripeti la revisione.',
      'pending-capture': 'Alcune modifiche non sono ancora sincronizzate. Sincronizza, poi riprova.',
      'reader-busy': 'Chiudi il libro aperto e ripeti l’azione.',
      contention: 'L’archivio è occupato. Ripeti l’azione.',
      'annotation-conflict': 'Un’evidenziazione ha due versioni. Scegline una.',
      'stale-review': 'Questa revisione non è aggiornata. Ripeti la revisione.',
      'invalid-selection': 'Scegli uno dei valori mostrati o la sua eliminazione. Ripeti la revisione.',
      'invalid-locator': 'Questa posizione di lettura non si può aprire.',
      'content-absent': 'Scarica questo libro prima di continuare.',
      'already-present': 'Questo libro è già su questo dispositivo.',
      'book-conflict': 'Questo libro ha due versioni. Scegline una.',
      'not-recoverable': 'Non risulta nessuna copia remota verificata. Conserva la copia locale.',
      'evidence-stale': 'La verifica della copia remota non è aggiornata. Ripeti la verifica.',
      'only-known-copy': 'Questa potrebbe essere l’unica copia. Conservala su questo dispositivo.',
      unavailable: 'Questa azione non è disponibile.',
      cancelled: 'Azione annullata. Non è stato salvato nulla.',
      offline: 'Connessione assente. Ripeti l’azione quando torni online.',
      'unsupported-content': 'Questa pubblicazione è protetta o non è supportata.',
      'journal-limit': 'Il registro ha raggiunto la capacità massima. Non è stato modificato nulla.',
    },
    selectionInvalid: 'Questa scelta non è valida. Ripeti la revisione.',
    applied: 'Applicato.', upToDate: 'Già aggiornato.',
    committedNotRefreshed: 'L’azione è stata completata, ma non è stato possibile aggiornare la libreria. Aggiorna l’elenco per continuare.',
    committedNotReleased:
      'L’azione è stata completata, ma non è stato possibile liberare il libro. Riavvia minima se resta occupato.',
    changesNotApplied: 'Non è stato possibile applicare le modifiche sincronizzate su questo dispositivo. Sincronizza di nuovo per riprovare.',
    bookStateUnreadable: 'Impossibile leggere lo stato attuale del libro. Aggiorna e riprova.',
    downloaded: 'Libro scaricato su questo dispositivo.',
    redownloaded: 'Libro scaricato di nuovo su questo dispositivo.',
    evicted: 'Copia scaricata rimossa da questo dispositivo.',
    copyVerified: 'Copia remota verificata.',
    actionIncomplete: 'L’azione non è stata completata. Controlla l’elenco e ripeti l’azione.',
    annotationResolved: 'Conflitto dell’evidenziazione risolto su questo dispositivo.',

    books: 'Libri sincronizzati',
    booksIntro:
      'I libri come risultano dall’ultima sincronizzazione. Dove due versioni sono diverse puoi sceglierne una. Nulla viene scaricato o rimosso finché non confermi.',
    refreshList: 'Aggiorna elenco', closeList: 'Chiudi elenco', updatingList: 'Aggiornamento dell’elenco…',
    listUnavailable: 'L’elenco non è disponibile su questo dispositivo.',
    listPending: 'Ci sono modifiche locali in attesa. Aggiorna dopo la sincronizzazione.',
    listUnreadable: 'Impossibile leggere l’elenco. Aggiorna per riprovare.',
    conflictResolved: 'Conflitto risolto su questo dispositivo.',
    bookBusy: 'Il libro è occupato. Ripeti la revisione quando è disponibile.',
    reviewOutdated: 'Questa revisione non è aggiornata. Controlla l’elenco aggiornato.',
    resolutionUnknown: 'Impossibile confermare l’esito della scelta. Aggiorna e controlla prima di riprovare.',
    version: (number) => `Versione ${number}`,
    reviewVersion: 'Esamina questa versione',
    keepVersionQuestion: 'Mantenere questa versione e risolvere tutte le versioni in conflitto mostrate?',
    keepsLocalBytes: 'Il file EPUB locale viene conservato.',
    staysUndownloaded: 'Il libro resta non scaricato.',
    reviewAnnotation: 'Esamina il conflitto dell’evidenziazione',
    removeFromLibrary: 'Rimuovi dalla libreria sincronizzata', verifyCopy: 'Verifica la copia remota',
    noBooks: 'Nessun libro sincronizzato.',
    bookRemoved: 'Rimosso dalla libreria su tutti i dispositivi',
    bookInConflict: 'Due versioni: scegline una',
    bookPending: 'Modifiche in attesa di sincronizzazione',
    bookRemovedElsewhere: 'Rimosso su un altro dispositivo',
    bookSynchronized: 'Sincronizzato',
    onDevice: 'Su questo dispositivo', notDownloaded: 'Non scaricato', availabilityUnknown: 'Disponibilità sconosciuta',

    technicalDetails: 'Dettagli tecnici',
    none: 'nessuno', noneDeletion: 'nessuna (eliminazione)',
    detail: {
      version: 'Versione', publication: 'Pubblicazione', journalRevision: 'Revisione del registro',
      locator: 'Localizzatore:', operation: 'Operazione:', declaredCreation: 'Data di creazione dichiarata:', parents: 'Origini causali:',
      bookHeads: 'Versioni correnti del libro:', highlightHeads: 'Versioni correnti dell’evidenziazione:',
      device: 'Dispositivo', position: 'Posizione', snapshotTime: 'Metadati dichiarati, data dell’istantanea:',
      headOperations: 'Operazioni correnti:', localPosition: 'Posizione locale attuale:',
    },
    provenance:
      'Metadati dichiarati: ID dell’operazione, data di creazione dichiarata e origini causali. Non ordinano, classificano o scelgono mai un’alternativa.',

    setupRegion: 'Impostazioni di sincronizzazione',
    setupIntro: 'Approva un servizio per questo dispositivo. I dati di accesso li conserva l’app nativa; questa pagina non li salva mai.',
    connecting: 'Connessione al servizio in corso…', reauthorizing: 'Nuova autorizzazione del servizio in corso…', switching: 'Cambio del servizio in corso…',
    switchPending: 'La nuova destinazione richiede la tua approvazione prima di procedere con il cambio.',
    dropboxAppKey: 'Chiave dell’app Dropbox', webdavFolder: 'Cartella WebDAV', webdavAuthentication: 'Autenticazione WebDAV',
    basic: 'Basic', bearer: 'Bearer',
    webdavUser: 'Nome utente WebDAV', webdavPassword: 'Password WebDAV', webdavToken: 'Token bearer WebDAV',
    disclosureTitle: 'Che cosa può inviare la prossima sincronizzazione',
    disclosureBefore: 'La prossima sincronizzazione verso', disclosureAfter: 'può inviare:',
    disclosureNoFolder: 'Quando avrai inserito una cartella valida, la prossima sincronizzazione può inviare:',
    categories: {
      'library-metadata': 'I metadati della libreria',
      'highlights-and-notes': 'Le evidenziazioni e le note',
      'per-device-progress': 'I progressi di lettura di ogni dispositivo',
      'referenced-epub-files': 'I file EPUB collegati',
      'book-covers': 'Le copertine dei tuoi libri',
    },
    approveTitle: 'Approva la nuova destinazione',
    approveNote: 'La configurazione precedente viene prima disconnessa e nulla viene inviato finché non confermi.',
    confirmSwitch: 'Conferma il cambio', keepSetup: 'Mantieni la configurazione attuale',
    connect: 'Connetti', reauthorize: 'Autorizza di nuovo', switchProvider: 'Cambia servizio o destinazione', cancel: 'Annulla',
  },
};

export const syncStrings: SyncStrings = SYNC_CATALOG[UI_LANGUAGE];
