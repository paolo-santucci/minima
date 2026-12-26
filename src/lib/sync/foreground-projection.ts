/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The projection stage of one explicit foreground synchronization (spec §4.3).
 *
 * It selects the publications of this device whose merged journal heads are not
 * yet observed and projects them one at a time through the materialization
 * session, which owns the lease, the guards and the single native commit. The
 * stage itself reads no publication bytes and never downloads, resolves,
 * adopts, evicts or removes.
 */
import { causallyDescendsFrom } from './book-materialization';
import { heads, type Journal, type Operation } from './journal';
import type { CatalogReply, MaterializationReport, PublicationResult } from './materialization-contract';
import type { MaterializationSession, ProjectionSessionResult } from './materialization-session';

/** One local read of the merged journal and the native catalog. */
export interface ProjectionView {
  readonly revision: number;
  readonly journal: Journal;
  readonly observed: Readonly<Record<string, string>>;
  readonly items: CatalogReply['items'];
}

export interface ForegroundProjectionPorts {
  readonly read: () => Promise<ProjectionView>;
  readonly session: Pick<MaterializationSession, 'generation' | 'isCurrent' | 'projectPublication'>;
  /** Runs `project` for a book that may be open in the reader, which gives the book up meanwhile. */
  readonly lend?: LendBook;
}

export type LendBook = (
  bookId: string,
  project: () => Promise<ProjectionSessionResult>,
) => Promise<ProjectionSessionResult>;

/** Cooperative cancellation of the foreground run that owns the stage. */
export interface ProjectionControl {
  cancelled(): boolean;
}

export interface ForegroundProjectionResult {
  readonly report: MaterializationReport;
  /** A commit succeeded but the session could not reread the catalog. */
  readonly refreshFailed: boolean;
  /** A commit succeeded but its book lease could not be released. */
  readonly leaseReleaseFailed: boolean;
}

/**
 * Publications already in this device's catalog that have a book or highlight
 * head differing from the observed version, or concurrent heads to report.
 * Remote-only publications stay a download choice. A removed publication is
 * reconsidered only when its sole live book head causally descends from the
 * observed tombstone, because nothing else of it may be applied. Progress and
 * finished marks are never projected: they are only read.
 */
export function projectionCandidates(view: ProjectionView): string[] {
  const removed = new Map(view.items.map(item => [item.metadata.id, item.removed]));
  const byId = new Map(view.journal.operations.map(operation => [operation.id, operation]));
  const pending = new Set<string>();
  for (const [key, versions] of heads(view.journal)) {
    const head = versions[0];
    if (!head || head.kind === 'progress' || head.kind === 'finished') continue;
    const isRemoved = removed.get(head.bookId);
    if (isRemoved === undefined) continue;
    if (isRemoved) {
      if (isVerifiedRestoreHead(head, versions, key, view.observed, byId)) pending.add(head.bookId);
      continue;
    }
    if (versions.length > 1 || view.observed[key] !== head.id) pending.add(head.bookId);
  }
  return [...pending].sort();
}

/** Whether projecting the publication would remove it, which never happens under an open reader. */
function isRemoval(view: ProjectionView, bookId: string): boolean {
  const versions = heads(view.journal).get(bookId + '/book') ?? [];
  return versions.length === 1 && versions[0]?.value === null;
}

/**
 * Applies what an earlier synchronization already received for one book, right before it opens: a
 * book just downloaded, or one that could not be changed then. Contacts no provider and never
 * removes the book. False when there was nothing to apply.
 */
export async function projectReceived(ports: ForegroundProjectionPorts, bookId: string): Promise<boolean> {
  const view = await ports.read();
  if (!projectionCandidates(view).includes(bookId) || isRemoval(view, bookId)) return false;
  await ports.session.projectPublication(bookId);
  return true;
}

/** A removed publication is reconsidered only for a sole live book head that
 * causally descends from its observed tombstone head. */
function isVerifiedRestoreHead(
  head: Operation,
  versions: readonly Operation[],
  bookKey: string,
  observed: Readonly<Record<string, string>>,
  byId: ReadonlyMap<string, Operation>,
): boolean {
  if (versions.length !== 1 || head.kind !== 'book' || head.value === null) return false;
  const observedId = observed[bookKey];
  if (observedId === undefined || observedId === head.id) return false;
  const tombstone = byId.get(observedId);
  if (!tombstone || tombstone.kind !== 'book' || tombstone.bookId !== head.bookId ||
      tombstone.value !== null) {
    return false;
  }
  return causallyDescendsFrom(head, tombstone.id, byId);
}

/**
 * Projects every candidate in order and aggregates one report. Cancellation or
 * session dismissal stops before the next publication (and before the current
 * one commits); each publication not projected is reported as cancelled.
 * Committed publications stand.
 */
export async function projectForeground(
  ports: ForegroundProjectionPorts,
  control: ProjectionControl,
): Promise<ForegroundProjectionResult> {
  const generation = ports.session.generation();
  const flow = {
    generation: () => generation,
    isCurrent: (value: number) => !control.cancelled() && ports.session.isCurrent(value),
  };
  const view = await ports.read();
  const publications: PublicationResult[] = [];
  let refreshFailed = false;
  let leaseReleaseFailed = false;
  for (const bookId of projectionCandidates(view)) {
    let result: ProjectionSessionResult = { kind: 'ignored' };
    if (flow.isCurrent(generation)) {
      try {
        const project = () => ports.session.projectPublication(bookId, flow);
        result = ports.lend && !isRemoval(view, bookId) ? await ports.lend(bookId, project) : await project();
      } catch {
        // Only an uncommitted flow can reject (its lease release failed).
        publications.push({ bookId, outcome: { kind: 'refused', reason: 'unavailable' }, entities: [] });
        continue;
      }
    }
    if (result.kind === 'ignored') {
      publications.push({ bookId, outcome: { kind: 'refused', reason: 'cancelled' }, entities: [] });
      continue;
    }
    publications.push(...result.report.publications);
    refreshFailed ||= result.refresh.kind === 'failed';
    leaseReleaseFailed ||= result.leaseReleaseFailed === true;
  }
  return {
    report: { reviewedRevision: view.revision, publications },
    refreshFailed,
    leaseReleaseFailed,
  };
}
