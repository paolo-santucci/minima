/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TYPOGRAPHY, normalizeTypography, readerCSS } from './typography';
describe('typography preferences', () => {
  it('defaults missing values and bounds invalid values', () => {
    expect(normalizeTypography(null)).toEqual(DEFAULT_TYPOGRAPHY);
    expect(normalizeTypography({font:'unknown',size:900,lineHeight:0,margin:NaN,align:'center'}))
      .toEqual({font:'serif',size:180,lineHeight:1.2,margin:24,align:'justify'});
  });
  it('generates only whitelisted font and numeric CSS', () => {
    const css = readerCSS('night', {font:'sans',size:130,lineHeight:1.8,margin:32,align:'justify'});
    expect(css).toContain('font-size: 130%');
    expect(css).toContain("font-family: 'minima Atkinson', system-ui, sans-serif");
    expect(css).toContain('line-height: 1.8');
    expect(css).toContain('#DDD5C4');
  });
  it('takes the ink of the chosen appearance', () => {
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).toContain('color: #23211D');
    expect(readerCSS('eink', DEFAULT_TYPOGRAPHY)).toContain('color: #000000');
  });
  it('raises the book ink of Paper to black with more contrast and leaves Night and E-ink alone (bible §4.1)', () => {
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY, '', true)).toContain('color: #000000');
    expect(readerCSS('night', DEFAULT_TYPOGRAPHY, '', true)).toContain('color: #DDD5C4');
    expect(readerCSS('eink', DEFAULT_TYPOGRAPHY, '', true)).toContain('color: #000000');
  });
  it('sets the bundled serif by default and leaves the publisher font alone with Original (bible §4.3)', () => {
    expect(DEFAULT_TYPOGRAPHY.font).toBe('serif');
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).toContain("font-family: 'minima Literata', Georgia, serif !important");
    expect(readerCSS('paper', { ...DEFAULT_TYPOGRAPHY, font: 'original' })).not.toContain('font-family');
    expect(normalizeTypography({ font: 'original' }).font).toBe('original');
  });
  it('justifies with hyphenation by default and sets ragged right without it', () => {
    expect(DEFAULT_TYPOGRAPHY.align).toBe('justify');
    const justified = readerCSS('paper', DEFAULT_TYPOGRAPHY);
    expect(justified).toContain('text-align: justify');
    expect(justified).toContain('hyphens: auto');
    const ragged = readerCSS('paper', { ...DEFAULT_TYPOGRAPHY, align: 'left' });
    expect(ragged).toContain('text-align: start');
    expect(ragged).toContain('hyphens: manual');
  });
  it('appends the font faces it is given, so the publication frame can load the bundled fonts', () => {
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY, '@font-face { font-family: x; }')).toMatch(/^@font-face \{ font-family: x; \}/);
  });
});
