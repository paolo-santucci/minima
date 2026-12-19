/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import {
  APPEARANCES, DEFAULT_APPEARANCE, PAGE_TOKENS, chooseAppearance, contrastRatio, cssVariables,
  highlightFill, normalizeAppearance, resolveAppearance, setFollowSystem,
} from './appearance';

describe('appearance tokens', () => {
  it('offers Paper, Night and E-ink, in that order', () => {
    expect(APPEARANCES).toEqual(['paper', 'night', 'eink']);
  });

  it.each(APPEARANCES)('%s keeps body ink at AAA and muted text at AA against the sheet', name => {
    const t = PAGE_TOKENS[name];
    expect(contrastRatio(t.ink, t.sheet)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(t.inkMuted, t.sheet)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.accent, t.sheet)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.danger, t.sheet)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.ink, t.card)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(t.inkMuted, t.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.ink, t.highlight)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(t.highlightMark, t.sheet)).toBeGreaterThanOrEqual(3);
  });

  it('matches the ratios recorded in the design bible', () => {
    const round = (a: string, b: string) => Math.round(contrastRatio(a, b) * 10) / 10;
    expect(round(PAGE_TOKENS.paper.ink, PAGE_TOKENS.paper.sheet)).toBe(15.4);
    expect(round(PAGE_TOKENS.paper.inkMuted, PAGE_TOKENS.paper.sheet)).toBe(6.6);
    expect(round(PAGE_TOKENS.night.ink, PAGE_TOKENS.night.sheet)).toBe(12.2);
    expect(round(PAGE_TOKENS.night.accent, PAGE_TOKENS.night.sheet)).toBe(9.9);
  });

  it('uses only pure black and white in E-ink', () => {
    for (const value of Object.values(PAGE_TOKENS.eink)) {
      if (typeof value === 'string') expect(['#000000', '#FFFFFF']).toContain(value);
    }
  });

  it('draws highlights as a tint plus underline, and as a 2 px underline alone in E-ink', () => {
    expect(PAGE_TOKENS.paper.highlightWidth).toBe(1);
    expect(PAGE_TOKENS.eink.highlightWidth).toBe(2);
    expect(PAGE_TOKENS.eink.highlight).toBe(PAGE_TOKENS.eink.sheet);
  });

  it('gives the overlay fill that, at the engine\'s 30% opacity, lands on the tint', () => {
    const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    for (const name of ['paper', 'night'] as const) {
      const fill = channels(highlightFill(name)!);
      const sheet = channels(PAGE_TOKENS[name].sheet);
      const tint = channels(PAGE_TOKENS[name].highlight);
      fill.forEach((c, i) => expect(Math.abs(0.3 * c + 0.7 * sheet[i] - tint[i])).toBeLessThanOrEqual(1));
    }
    expect(highlightFill('eink')).toBeNull();
  });

  it('raises muted ink to full ink with more contrast, and Paper ink to black (bible §4.1)', () => {
    for (const name of APPEARANCES) {
      const more = cssVariables(name, true);
      expect(more['--page-ink-muted']).toBe(more['--page-ink']);
      expect(cssVariables(name)['--page-ink-muted']).toBe(PAGE_TOKENS[name].inkMuted);
    }
    expect(cssVariables('paper', true)['--page-ink']).toBe('#000000');
    expect(cssVariables('night', true)['--page-ink']).toBe(PAGE_TOKENS.night.ink);
  });

  it('gives E-ink a 1.5 px black edge and a heavier icon stroke, and the others neither', () => {
    expect(cssVariables('eink')).toMatchObject({ '--page-edge': '1.5px solid #000000', '--page-rule-width': '1.5px', '--icon-stroke': '1.9' });
    for (const name of ['paper', 'night'] as const) {
      expect(cssVariables(name)).toMatchObject({ '--page-edge': 'none', '--page-rule-width': '1px', '--icon-stroke': '1.5' });
    }
  });

  it('exposes the tokens as CSS custom properties', () => {
    expect(cssVariables('night')).toMatchObject({
      '--page-sheet': '#121821', '--page-ink': '#DDD5C4', '--page-ink-muted': '#A39B8B',
      '--page-accent': '#E1BC75', '--page-card': '#1B2330', '--page-rule': '#2A323D',
    });
  });
});

describe('appearance preference', () => {
  it('defaults to Paper following the system', () => {
    expect(DEFAULT_APPEARANCE).toEqual({ appearance: 'paper', followSystem: true });
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ appearance: 'sepia', followSystem: 'yes' })).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ appearance: 'night', followSystem: false })).toEqual({ appearance: 'night', followSystem: false });
  });

  it('follows the system between Paper and Night', () => {
    expect(resolveAppearance({ appearance: 'paper', followSystem: true }, true)).toBe('night');
    expect(resolveAppearance({ appearance: 'night', followSystem: true }, false)).toBe('paper');
    expect(resolveAppearance({ appearance: 'night', followSystem: false }, false)).toBe('night');
  });

  it('never follows the system out of E-ink', () => {
    expect(normalizeAppearance({ appearance: 'eink', followSystem: true })).toEqual({ appearance: 'eink', followSystem: false });
    expect(resolveAppearance({ appearance: 'eink', followSystem: false }, true)).toBe('eink');
  });

  it('turns following off when an appearance is chosen by hand', () => {
    expect(chooseAppearance('night')).toEqual({ appearance: 'night', followSystem: false });
    expect(chooseAppearance('eink')).toEqual({ appearance: 'eink', followSystem: false });
  });

  it('leaves E-ink for Paper when following is turned back on', () => {
    expect(setFollowSystem({ appearance: 'eink', followSystem: false }, true)).toEqual({ appearance: 'paper', followSystem: true });
    expect(setFollowSystem({ appearance: 'night', followSystem: true }, false)).toEqual({ appearance: 'night', followSystem: false });
  });
});
