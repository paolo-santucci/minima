/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The motion tokens of the UI design bible (§7). Paper and Night fade the temporary chrome
 * and slide the page; reduced motion and E-ink change everything in one frame, because
 * motion adds comfort and never meaning (§1). Pure: the app reads the OS preference and
 * passes it in.
 */
import { isEink, type AppearanceName } from './appearance';

export interface Motion {
  /** `motion.controls`: controls and panels fade in, in ms. */
  controlsIn: number;
  /** `motion.controls`: controls and panels fade out, in ms. */
  controlsOut: number;
  /** `motion.toast`: a toast fades in, in ms. */
  toast: number;
  /** `motion.page-turn`: the engine's short horizontal slide, which shows the direction. */
  pageTurn: boolean;
}

const NONE: Motion = { controlsIn: 0, controlsOut: 0, toast: 0, pageTurn: false };
const FADE: Motion = { controlsIn: 120, controlsOut: 80, toast: 120, pageTurn: true };

/** Reduced motion and E-ink remove all motion (§2, §7, §8.2). */
export function motionFor(appearance: AppearanceName, reducedMotion: boolean): Motion {
  return reducedMotion || isEink(appearance) ? NONE : FADE;
}

/** The custom properties style.css animates with; `0ms` makes an animation a no-op. */
export function motionVariables(motion: Motion): Record<string, string> {
  return {
    '--motion-controls-in': motion.controlsIn + 'ms',
    '--motion-toast': motion.toast + 'ms',
  };
}
