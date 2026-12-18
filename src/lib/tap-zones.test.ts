// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { normalizeTapPreset, tapAction } from './tap-zones';

describe('tap zones (bible §9.1)', () => {
  it('Edges: leading 18% goes back, trailing 18% forward, the centre opens the controls', () => {
    expect(tapAction(0.1, 0.5, 'edges', false)).toBe('left');
    expect(tapAction(0.9, 0.5, 'edges', false)).toBe('right');
    expect(tapAction(0.5, 0.05, 'edges', false)).toBe('controls');
  });
  it('Edges mirrors for right-to-left books, keeping physical sides for the paginator', () => {
    expect(tapAction(0.9, 0.5, 'edges', true)).toBe('right');
    expect(tapAction(0.1, 0.5, 'edges', true)).toBe('left');
    expect(tapAction(0.5, 0.5, 'edges', true)).toBe('controls');
  });
  it('Forward anywhere: the leading band goes back, the top band opens the controls, everything else goes forward', () => {
    expect(tapAction(0.1, 0.5, 'forward', false)).toBe('left');
    expect(tapAction(0.5, 0.5, 'forward', false)).toBe('right');
    expect(tapAction(0.1, 0.1, 'forward', false)).toBe('controls');
    expect(tapAction(0.95, 0.5, 'forward', true)).toBe('right');
    expect(tapAction(0.3, 0.5, 'forward', true)).toBe('left');
  });
  it('defaults an unknown preset to Edges', () => {
    expect(normalizeTapPreset('forward')).toBe('forward');
    expect(normalizeTapPreset('anything')).toBe('edges');
  });
});
