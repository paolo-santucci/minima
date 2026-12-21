// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import BookCover from './BookCover.svelte';

const source = readFileSync(new URL('./BookCover.svelte', import.meta.url), 'utf8');
const html = (props: Record<string, unknown>) => render(BookCover, { props: { title: 'Frankenstein', author: 'Mary Shelley', ...props } }).body;

describe('typographic cover (bible §6.6, §10)', () => {
  it('sets the book\'s language on the cover so its title can hyphenate at syllables', () => {
    expect(html({ language: 'en-GB' })).toContain('lang="en-GB"');
  });

  it('marks the language unknown where the book has none, so it does not inherit the interface\'s', () => {
    expect(html({})).toContain('lang=""');
    expect(html({ language: null })).toContain('lang=""');
  });

  it('draws no language on a cover image, which has no text of its own', () => {
    expect(html({ src: 'blob:cover', language: 'en' })).not.toContain('lang=');
  });

  it('wraps between words first and hyphenates after that, rather than breaking inside a word anywhere', () => {
    expect(source).toMatch(/hyphens: auto/);
    expect(source).toMatch(/text-wrap: balance/);
    expect(source).not.toMatch(/word-break: *break-all/);
    expect(source).not.toMatch(/overflow-wrap: *anywhere/);
  });

  it('sizes its text in rem, so it follows the OS text size (bible §2), and never past what the frame holds', () => {
    expect(source.match(/font:[^;]*min\([\d.]+rem, [\d.]+cqw\)/g)).toHaveLength(2);
    const style = source.slice(source.indexOf('<style>'));
    expect(style).not.toMatch(/font[^;]*\d+px/);
  });
});
