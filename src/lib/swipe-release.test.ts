/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { releaseSpeed } from './swipe-release';

describe('releaseSpeed', () => {
  it('turns a page dragged far enough, whatever the last sample says', () => {
    expect(releaseSpeed({ moved: 200, furthest: 201, speed: -0.06 })).toBe(1);
    expect(releaseSpeed({ moved: 120, furthest: 120, speed: 0 })).toBe(1);
    expect(releaseSpeed({ moved: -120, furthest: 122, speed: 0.5 })).toBe(-1);
  });
  it('keeps the page when the finger clearly came back', () => {
    expect(releaseSpeed({ moved: 60, furthest: 160, speed: -1.3 })).toBe(0);
    expect(releaseSpeed({ moved: -60, furthest: 160, speed: 1.3 })).toBe(0);
  });
  it('leaves a short flick to its speed, but never lets it turn the other way', () => {
    expect(releaseSpeed({ moved: 30, furthest: 30, speed: 0.8 })).toBe(0.8);
    expect(releaseSpeed({ moved: 30, furthest: 32, speed: -0.8 })).toBe(0);
  });
});
