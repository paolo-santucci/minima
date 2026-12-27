/* SPDX-License-Identifier: MPL-2.0 */
import type { CatalogAvailabilityEntry } from './catalog-availability';
import type { LifecycleAction } from './content-lifecycle';

/**
 * One explicit lifecycle request raised for a catalog entry. The application owns the
 * session and the confirmation: the surface only asks, and never starts a transfer.
 */
export interface LifecycleRequest {
  readonly action: LifecycleAction;
  readonly entry: CatalogAvailabilityEntry;
  /** The journal revision the entry was displayed at. */
  readonly revision: number;
  /** The control that raised the request; it takes the focus back on dismissal. */
  readonly trigger: HTMLElement | null;
}

/**
 * The lifecycle controls an entry may offer.
 *
 * Eviction and global removal are separate actions, and a hidden, conflicted or
 * pending-capture entry offers neither. The verification of the remote copy is offered
 * while no current recoverability evidence exists, because that is what an eviction
 * needs before it may be offered at all.
 */
export function lifecycleRowActions(entry: CatalogAvailabilityEntry): {
  evict: boolean;
  remove: boolean;
  verify: boolean;
} {
  const live = entry.local === 'native' && !entry.removed && !entry.pendingCapture && entry.status === 'live';
  const present = live && entry.content.kind === 'present';
  return {
    evict: present,
    remove: live,
    verify: present && entry.recoverability.kind !== 'verified',
  };
}
