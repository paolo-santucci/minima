/* SPDX-License-Identifier: MPL-2.0 */
import type { LocatorValidator } from './sync/materialization-contract';

/** How a reader session starts: from nothing, from a verified locator, or with an unusable one kept aside. */
export type ResumePlan =
  | { kind: 'beginning' }
  | { kind: 'saved'; cfi: string }
  | { kind: 'fallback'; original: string; reason: 'unresolvable' | 'unverifiable' };

/**
 * Resolves the saved locator against the publication bytes.
 * A validator failure rejects: it is not evidence that the locator is bad,
 * so it must not be turned into a fallback that later overwrites the original.
 */
export async function planResume(validator: LocatorValidator, bytes: ArrayBuffer, saved: string | null): Promise<ResumePlan> {
  if (saved === null) return { kind: 'beginning' };
  const resolution = await validator.resolveLocator(bytes, saved);
  if (resolution.kind === 'resolved') return { kind: 'saved', cfi: saved };
  return { kind: 'fallback', original: saved, reason: resolution.kind === 'invalid' ? 'unresolvable' : 'unverifiable' };
}

/** The locator handed to the engine to start from; null means the start of the book. */
export function startLocator(plan: ResumePlan): string | null {
  return plan.kind === 'saved' ? plan.cfi : null;
}

/**
 * Decides the cfi written to ReadingState for each relocate of one session.
 * While a fallback is active the original locator is kept, so the engine's
 * automatic start position cannot overwrite it; the first user-initiated
 * navigation ends the fallback for the rest of the session.
 */
export class ResumeLocator {
  private active: boolean;
  private readonly original: string | null;

  constructor(plan: ResumePlan) {
    this.active = plan.kind === 'fallback';
    this.original = plan.kind === 'fallback' ? plan.original : null;
  }

  get fallbackActive(): boolean {
    return this.active;
  }

  storedLocator(location: { cfi: string; navigated: boolean }): string {
    if (this.active && this.original !== null && !location.navigated) return this.original;
    this.active = false;
    return location.cfi;
  }
}
