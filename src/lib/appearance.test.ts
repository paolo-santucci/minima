/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import {
  APPEARANCES, DEFAULT_APPEARANCE, PAGE_TOKENS, THEMES, chooseTheme, contrastRatio, cssVariables, defaultAppearance,
  highlightFill, isEink, normalizeAppearance, resolveAppearance, setEink, setFollowSystem, themeOf,
} from './appearance';

describe('appearance tokens', () => {
  it('offers Paper and Night, and draws each of them for an e-ink screen too', () => {
    expect(THEMES).toEqual(['paper', 'night']);
    expect(APPEARANCES).toEqual(['paper', 'night', 'eink', 'eink-night']);
    expect(APPEARANCES.map(isEink)).toEqual([false, false, true, true]);
    expect(APPEARANCES.map(themeOf)).toEqual(['paper', 'night', 'paper', 'night']);
  });

  it('makes Night on e-ink the exact inverse of Paper on e-ink', () => {
    const inverse = (value: string | number) => value === '#000000' ? '#FFFFFF' : value === '#FFFFFF' ? '#000000' : value;
    const inverted = Object.fromEntries(Object.entries(PAGE_TOKENS.eink).map(([name, value]) => [name, inverse(value)]));
    expect(PAGE_TOKENS['eink-night']).toEqual(inverted);
    expect(cssVariables('eink-night')).toMatchObject({ 'color-scheme': 'dark', '--page-edge': '1.5px solid #FFFFFF', '--icon-stroke': '1.9' });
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
    for (const name of APPEARANCES.filter(isEink)) for (const value of Object.values(PAGE_TOKENS[name])) {
      if (typeof value === 'string') expect(['#000000', '#FFFFFF']).toContain(value);
    }
  });

  it('draws highlights as a tint plus underline, and as a 2 px underline alone in E-ink', () => {
    expect(PAGE_TOKENS.paper.highlightWidth).toBe(1);
    expect(PAGE_TOKENS.eink.highlightWidth).toBe(2);
    expect(PAGE_TOKENS.eink.highlight).toBe(PAGE_TOKENS.eink.sheet);
  });

  it('fills the overlay with the tint itself, blended so the ink keeps its colour (bible §4.2)', () => {
    for (const name of ['paper', 'night'] as const) expect(highlightFill(name)).toBe(PAGE_TOKENS[name].highlight);
    expect(highlightFill('eink')).toBeNull();
    expect(highlightFill('eink-night')).toBeNull();
    expect(cssVariables('paper')['--overlayer-highlight-blend-mode']).toBe('darken');
    expect(cssVariables('night')['--overlayer-highlight-blend-mode']).toBe('lighten');
    expect(cssVariables('night')['color-scheme']).toBe('dark');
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
  const PAPER = { appearance: 'paper', followSystem: false, eink: false } as const;

  it('defaults to Paper following the system, on a screen that is not e-ink', () => {
    expect(DEFAULT_APPEARANCE).toEqual({ appearance: 'paper', followSystem: true, eink: false });
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ appearance: 'sepia', followSystem: 'yes', eink: 1 })).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ appearance: 'night', followSystem: false, eink: true })).toEqual({ appearance: 'night', followSystem: false, eink: true });
  });

  it('keeps the look of a reader who had chosen the former E-ink appearance', () => {
    const kept = normalizeAppearance({ appearance: 'eink', followSystem: false });
    expect(kept).toEqual({ appearance: 'paper', followSystem: false, eink: true });
    expect(resolveAppearance(kept, true)).toBe('eink');
    expect(normalizeAppearance({ appearance: 'eink' })).toEqual(kept);
  });

  it('follows the system between Paper and Night, with e-ink on too', () => {
    const following = { ...PAPER, followSystem: true };
    expect(resolveAppearance(following, true)).toBe('night');
    expect(resolveAppearance({ ...following, appearance: 'night' }, false)).toBe('paper');
    expect(resolveAppearance({ ...PAPER, appearance: 'night' }, false)).toBe('night');
    expect(resolveAppearance({ ...following, eink: true }, true)).toBe('eink-night');
    expect(resolveAppearance({ ...following, eink: true }, false)).toBe('eink');
  });

  it('turns following off when a theme is chosen by hand, and leaves e-ink as it is', () => {
    expect(chooseTheme({ ...DEFAULT_APPEARANCE, eink: true }, 'night')).toEqual({ appearance: 'night', followSystem: false, eink: true });
    expect(setFollowSystem({ ...PAPER, eink: true }, true)).toEqual({ appearance: 'paper', followSystem: true, eink: true });
  });

  it('turns e-ink on and off without touching the theme', () => {
    const night = { ...PAPER, appearance: 'night' } as const;
    expect(setEink(night, true)).toEqual({ ...night, eink: true });
    expect(setEink(setEink(night, true), false)).toEqual(night);
  });

  it('resets the theme but not e-ink, which describes the screen', () => {
    expect(defaultAppearance({ appearance: 'night', followSystem: false, eink: true })).toEqual({ ...DEFAULT_APPEARANCE, eink: true });
  });
});
