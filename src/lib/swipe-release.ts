/* SPDX-License-Identifier: MPL-2.0 */
/**
 * What a finger that lifts off a dragged page asks for (bible §9.2). The paginator decides by the
 * speed of the last touch sample alone, and that sample is noise: Android guesses ahead of the finger
 * and corrects itself as it lifts, so a finished swipe can end one pixel backwards and the old page
 * would slide in again. The distance decides here, and the speed only for a short flick.
 * Pure: the engine measures the drag and hands the answer to the paginator.
 */

/** How far a finger must travel sideways, in CSS pixels, for a swipe to count as a turn. */
export const SWIPE_MIN_DISTANCE = 50;
/** How far back a finger goes, in CSS pixels, when the reader changes their mind; less is a wobble. */
const TAKEN_BACK = 20;

export interface SwipeRelease {
  /** How far the page stands from where it rested, in CSS pixels; positive towards the next page. */
  moved: number;
  /** The furthest it was from there during the drag, without a sign. */
  furthest: number;
  /** The paginator's speed of the last sample, signed like `moved`. */
  speed: number;
}

/** The speed to snap with, signed like `moved`: ±1 is always a whole page, 0 leaves it to the nearest one. */
export function releaseSpeed({ moved, furthest, speed }: SwipeRelease): number {
  const distance = Math.abs(moved);
  if (distance >= SWIPE_MIN_DISTANCE && furthest - distance < TAKEN_BACK) return Math.sign(moved);
  return speed * moved < 0 ? 0 : speed;
}
