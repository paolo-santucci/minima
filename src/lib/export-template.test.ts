// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { placeholdersFor, renderTemplate, validateTemplate } from './export-template';

const NOTE = [
  '---', 'title: "{{title}}"', 'authors: {{authors}}', 'year: {{year}}', 'genres: {{genres}}', 'series: "{{series}}"',
  'minima_id: "{{minima_id}}"', '---', '', '# {{title}}', '', '{{highlights}}',
].join('\n');
const values = {
  title: 'Il "nome" della rosa', authors: ['Marco Moretti', 'Giovanni de Matteo'], year: '1980', genres: [], series: '',
  minima_id: 'abc', highlights: '<!-- minima-begin -->body',
};

describe('template validation', () => {
  it('accepts the default note template', () => {
    expect(validateTemplate(NOTE, 'note', 'body')).toBeNull();
    expect(placeholdersFor('quote')).toContain('quote');
  });
  it('names an unknown placeholder, or one not offered for the kind', () => {
    expect(validateTemplate('{{nope}}', 'note', 'body')).toContain('{{nope}}');
    expect(validateTemplate('{{quote}}', 'note', 'body')).toContain('{{quote}}');
    expect(validateTemplate('{{title', 'quote', 'body')).toContain('not closed');
  });
  it('needs {{highlights}} once, alone on its line, outside the frontmatter', () => {
    expect(validateTemplate('# {{title}}', 'note', 'body')).toContain('exactly once');
    expect(validateTemplate('{{highlights}}\n{{highlights}}', 'note', 'body')).toContain('exactly once');
    expect(validateTemplate('text {{highlights}}', 'note', 'body')).toContain('own line');
    expect(validateTemplate('---\nx: {{highlights}}\n---\n{{highlights}}', 'note', 'body')).toContain('own line');
  });
  it('limits |link to linkable placeholders and title templates to one line without blocks', () => {
    expect(validateTemplate('{{title|link}}\n{{highlights}}', 'note', 'body')).toContain('|link');
    expect(validateTemplate('{{authors|bold}}\n{{highlights}}', 'note', 'body')).toContain('modifier');
    expect(validateTemplate('a\nb', 'note', 'title')).toContain('single line');
    expect(validateTemplate('{{quote}}', 'quote', 'title')).toContain('file name');
  });
});

describe('template rendering', () => {
  it('renders lists as YAML sequences, empty lists as [], and escapes quoted frontmatter values', () => {
    const out = renderTemplate(NOTE, 'body', values);
    expect(out).toContain('title: "Il \\"nome\\" della rosa"');
    expect(out).toContain('authors:\n  - "Marco Moretti"\n  - "Giovanni de Matteo"\nyear: 1980');
    expect(out).toContain('genres: []');
    expect(out).toContain('series: ""');
    expect(out.endsWith('<!-- minima-begin -->body')).toBe(true);
  });
  it('wraps list items in sanitized wikilinks and never renders an empty link', () => {
    const t = '---\nauthors: {{authors|link}}\npublisher: "{{publisher|link}}"\ncover: "{{cover|link}}"\n---\n{{highlights}}';
    const out = renderTemplate(t, 'body', { authors: ['Marco [Moretti]|#1', ''], publisher: '', cover: 'Covers/a b.jpg', highlights: '' });
    expect(out).toContain('authors:\n  - "[[Marco Moretti1]]"\n');
    expect(out).toContain('publisher: ""');
    expect(out).toContain('cover: "[[a b.jpg]]"');
  });
  it('joins lists with commas elsewhere and neutralizes Minima markers in a body', () => {
    expect(renderTemplate('By {{authors}} {{note}}', 'body', { authors: ['A', 'B'], note: '<!-- minima-end:v1 -->' }))
      .toBe('By A, B &lt;!-- minima-end:v1 -->');
  });
  it('writes a literal {{ for an escaped brace and an empty string for a missing value', () => {
    expect(renderTemplate('\\{{x}} [{{subtitle}}]', 'body', {})).toBe('{{x}} []');
  });
  it('renders a title as a safe file name stem', () => {
    expect(renderTemplate('{{title}} - {{author}}', 'title', { title: 'A/B: C', author: 'Eco' })).toBe('A_B__C_-_Eco');
    expect(renderTemplate('{{subtitle}}', 'title', {})).toBe('');
  });
});
