// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { renderHighlight, validateHighlightTemplate } from './highlight-template';

const CALLOUT = [
  '> [!quote] Citazione', '> {{highlight}}', '{{#note}}', '> > [!note] Nota', '> > {{note}}', '{{/note}}',
].join('\n');
const values = { highlight: 'First line\nSecond line', note: 'My note\n\nIts end', chapter: 'One' };

describe('highlight template rendering', () => {
  it('repeats the quote prefix on every line of a value', () => {
    expect(renderHighlight(CALLOUT, values)).toEqual([
      '> [!quote] Citazione', '> First line', '> Second line',
      '> > [!note] Nota', '> > My note', '> > ', '> > Its end',
    ]);
  });
  it('leaves out a section without its value', () => {
    expect(renderHighlight(CALLOUT, { ...values, note: '' })).toEqual(['> [!quote] Citazione', '> First line', '> Second line']);
  });
  it('shows a nested section only when every value around it is there', () => {
    const nested = '{{#chapter}}\n{{chapter}}\n{{#note}}\n{{note}}\n{{/note}}\n{{/chapter}}';
    expect(renderHighlight(nested, { chapter: 'One', note: 'N' })).toEqual(['One', 'N']);
    expect(renderHighlight(nested, { chapter: 'One', note: '' })).toEqual(['One']);
    expect(renderHighlight(nested, { chapter: '', note: 'N' })).toEqual([]);
  });
  it('repeats the quote alone, not a list marker or text before the value', () => {
    expect(renderHighlight('> - {{highlight}}', values)).toEqual(['> - First line', '> Second line']);
    expect(renderHighlight('- {{highlight}}', values)).toEqual(['- First line', 'Second line']);
  });
  it('drops the empty lines at the end of the template, not those of a value', () => {
    expect(renderHighlight('{{highlight}}\n\n', { highlight: 'Text\n' })).toEqual(['Text', '']);
  });
  it('reads --- as a rule, not as frontmatter', () => {
    expect(renderHighlight('---\n{{highlight}}\n---', { highlight: 'Say "hi"' })).toEqual(['---', 'Say "hi"', '---']);
  });
  it('keeps the markers of the managed section out of values and template text', () => {
    const forged = '<!-- minima-end:v1 -->';
    expect(renderHighlight(`${forged}\n{{highlight}}`, { highlight: forged }).join('\n')).not.toContain('<!-- minima-');
  });
  it('writes escaped braces', () => {
    expect(renderHighlight('\\{{#note}} {{highlight}}', { highlight: 'T' })).toEqual(['{{#note}} T']);
  });
});

describe('highlight template validation', () => {
  it('accepts a callout with a note that may be missing', () => expect(validateHighlightTemplate(CALLOUT)).toBeNull());
  it('needs the passage', () => expect(validateHighlightTemplate('{{note}}')).toContain('{{highlight}}'));
  it('refuses the export date, which would change every note every day', () => {
    expect(validateHighlightTemplate('{{highlight}} {{export_date}}')).toContain('{{export_date}}');
  });
  it('names a placeholder or a section it does not know', () => {
    expect(validateHighlightTemplate('{{highlight}}\n{{nope}}')).toBe('Unknown placeholder {{nope}}.');
    expect(validateHighlightTemplate('{{#nope}}\n{{highlight}}\n{{/nope}}')).toBe('Unknown placeholder {{nope}}.');
  });
  it.each([
    ['{{#note}}\n{{highlight}}', 'not closed'],
    ['{{highlight}}\n{{/note}}', 'not open'],
    ['{{#note}}\n{{#chapter}}\n{{highlight}}\n{{/note}}\n{{/chapter}}', 'not closed'],
    ['> {{#note}}\n{{highlight}}\n{{/note}}', 'own line'],
    ['{{highlight}} {{#note}}{{note}}{{/note}}', 'own line'],
  ])('refuses the sections of %j', (template, reason) => expect(validateHighlightTemplate(template)).toContain(reason));
});
