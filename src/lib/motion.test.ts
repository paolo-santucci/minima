// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { APPEARANCES } from './appearance';
import { motionFor, motionVariables } from './motion';

describe('motion tokens (bible §7)', () => {
  it('fades the chrome in over 120 ms and out over 80 ms, and slides the page, in Paper and Night', () => {
    for (const appearance of ['paper', 'night'] as const) {
      expect(motionFor(appearance, false)).toEqual({ controlsIn: 120, controlsOut: 80, toast: 120, pageTurn: true });
    }
  });

  it('has no motion at all in E-ink, whatever the OS preference', () => {
    for (const reduced of [false, true]) {
      expect(motionFor('eink', reduced)).toEqual({ controlsIn: 0, controlsOut: 0, toast: 0, pageTurn: false });
      expect(motionFor('eink-night', reduced)).toEqual(motionFor('eink', reduced));
    }
  });

  it('removes all motion under reduced motion in every appearance', () => {
    for (const appearance of APPEARANCES) {
      expect(motionFor(appearance, true)).toEqual({ controlsIn: 0, controlsOut: 0, toast: 0, pageTurn: false });
    }
  });

  it('writes the durations as CSS times', () => {
    expect(motionVariables(motionFor('paper', false))).toEqual({ '--motion-controls-in': '120ms', '--motion-toast': '120ms' });
    expect(motionVariables(motionFor('eink', false))).toEqual({ '--motion-controls-in': '0ms', '--motion-toast': '0ms' });
  });
});
