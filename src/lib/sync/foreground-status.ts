/* SPDX-License-Identifier: MPL-2.0 */
import type { ProviderKind, Verification } from './provider-session';
import { APPLIED_MESSAGE, DEFERRED_REASONS, REASON_MESSAGES, REFUSED_REASONS, UNCHANGED_MESSAGE, type MaterializationReport, type OutcomeReason } from './materialization-contract';
import { messageFor } from './settings';
import type { CataloguePhase } from './catalogue-run';
import type { DiscoveryStage } from './discovery-cycle';
import { strings, type LibraryStrings } from '../strings';

/**
 * The nine states the library may display (`FR-14`). The array is the single
 * source of the compile-time union and the runtime membership used to reject an
 * unknown state; there is deliberately no tenth state for cancellation.
 */
export const SYNC_DISPLAY_STATES = [
  'disabled',
  'authorizing',
  'idle',
  'pending',
  'synchronizing',
  'offline',
  'needs authorization',
  'conflict',
  'error',
] as const;

/** One displayed synchronization state. */
export type SyncDisplayState = (typeof SYNC_DISPLAY_STATES)[number];

/** One visible label per displayed state: the sync panel and the library header line. */
export const FOREGROUND_STATE_LABELS: Record<SyncDisplayState, string> = {
  disabled: 'Synchronization disabled',
  authorizing: 'Authorizing the provider',
  idle: 'Ready to synchronize',
  pending: 'Pending changes',
  synchronizing: 'Synchronizing',
  offline: 'Provider unreachable',
  'needs authorization': 'Authorization required',
  conflict: 'Remote journal conflict; review required',
  error: 'Synchronization failed',
};

/**
 * Closed vocabulary of foreground reasons. It repeats the native `SyncErrorCode`
 * entries because this module must stay free of a runtime `provider-session`
 * import, and adds the foreground-only and eligibility reasons. The test suite
 * asserts that every native code is present, so the two lists cannot drift.
 */
export const STATUS_REASONS = [
  'invalid-destination',
  'invalid-credential',
  'invalid-app-key',
  'invalid-request',
  'caller-authorization-rejected',
  'destination-mismatch',
  'stale-session',
  'unapproved',
  'unverified',
  'verification-failed',
  'inactive',
  'credential-absent',
  'secure-storage-unavailable',
  'secure-storage-denied',
  'secure-storage-error',
  'reauthorization-required',
  'webdav-folder-unusable',
  'provider-request-failed',
  'authorization-in-progress',
  'authorization-denied',
  'cancelled',
  'timed-out',
  'port-unavailable',
  'contention',
  'storage-error',
  'offline',
  'journal-contention',
  'runtime-unavailable',
  'library-too-large',
  'range-unsupported',
  'revision-changed',
  'remote-file-gone',
  'invalid-remote-path',
  'capture-budget',
  'foreground-cancelled',
  'setup-absent',
  'consent-missing',
  'preparation-missing',
] as const;

/** One fixed foreground reason, never raw provider, storage or authorization text. */
export type StatusReason = (typeof STATUS_REASONS)[number];

/** Reasons that keep the foreground action disabled, guaranteed members of the closed vocabulary. */
export type DisabledReason = Extract<
  StatusReason,
  | 'runtime-unavailable'
  | 'secure-storage-unavailable'
  | 'setup-absent'
  | 'inactive'
  | 'unverified'
  | 'verification-failed'
  | 'consent-missing'
  | 'preparation-missing'
>;

/** Provider fields the status needs; a retained inactive row is never "connected". */
export interface ForegroundProviderView {
  readonly kind: ProviderKind;
  readonly destination: string;
  readonly active: boolean;
  readonly verification: Verification;
  readonly credentialPresent: boolean;
}

/** Journal result of the run being observed. */
export type JournalOutcome = 'not-attempted' | 'converged' | 'incomplete';

/**
 * Content availability, scoped to the immutable objects newly referenced by the
 * merged journal (`FR-10`, `FR-19`). `not-checked` and a zero-object
 * `new-references-only` result never imply that all remote content is present.
 */
export type ContentOutcome =
  | { readonly status: 'not-checked' }
  | {
      readonly status: 'prepared' | 'incomplete';
      readonly verifiedObjects: number;
      readonly scope: 'new-references-only';
    };

/** Terminal result of one foreground run. */
export type ForegroundTerminal = 'reconciled' | 'deferred' | 'cancelled' | 'failed' | 'stale';

/**
 * Presentation view of a terminal run. It mirrors the fields of the application
 * `ForegroundOutcome` contract that the status consumes; the owner may pass a
 * larger structurally compatible value.
 */
export interface ForegroundOutcomeView {
  readonly terminal: ForegroundTerminal;
  readonly journal: JournalOutcome;
  readonly content: ContentOutcome;
  readonly application: 'not-applied';
  readonly reason: StatusReason | null;
  /** Additive M4 report; absence means materialization was not evaluated. */
  readonly materialization?: MaterializationReport;
}

/** Scope of a completion, structurally mirroring the native scope contract. */
export interface JournalScope {
  readonly configurationId: string;
  readonly kind: ProviderKind;
  readonly destination: string;
}

/** Historical journal completion, mirroring the native `JournalSuccess` contract. */
export interface JournalSuccessView {
  readonly scope: JournalScope;
  readonly completedAt: string;
}

/** Observed phase of the application-owned run. Absence of a run means idle. */
export type ForegroundRunView =
  | { readonly phase: 'admitted'; readonly cancelRequested: boolean }
  | { readonly phase: 'finished'; readonly outcome: ForegroundOutcomeView };

/**
 * Everything the status derives from in one snapshot. It intentionally contains
 * no book-opening activity flag (`FR-21`), timer or automatic-start side effect.
 */
export interface ForegroundStatusSnapshot {
  readonly runtime: 'supported' | 'unsupported';
  readonly secureStorage: 'available' | 'unavailable';
  readonly provider: ForegroundProviderView | null;
  readonly consent: 'recorded' | 'missing';
  readonly preparation: 'composed' | 'missing';
  readonly authorizing?: boolean;
  readonly run?: ForegroundRunView | null;
  readonly pending?: boolean;
  readonly currentScope?: JournalScope | null;
  readonly lastSuccess?: JournalSuccessView | null;
}

/** Cancellation detail attached to an existing state, never a state of its own. */
export type ForegroundDetail = 'cancel-pending' | 'cancelled';

/** What the library renders for one snapshot. */
export interface ForegroundStatusView {
  readonly state: SyncDisplayState;
  readonly reason: StatusReason | null;
  readonly detail: ForegroundDetail | null;
  /** Historical completion for the current configuration, or null. */
  readonly lastSuccess: string | null;
}

/** One labelled row of the three separate outcomes (`FR-19`). */
export interface OutcomeRow {
  readonly outcome: 'journal' | 'content' | 'application';
  readonly label: string;
  readonly value: string;
}

/** Row status in the additive M4 materialization region. */
export type MaterializationStatus =
  | 'not-evaluated'
  | 'applied'
  | 'unchanged'
  | 'deferred'
  | 'refused'
  | 'error';

/** One independent publication, entity or summary row in the M4 region. */
export interface MaterializationRow {
  readonly row: 'summary' | 'publication' | 'entity';
  readonly status: MaterializationStatus;
  readonly bookId: string | null;
  readonly entityKey: string | null;
  readonly revision: number | null;
  readonly reason: OutcomeReason | null;
  readonly label: string;
  readonly value: string;
}

/** One labelled row about the sync folder, separate from the three outcomes (`FR-04`). */
export interface FolderRow {
  readonly label: string;
  readonly value: string;
}

/** A listing that reached a bound is a lasting state, shown as a Banner (bible §6.8). */
export interface ListingRow extends FolderRow {
  readonly presentation: 'row' | 'banner';
}

/** M3 outcome rows and additive M4 materialization rows, kept separate. */
export interface ForegroundResultView {
  readonly outcomes: readonly OutcomeRow[];
  readonly materialization: readonly MaterializationRow[];
}

/** Fixed copy when the foreground outcome carries no materialization report. */
export const MATERIALIZATION_NOT_EVALUATED = 'Not evaluated';

/** Sanitized copy for an unknown or malformed materialization result. */
export const MATERIALIZATION_ERROR_MESSAGE =
  'The materialization result is unavailable; run the action again.';

/**
 * Local retention copy (`FR-18`). It claims only that local data stays on the
 * device and that edits made during a run remain staged; it never claims those
 * edits are unchanged and never claims remote content was verified.
 */
export const LOCAL_RETENTION_COPY =
  'Local books, reading state and notes stay on this device, and edits made during a run remain staged for a later synchronization; remote content is outside this status.';

/** Sentence used when a reason is outside the closed vocabulary. */
const GENERIC_STATUS_MESSAGE = 'The synchronization status is unavailable; retry the action.';

/**
 * Foreground-specific copy. Native codes that are not listed here reuse the
 * sanitized sentence from the settings dictionary, so the two surfaces cannot
 * disagree about the same native failure. `cancelled` is overridden because the
 * settings sentence says "nothing was changed", which the status must not claim.
 */
const LOCAL_MESSAGES: Partial<Record<StatusReason, string>> = {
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
  cancelled: 'The previous synchronization was cancelled; local work remains available.',
};

const KNOWN_REASONS: ReadonlySet<string> = new Set(STATUS_REASONS);

const TERMINALS: ReadonlySet<string> = new Set<ForegroundTerminal>([
  'reconciled',
  'deferred',
  'cancelled',
  'failed',
  'stale',
]);

/**
 * Failure reasons that are not generic errors. The spec maps a missing or
 * rejected credential to `needs authorization` and unavailable secure storage to
 * the explicit disabled reason; a secure-storage denial or backend failure stays
 * an error because it is neither a credential prompt nor a capability absence.
 */
const FAILURE_STATES: Partial<Record<StatusReason, SyncDisplayState>> = {
  offline: 'offline',
  'journal-contention': 'conflict',
  'credential-absent': 'needs authorization',
  'reauthorization-required': 'needs authorization',
  'invalid-credential': 'needs authorization',
  'secure-storage-unavailable': 'disabled',
};

/**
 * Returns the fixed, actionable sentence for a foreground reason.
 *
 * Any value outside the closed vocabulary — including a sentinel injected by a
 * provider, storage or note field — returns the same generic sentence, so raw
 * text never reaches a surface. `null` means no reason is displayed.
 */
export function foregroundReasonMessage(reason: string | null | undefined): string | null {
  if (reason === null || reason === undefined) return null;
  if (!isStatusReason(reason)) return GENERIC_STATUS_MESSAGE;
  return LOCAL_MESSAGES[reason] ?? messageFor(reason);
}

/** Returns the fixed sentence for cancellation detail, or null when absent. */
export function foregroundDetailMessage(detail: ForegroundDetail | null | undefined): string | null {
  if (detail === 'cancel-pending') {
    return 'Cancellation requested; the current operation will settle before synchronization stops.';
  }
  if (detail === 'cancelled') {
    return 'Synchronization ended cancelled; settled work is preserved and no later stage started.';
  }
  return null;
}

/**
 * Derives exactly one display state from an eligibility and run snapshot.
 *
 * Precedence: runtime and secure storage first, then an authorization flow, then
 * provider eligibility (failed before inactive before unverified), credential,
 * consent and preparation, and only then run activity. An unknown or
 * inconsistent outcome maps to `error`; a cancellation only adds a detail to
 * `pending` or `idle`.
 */
export function mapForegroundStatus(snapshot: ForegroundStatusSnapshot): ForegroundStatusView {
  return {
    ...stateOf(snapshot),
    lastSuccess: formatLastSuccess(snapshot.lastSuccess ?? null, snapshot.currentScope ?? null),
  };
}

function stateOf(
  snapshot: ForegroundStatusSnapshot,
): Pick<ForegroundStatusView, 'state' | 'reason' | 'detail'> {
  if (snapshot.runtime !== 'supported') return view('disabled', 'runtime-unavailable');
  if (snapshot.secureStorage !== 'available') {
    return view('disabled', 'secure-storage-unavailable');
  }
  if (snapshot.authorizing === true) return view('authorizing', null);

  const provider = snapshot.provider;
  if (provider === null) return view('disabled', 'setup-absent');
  if (provider.verification === 'failed') return view('disabled', 'verification-failed');
  if (!provider.active) return view('disabled', 'inactive');
  if (provider.verification !== 'verified') return view('disabled', 'unverified');
  if (!provider.credentialPresent) return view('needs authorization', 'credential-absent');
  if (snapshot.consent !== 'recorded') return view('disabled', 'consent-missing');
  if (snapshot.preparation !== 'composed') return view('disabled', 'preparation-missing');

  return runState(snapshot);
}

function runState(
  snapshot: ForegroundStatusSnapshot,
): Pick<ForegroundStatusView, 'state' | 'reason' | 'detail'> {
  const run = snapshot.run ?? null;
  if (run === null) {
    return snapshot.pending === true ? view('pending', null) : view('idle', null);
  }
  if (run.phase === 'admitted') {
    return view('synchronizing', null, run.cancelRequested ? 'cancel-pending' : null);
  }
  if (run.phase !== 'finished' || !isForegroundTerminal(run.outcome?.terminal)) {
    return view('error', 'provider-request-failed');
  }

  const outcome = run.outcome;
  switch (outcome.terminal) {
    case 'reconciled':
      // Only a converged journal may look settled; a reconciled terminal without
      // convergence is an internal contradiction, not a success claim. Later
      // edits that arrived after capture keep the state pending while the
      // completed journal remains the historical success.
      if (outcome.journal !== 'converged') return view('error', 'provider-request-failed');
      return view(snapshot.pending === true ? 'pending' : 'idle', null);
    case 'deferred':
      return view('pending', outcome.reason === 'capture-budget' ? 'capture-budget' : null);
    case 'cancelled':
      return view(
        snapshot.pending === true ? 'pending' : 'idle',
        'foreground-cancelled',
        'cancelled',
      );
    case 'failed': {
      const reason = isStatusReason(outcome.reason) ? outcome.reason : null;
      const state = reason === null ? undefined : FAILURE_STATES[reason];
      return state === undefined
        ? view('error', reason ?? 'provider-request-failed')
        : view(state, reason);
    }
    case 'stale':
      return view('error', 'stale-session');
  }
}

function view(
  state: SyncDisplayState,
  reason: StatusReason | null,
  detail: ForegroundDetail | null = null,
): Pick<ForegroundStatusView, 'state' | 'reason' | 'detail'> {
  return { state, reason, detail };
}

function isForegroundTerminal(value: unknown): value is ForegroundTerminal {
  return typeof value === 'string' && TERMINALS.has(value);
}

function isStatusReason(value: unknown): value is StatusReason {
  return typeof value === 'string' && KNOWN_REASONS.has(value);
}

/**
 * Formats the three outcomes as three separately labelled rows. Reader-state
 * application is always "Not applied" in this composition, regardless of the
 * input, and content availability is never widened beyond new references.
 */
export function formatOutcome(outcome: ForegroundOutcomeView): readonly OutcomeRow[] {
  return [
    { outcome: 'journal', label: 'Journal', value: journalValue(outcome?.journal) },
    { outcome: 'content', label: 'Book files', value: contentValue(outcome?.content) },
    { outcome: 'application', label: 'Reading state', value: 'Not applied' },
  ];
}

/** The listing row, or null when this run listed nothing. Never carries a path or provider text. */
export function formatListing(
  discovery: DiscoveryStage | undefined,
  copy: LibraryStrings = strings,
): ListingRow | null {
  if (discovery === undefined) return null;
  const bound =
    discovery.kind === 'not-listed'
      ? discovery.code === 'library-too-large'
      : discovery.report.status === 'bound-reached' || discovery.report.notice === 'library-too-large';
  if (bound) return { label: copy.listingLabel, value: copy.listingTooLarge, presentation: 'banner' };
  let value: string;
  if (discovery.kind === 'not-listed') {
    value = discovery.code === 'offline' ? copy.listingOffline : copy.listingFailed;
  } else {
    value = discovery.report.status === 'complete' ? copy.listingListed : copy.listingIncomplete;
  }
  return { label: copy.listingLabel, value, presentation: 'row' };
}

/** The reading row, drawn only while titles and covers are being read. */
export function formatReading(
  phase: CataloguePhase,
  copy: LibraryStrings = strings,
): FolderRow | null {
  if (phase.kind === 'idle') return null;
  return { label: copy.readingLabel, value: copy.readingProgress(phase.recorded, phase.total) };
}

function journalValue(journal: unknown): string {
  switch (journal) {
    case 'converged':
      return 'Synchronized (journal only)';
    case 'incomplete':
      return 'Incomplete; run again to continue';
    case 'not-attempted':
      return 'Not attempted';
    default:
      return 'Not verified';
  }
}

function contentValue(content: unknown): string {
  if (typeof content !== 'object' || content === null) return 'Not verified';
  const candidate = content as { status?: unknown; verifiedObjects?: unknown };
  if (candidate.status === 'not-checked') return 'Not checked';
  if (candidate.status !== 'prepared' && candidate.status !== 'incomplete') {
    return 'Not verified';
  }
  const verified = candidate.verifiedObjects;
  if (typeof verified !== 'number' || !Number.isSafeInteger(verified) || verified < 0) {
    return 'Not verified';
  }
  return candidate.status === 'prepared'
    ? `New references verified only (${verified} ${verified === 1 ? 'object' : 'objects'})`
    : `New references not all verified (${verified} verified)`;
}

/**
 * Formats the optional additive M4 materialization report as independent
 * publication and entity rows. Each row is derived only from its own reported
 * outcome, never from journal convergence, content availability or a transfer;
 * an absent report is displayed as not evaluated. Unknown outcomes or reasons
 * and malformed structures become fixed sanitized error rows.
 */
export function formatMaterialization(
  materialization: MaterializationReport | null | undefined,
): readonly MaterializationRow[] {
  if (materialization === undefined || materialization === null) {
    return [summaryRow('not-evaluated', MATERIALIZATION_NOT_EVALUATED)];
  }
  if (
    !isRecord(materialization) ||
    !isRevision(materialization.reviewedRevision) ||
    !Array.isArray(materialization.publications)
  ) {
    return [summaryRow('error', MATERIALIZATION_ERROR_MESSAGE)];
  }
  const rows: MaterializationRow[] = [];
  for (const publication of materialization.publications) {
    rows.push(...publicationRows(publication));
  }
  return rows;
}

/**
 * Composes the unchanged M3 three-row outcome with the additive M4 region. The
 * M3 `application` row remains `Not applied` even when the journal converged or
 * a materialization report applied changes.
 */
export function formatForegroundResult(outcome: ForegroundOutcomeView): ForegroundResultView {
  return {
    outcomes: formatOutcome(outcome),
    materialization: formatMaterialization(outcome?.materialization),
  };
}

function summaryRow(
  status: 'not-evaluated' | 'error',
  value: string,
): MaterializationRow {
  return {
    row: 'summary',
    status,
    bookId: null,
    entityKey: null,
    revision: null,
    reason: null,
    label: 'Materialization',
    value,
  };
}

function errorRow(
  row: 'publication' | 'entity',
  bookId: string | null,
): MaterializationRow {
  return {
    row,
    status: 'error',
    bookId,
    entityKey: null,
    revision: null,
    reason: null,
    label: row === 'publication' ? 'Publication' : 'Entity',
    value: MATERIALIZATION_ERROR_MESSAGE,
  };
}

function publicationRows(value: unknown): readonly MaterializationRow[] {
  if (!isRecord(value)) return [errorRow('publication', null)];
  const bookId = value.bookId;
  if (typeof bookId !== 'string' || !BOOK_FINGERPRINT.test(bookId)) {
    return [errorRow('publication', null)];
  }
  const entities = value.entities;
  if (!Array.isArray(entities)) return [errorRow('publication', bookId)];

  const outcome = outcomeFields(value.outcome);
  const rows: MaterializationRow[] = [
    {
      row: 'publication',
      status: outcome.status,
      bookId,
      entityKey: null,
      revision: outcome.revision,
      reason: outcome.reason,
      label: 'Publication',
      value: outcome.value,
    },
  ];
  for (const entity of entities) {
    rows.push(entityRow(entity, bookId));
  }
  return rows;
}

function entityRow(value: unknown, bookId: string): MaterializationRow {
  if (!isRecord(value)) return errorRow('entity', bookId);
  const rawKey = value.entityKey;
  if (
    typeof rawKey !== 'string' ||
    rawKey.length === 0 ||
    rawKey.length > MAX_ENTITY_KEY_LENGTH
  ) {
    return errorRow('entity', bookId);
  }
  // Identifiers are data, never rendered copy; suppress any that are not the
  // canonical publication-scoped safe form so untrusted text cannot leak.
  const entityKey =
    SAFE_ENTITY_KEY.test(rawKey) && rawKey.startsWith(`${bookId}/`) ? rawKey : null;
  const outcome = outcomeFields(value.outcome);
  return {
    row: 'entity',
    status: outcome.status,
    bookId,
    entityKey,
    revision: outcome.revision,
    reason: outcome.reason,
    label: 'Entity',
    value: outcome.value,
  };
}

interface OutcomeFields {
  readonly status: MaterializationStatus;
  readonly revision: number | null;
  readonly reason: OutcomeReason | null;
  readonly value: string;
}

function outcomeFields(value: unknown): OutcomeFields {
  if (!isRecord(value)) return outcomeError();
  if (value.kind === 'applied' || value.kind === 'unchanged') {
    if (!isRevision(value.revision)) return outcomeError();
    return {
      status: value.kind,
      revision: value.revision,
      reason: null,
      value: value.kind === 'applied' ? APPLIED_MESSAGE : UNCHANGED_MESSAGE,
    };
  }
  if (value.kind === 'deferred') {
    const reason = knownDeferredReason(value.reason);
    if (reason === null) return outcomeError();
    return {
      status: 'deferred',
      revision: null,
      reason,
      value: REASON_MESSAGES[reason],
    };
  }
  if (value.kind === 'refused') {
    const reason = knownRefusedReason(value.reason);
    if (reason === null) return outcomeError();
    return {
      status: 'refused',
      revision: null,
      reason,
      value: REASON_MESSAGES[reason],
    };
  }
  return outcomeError();
}

function outcomeError(): OutcomeFields {
  return {
    status: 'error',
    revision: null,
    reason: null,
    value: MATERIALIZATION_ERROR_MESSAGE,
  };
}

function knownDeferredReason(value: unknown): OutcomeReason | null {
  if (typeof value !== 'string') return null;
  const found = DEFERRED_REASONS.find(reason => reason === value);
  return found ?? null;
}

function knownRefusedReason(value: unknown): OutcomeReason | null {
  if (typeof value !== 'string') return null;
  const found = REFUSED_REASONS.find(reason => reason === value);
  return found ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

const BOOK_FINGERPRINT = /^[a-f0-9]{64}$/;
const SAFE_ENTITY_KEY = /^[a-f0-9]{64}\/[a-z0-9]+(?:[-/][a-z0-9]+)*$/;
const MAX_ENTITY_KEY_LENGTH = 4096;

/**
 * Returns the completion only when it belongs to the current approved
 * configuration identity, provider kind and canonical destination. Configuration
 * IDs are compared here and never rendered: a replacement grant at the same
 * destination inherits nothing (`FR-11`, `FR-16`).
 */
export function currentJournalSuccess(
  lastSuccess: JournalSuccessView | null,
  currentScope: JournalScope | null,
): JournalSuccessView | null {
  if (lastSuccess === null || currentScope === null || currentScope.configurationId === '') {
    return null;
  }
  const { scope } = lastSuccess;
  const sameScope =
    scope.configurationId === currentScope.configurationId &&
    scope.kind === currentScope.kind &&
    scope.destination === currentScope.destination;
  return sameScope ? lastSuccess : null;
}

/**
 * Labels a completion as historical and journal-only, naming the provider and
 * destination but not the opaque configuration ID (`FR-16`, `FR-19`). Returns
 * null when the completion does not belong to the current configuration.
 */
export function formatLastSuccess(
  lastSuccess: JournalSuccessView | null,
  currentScope: JournalScope | null,
): string | null {
  const current = currentJournalSuccess(lastSuccess, currentScope);
  if (current === null) return null;
  return `Last journal synchronization for the current configuration: ${providerLabel(current.scope.kind)} at ${current.scope.destination} on ${current.completedAt}. journal synchronized; book files and reading state not verified.`;
}

function providerLabel(kind: ProviderKind): string {
  switch (kind) {
    case 'dropbox':
      return 'Dropbox';
    case 'webdav':
      return 'WebDAV';
    default:
      return 'Provider';
  }
}
