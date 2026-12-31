/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TYPOGRAPHY, LINE_HEIGHT, MARGIN, normalizeTypography, pageLayout, readerCSS, stepped } from './typography';
describe('typography preferences', () => {
  it('moves the text of a paragraph off its first characters, where Android misplaces a selection handle', () => {
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).toContain('@supports not (-webkit-hyphenate-limit-before: 2) { :where(p)::before { content: ""; unicode-bidi: isolate; } }');
  });
  it('inverts selected text in E-ink mode, and leaves the system colours elsewhere', () => {
    expect(readerCSS('eink', DEFAULT_TYPOGRAPHY)).toContain('::selection { background-color: #000000FE !important; color: #FFFFFF !important; }');
    expect(readerCSS('eink-night', DEFAULT_TYPOGRAPHY)).toContain('::selection { background-color: #FFFFFFFE !important; color: #000000 !important; }');
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).not.toContain('::selection');
  });
  it('defaults missing values and bounds invalid values', () => {
    expect(normalizeTypography(null)).toEqual(DEFAULT_TYPOGRAPHY);
    expect(normalizeTypography({font:'unknown',size:900,lineHeight:0,margin:NaN,align:'center'}))
      .toEqual({font:'serif',size:180,lineHeight:1.2,margin:24,align:'justify',layout:'pages',paragraphSpacing:null});
  });
  it('generates only whitelisted font and numeric CSS', () => {
    const css = readerCSS('night', {font:'sans',size:130,lineHeight:1.8,margin:32,align:'justify',layout:'pages',paragraphSpacing:null});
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
  it('spaces the ends of a scrolled chapter, and keeps E-ink in pages with the choice intact (bible §8.2)', () => {
    const scroll = normalizeTypography({ layout: 'scroll' });
    expect(scroll.layout).toBe('scroll');
    expect(pageLayout('night', scroll)).toBe('scroll');
    expect(pageLayout('eink', scroll)).toBe('pages');
    expect(pageLayout('eink-night', scroll)).toBe('pages');
    expect(readerCSS('paper', scroll)).toContain('padding-block: 24px');
    expect(readerCSS('eink', scroll)).not.toContain('padding-block');
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).not.toContain('padding-block');
  });
  it("keeps the book's own paragraph spacing until the reader sets one (bible §4.3)", () => {
    expect(DEFAULT_TYPOGRAPHY.paragraphSpacing).toBeNull();
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).not.toContain('margin');
    expect(readerCSS('paper', { ...DEFAULT_TYPOGRAPHY, paragraphSpacing: 0 })).toContain('margin-block: 0rem 0 !important');
    expect(readerCSS('paper', { ...DEFAULT_TYPOGRAPHY, paragraphSpacing: 0.75 })).toContain('margin-block: 0.75rem 0 !important');
  });
  it('bounds the paragraph spacing and refuses what is not a number', () => {
    expect(normalizeTypography({ paragraphSpacing: 9 }).paragraphSpacing).toBe(2);
    expect(normalizeTypography({ paragraphSpacing: -1 }).paragraphSpacing).toBe(0);
    expect(normalizeTypography({ paragraphSpacing: '1' }).paragraphSpacing).toBeNull();
    expect(normalizeTypography({ paragraphSpacing: NaN }).paragraphSpacing).toBeNull();
  });
  it('moves a value by one step inside its bounds, without rounding dust', () => {
    expect(stepped(1.65, 1, LINE_HEIGHT)).toBe(1.7);
    expect(stepped(1.2, -1, LINE_HEIGHT)).toBe(1.2);
    expect(stepped(48, 1, MARGIN)).toBe(48);
  });
  it('appends the font faces it is given, so the publication frame can load the bundled fonts', () => {
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY, '@font-face { font-family: x; }')).toMatch(/^@font-face \{ font-family: x; \}/);
  });
});
