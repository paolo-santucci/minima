// SPDX-License-Identifier: MPL-2.0
/** Text written straight into a component is shown in one language only, so none may be. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

/** Brand names, and the option names of the two providers. */
const NAMES = new Set(['minima', 'Dropbox', 'WebDAV']);
const SPOKEN_ATTRIBUTES = new Set(['aria-label', 'aria-description', 'title', 'placeholder', 'alt', 'label', 'cancelLabel', 'confirmLabel', 'closeLabel']);

type Node = { type?: string; [key: string]: unknown };

const isWords = (text: string): boolean => /\p{L}{2,}/u.test(text) && !NAMES.has(text.trim());
/** A string inside an expression counts when it reads as text: a capitalized word, or several words with one. */
const isSentence = (text: string): boolean => /^\W*\p{Lu}\p{Ll}+/u.test(text) && isWords(text);

/** The words a component's markup shows or speaks without a catalog, script and style left out. */
function untranslated(source: string): string[] {
  const found: string[] = [];
  const visit = (value: unknown, inExpression: boolean): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item, inExpression); return; }
    if (typeof value !== 'object' || value === null) return;
    const node = value as Node;
    if (node.type === 'Comment') return;
    if (node.type === 'Text' && !inExpression && isWords(String(node.data))) found.push(String(node.data).trim());
    if (node.type === 'Literal' && typeof node.value === 'string' && isSentence(node.value)) found.push(node.value);
    if (node.type === 'TemplateElement' && isSentence(String((node.value as { raw: string }).raw))) found.push(String((node.value as { raw: string }).raw));
    // The words of a style, a class, an id or a type are not text.
    if (node.type === 'StyleDirective' || (node.type === 'Attribute' && !SPOKEN_ATTRIBUTES.has(String(node.name)))) {
      visit(node.value, true);
      return;
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'parent') visit(child, inExpression);
  };
  visit(parse(source, { modern: true }).fragment, false);
  return found;
}

describe('text written into a component', () => {
  it.each([
    ['<p>Page left</p>', ['Page left']],
    ['<button aria-label="Close">×</button>', ['Close']],
    ["<p>{done ? 'Saved' : strings.saving}</p>", ['Saved']],
    ['<p>{`Page ${page}`}</p>', ['Page ']],
    ['<p class="Big text" id="note">{strings.title}</p><!-- A comment --><h1>minima</h1>', []],
  ])('is found in %s', (source, expected) => expect(untranslated(source)).toEqual(expected));

  it.each(readdirSync('src').filter((name) => name.endsWith('.svelte')))('is absent from %s', (name) => {
    expect(untranslated(readFileSync(join('src', name), 'utf8'))).toEqual([]);
  });
});
