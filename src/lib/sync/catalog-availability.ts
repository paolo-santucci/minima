/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import {
  GENERAL_INVALID_SELECTION_MESSAGE,
  MAX_HEAD_SET,
  reasonMessage,
  sameBookMetadata,
  type CatalogItem,
  type CatalogReply,
  type OutcomeReason,
} from './materialization-contract';
import type { RemoteCatalogEntry, CatalogVersion } from './remote-catalog';
import type { BookConflictSelection } from './book-conflict';

interface MergedCatalog {
  revision: number;
  entries: RemoteCatalogEntry[];
  pendingCapture?: boolean;
}

/** Local content presence independent of metadata and causal status.
 * A null generation on `absent` means no native content row is known yet
 * (for example a remote-only identity), distinct from verified absence. */
export type CatalogContentState =
  | { kind: 'present'; generation: number; byteLength: number }
  | { kind: 'absent'; generation: number | null }
  | { kind: 'unknown' };

/** Transfer allowed by the explicit catalog row, bound to the displayed head. */
export type CatalogTransfer =
  | { kind: 'download'; bookHeadId: string }
  | { kind: 'redownload'; bookHeadId: string };

/** Suppressed transfer with the closed reason and fixed user copy. */
export interface CatalogTransferSuppression {
  kind: 'none';
  reason: OutcomeReason;
  message: string;
}

export type CatalogTransferEligibility = CatalogTransfer | CatalogTransferSuppression;

export interface CatalogEntryEligibility {
  canOpen: boolean;
  transfer: CatalogTransferEligibility;
}

export interface CatalogEligibilityFacts {
  status: RemoteCatalogEntry['status'];
  versions: readonly CatalogVersion[];
  observedOperation: string | null;
  local: 'native' | 'absent';
  content: CatalogContentState;
  removed: boolean;
  pendingCapture: boolean;
  localMetadata: BookMetadata | null;
  /** The book has a card on the shelf, which is then the only place that offers its download. */
  onShelf?: boolean;
}

export interface CatalogAvailabilityEntry extends RemoteCatalogEntry {
  local: 'native' | 'absent';
  localMetadata: BookMetadata | null;
  content: CatalogContentState;
  removed: boolean;
  recoverability: CatalogItem['recoverability'];
  origin?: CatalogItem['origin'];
  pendingCapture: boolean;
  canOpen: boolean;
  canRequestDownload: boolean;
  transfer: CatalogTransferEligibility;
  onShelf?: boolean;
  /** A source file of the book is currently listed, so no minima copy is expected to verify. */
  listedSource?: boolean;
}

export interface CatalogAvailability {
  revision: number;
  entries: CatalogAvailabilityEntry[];
}

interface LocalCatalogRow {
  metadata: BookMetadata;
  content: CatalogContentState;
  removed: boolean;
  recoverability: CatalogItem['recoverability'];
  origin?: CatalogItem['origin'];
}

/** Fixed user copy for a catalog reason; non-annotation selections use their
 * dedicated closed sentence instead of the annotation value copy. */
export function catalogReasonMessage(reason: OutcomeReason): string {
  return reason === 'invalid-selection' ? GENERAL_INVALID_SELECTION_MESSAGE : reasonMessage(reason);
}

function suppressed(reason: OutcomeReason): CatalogTransferSuppression {
  return {kind:'none',reason,message:catalogReasonMessage(reason)};
}

/** Pure eligibility matrix over availability, causal status, observation and
 * pending capture. Present nonremoved verified content may open; transfers are
 * offered only for live sole-head absent content with the right observation.
 * Hidden, removed, conflicted, unknown and pending-capture states grant
 * no transfer and carry a fixed reason. No body or provider is consulted. */
export function catalogEntryEligibility(facts: CatalogEligibilityFacts): CatalogEntryEligibility {
  const canOpen = facts.content.kind === 'present' &&
    !facts.removed && facts.status !== 'tombstone';
  let transfer: CatalogTransferEligibility;
  if (facts.pendingCapture) transfer = suppressed('pending-capture');
  else if (facts.removed || facts.status === 'tombstone') transfer = suppressed('removed');
  else if (facts.status === 'conflict') transfer = suppressed('book-conflict');
  else if (facts.content.kind === 'unknown') transfer = suppressed('unavailable');
  else if (facts.content.kind === 'present') transfer = suppressed('already-present');
  else {
    const version = facts.versions.length === 1 ? facts.versions[0] : undefined;
    if (!version || version.metadata === null) transfer = suppressed('unavailable');
    else if (facts.observedOperation === null) {
      transfer = {kind:'download',bookHeadId:version.operationId};
    } else if (facts.local !== 'native' || facts.localMetadata === null) {
      transfer = suppressed('invalid-selection');
    } else if (!sameBookMetadata(facts.localMetadata,version.metadata)) {
      transfer = suppressed('local-divergence');
    } else transfer = {kind:'redownload',bookHeadId:version.operationId};
  }
  // Applied last: only an offered transfer is withdrawn, so every other reason is kept.
  if (facts.onShelf && transfer.kind !== 'none') transfer = suppressed('unavailable');
  return {canOpen,transfer};
}

/** Combine the last merged journal with read-only native catalog information.
 * Native catalog items carry independent content availability and recoverability.
 * The result is advisory across storage snapshots; explicit selection must
 * recheck reader leases, journal revision and outbox atomically.
 * No EPUB reads, provider calls or writes occur here.
 * Null means pending local capture; storage errors propagate. */
export async function listCatalogAvailability(
  journal: {listRemoteCatalog(): Promise<MergedCatalog | null>},
  native: {listCatalog(): Promise<CatalogReply>},
): Promise<CatalogAvailability | null> {
  const snapshot = await journal.listRemoteCatalog();
  if (snapshot === null) return null;
  const rows = new Map<string, LocalCatalogRow>();
  const reply = await native.listCatalog();
  for (const item of reply.items) {
    rows.set(item.metadata.id,{
      metadata:item.metadata,
      content:item.content,
      removed:item.removed,
      recoverability:item.recoverability,
      origin:item.origin,
    });
  }
  const pendingCapture = snapshot.pendingCapture === true || reply.pendingCapture;
  return {
    revision:snapshot.revision,
    // Preserve all causal heads, including tombstones and conflicts, in order.
    entries:snapshot.entries.map(entry => {
      const row = rows.get(entry.bookId);
      const local = row ? 'native' : 'absent';
      const content: CatalogContentState = row?.content ?? {kind:'absent',generation:null};
      const localMetadata = row?.metadata ?? null;
      const removed = row?.removed ?? false;
      const eligibility = catalogEntryEligibility({
        status:entry.status,
        versions:entry.versions,
        observedOperation:entry.observedOperation,
        local,
        content,
        removed,
        pendingCapture,
        localMetadata,
      });
      return {
        ...entry,
        local,
        localMetadata,
        content,
        removed,
        recoverability:row?.recoverability ?? {kind:'missing'},
        ...(row?.origin === undefined ? {} : {origin:row.origin}),
        pendingCapture,
        ...eligibility,
        canRequestDownload:eligibility.transfer.kind !== 'none',
      };
    }),
  };
}

/** What the shelf and the last listing know, by book id. An absent set changes nothing. */
export interface ShelfFacts {
  shelfIds?: ReadonlySet<string>;
  listedSourceIds?: ReadonlySet<string>;
}

/** Mark a loaded catalog with shelf facts and derive eligibility again. Pure:
 * the input is not modified and no store or provider is consulted. */
export function applyShelfFacts(catalog: CatalogAvailability, facts: ShelfFacts): CatalogAvailability {
  return {
    ...catalog,
    entries:catalog.entries.map(entry => {
      const marked: CatalogAvailabilityEntry = {
        ...entry,
        ...(facts.shelfIds?.has(entry.bookId) ? {onShelf:true} : {}),
        ...(facts.listedSourceIds?.has(entry.bookId) ? {listedSource:true} : {}),
      };
      const eligibility = catalogEntryEligibility(marked);
      return {...marked,...eligibility,canRequestDownload:eligibility.transfer.kind !== 'none'};
    }),
  };
}

/** A user selection is bound to the displayed journal revision and causal head. */
export interface CatalogDownloadSelection {
  bookId: string;
  revision: number;
  operationId: string;
}

/** Explicit transfer selection retaining whether the action is initial download
 * or redownload; the request remains bound to the displayed revision and head. */
export interface CatalogTransferSelection extends CatalogDownloadSelection {
  kind: 'download' | 'redownload';
}

/** Does not initiate a download. Conflicts, hidden rows and ineligible rows stay
 * visible without a transfer selection. */
export function selectCatalogTransfer(
  catalog: CatalogAvailability,
  bookId: string,
): CatalogTransferSelection | null {
  const entry = catalog.entries.find(candidate => candidate.bookId === bookId);
  if (!entry || entry.removed || entry.pendingCapture || entry.status !== 'live') return null;
  if (entry.versions.length !== 1) return null;
  if (entry.transfer.kind === 'none') return null;
  const [version] = entry.versions;
  if (version.metadata === null) return null;
  return {
    bookId,
    revision:catalog.revision,
    operationId:version.operationId,
    kind:entry.transfer.kind,
  };
}

/** Selection shape without the action kind, for explicit download or redownload. The new
 * `selectCatalogTransfer` exposes which action the native command should run. */
export function selectCatalogDownload(
  catalog: CatalogAvailability,
  bookId: string,
): CatalogDownloadSelection | null {
  const selection = selectCatalogTransfer(catalog,bookId);
  if (!selection) return null;
  return {bookId:selection.bookId,revision:selection.revision,operationId:selection.operationId};
}

/** Bind an explicit live-version choice to the complete displayed conflict.
 * Eligible scopes are observed native rows and unobserved remote-only rows.
 * This is advisory: the corresponding native transaction revalidates the full review.
 * Tombstone, hidden, pending-capture and previously
 * observed absences cannot authorize resolution. */
export function selectCatalogConflict(catalog: CatalogAvailability, bookId: string,
  selectedId: string): BookConflictSelection | null {
  const entry = catalog.entries.find(candidate => candidate.bookId === bookId);
  if (!entry || entry.removed || entry.pendingCapture || entry.status !== 'conflict' ||
      entry.versions.length < 2 || entry.versions.length > MAX_HEAD_SET) return null;
  const eligible = entry.local === 'native' ? entry.observedOperation !== null
    : entry.local === 'absent' && entry.observedOperation === null;
  if (!eligible) return null;
  const selected = entry.versions.find(version => version.operationId === selectedId);
  if (!selected || selected.metadata === null) return null;
  return {bookId,revision:catalog.revision,headIds:entry.versions.map(version=>version.operationId),selectedId};
}
