/* SPDX-License-Identifier: MPL-2.0 */
// Source-policy checks for the annotation chrome in src/style.css (spec sp-20261224 FR-06, FR-14, FR-36,
// NFR-03, NFR-04). The harness has no DOM, so the stylesheet is read as text and its rules are matched by selector.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const raw = readFileSync(join(__dirname, '..', 'style.css'), 'utf8');
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');

interface Rule { selector: string; body: string; }
/** Every innermost rule; a rule inside an @media block is found on its own, the block prelude is not a rule. */
const rules: Rule[] = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }));
const matching = (pattern: RegExp): Rule[] => rules.filter((r) => pattern.test(r.selector));

const BLOCKS = {
  bar: /\.selection-bar(?![\w-])/,
  compact: /\.sheet\.compact(?![\w-])/,
  toast: /\.annotation-toast(?![\w-])/,
};

describe('annotation chrome in style.css', () => {
  it.each(Object.entries(BLOCKS))('has a %s block', (_name, pattern) => {
    expect(matching(pattern).length).toBeGreaterThan(0);
  });

  it.each(Object.entries(BLOCKS))('the %s block uses no literal colour', (_name, pattern) => {
    const body = matching(pattern).map((r) => r.body).join('\n');
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(body).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/);
  });

  it('every colour property in those blocks is a var(--...) reference', () => {
    const colourProps = /(?:^|[;\s])(color|background(?:-color)?|border(?:-color)?|outline(?:-color)?)\s*:\s*([^;]+)/g;
    for (const pattern of Object.values(BLOCKS)) {
      for (const rule of matching(pattern)) {
        for (const [, prop, value] of rule.body.matchAll(colourProps)) {
          const named = value.replace(/\b\d*\.?\d+(px|rem)\b/g, '').replace(/\b(solid|none|transparent|inherit|currentColor|0)\b/g, '');
          if (named.trim() === '') continue; // border: 0 and the like name no colour
          expect(named, `${rule.selector} ${prop}`).toMatch(/var\(--/);
        }
      }
    }
  });

  it('bar buttons are 48 px targets (token) with an 8 px gap on the bar', () => {
    const buttons = matching(/\.selection-bar button/).map((r) => r.body).join('\n');
    expect(buttons).toMatch(/min-width:\s*(var\(--minima-touch-target\)|48px)/);
    expect(buttons).toMatch(/min-height:\s*(var\(--minima-touch-target\)|48px)/);
    const bar = matching(/^\.selection-bar$/).map((r) => r.body).join('\n');
    expect(bar).toMatch(/gap:\s*(var\(--space-2\)|\.5rem|0\.5rem|8px)/);
  });

  it('E-ink and reduced motion both cover the bar', () => {
    expect(matching(/data-appearance="eink"\]\s+\.selection-bar/).length).toBeGreaterThan(0);
    const reduced = css.slice(css.search(/@media\s*\(prefers-reduced-motion:\s*reduce\)/));
    expect(reduced).toMatch(/\.selection-bar/);
    const einkPress = matching(/data-appearance="eink"\]\s+\.selection-bar button/).map((r) => r.body).join('\n');
    expect(einkPress).toMatch(/transition:\s*none/);
  });

  it('the compact sheet keeps the 6.3.1 placement and fits its content', () => {
    const bodies = matching(BLOCKS.compact);
    expect(bodies.some((r) => /height:\s*auto/.test(r.body))).toBe(true);
    expect(bodies.some((r) => /inset-block:\s*auto 0/.test(r.body))).toBe(true);
    const sideSheet = rules.findIndex((r) => r.selector === '.sheet' && /width:\s*min\(100%, 24rem\)/.test(r.body));
    expect(sideSheet).toBeGreaterThan(-1);
  });

  it('flags the canon gaps, drops the floating button style and leaves .removal-toast alone', () => {
    expect(raw).not.toMatch(/OQ-14/); // settled by the approved mockup: a page.rule pill
    expect(raw).toMatch(/\.selection-bar \{[^}]*border: 1px solid var\(--page-rule\)/);
    expect(raw).toMatch(/CANON GAP[^]*OQ-15/);
    expect(matching(/^\.selection$/).length).toBe(0); // the floating button went with the Selection bar (TASK-13)
    expect(matching(/^\.removal-toast$/).length).toBe(1);
  });
});
