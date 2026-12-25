// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import NoteSheet from './NoteSheet.svelte';
import Sheet from './Sheet.svelte';
import { annotationStrings } from './lib/strings';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const noteSource = read('./NoteSheet.svelte');
const sheetSource = read('./Sheet.svelte');
const html = () => render(NoteSheet, { props: { note: 'draft', strings: annotationStrings, onsave: () => {}, onclose: () => {} } }).body;

describe('NoteSheet markup (bible §6.4, spec §5.1 F)', () => {
  it('compiles with no warnings', () => {
    for (const [filename, source] of [['NoteSheet.svelte', noteSource], ['Sheet.svelte', sheetSource]]) {
      expect(compile(source, { filename, generate: 'client' }).warnings).toEqual([]);
    }
  });

  it('has a textarea capped at the journal note limit, named by noteLabel', () => {
    const body = html();
    expect(body).toMatch(/<textarea[^>]*maxlength="200000"/);
    expect(body).toMatch(new RegExp('<label[^>]*for="[^"]+"[^>]*>' + annotationStrings.noteLabel + '</label>'));
    expect(body).toContain('draft');
  });

  it('has a Done button named by strings.done and a title from noteTitle', () => {
    const body = html();
    expect(body).toMatch(new RegExp('<button[^>]*>' + annotationStrings.done + '</button>'));
    expect(body).toContain('>' + annotationStrings.noteTitle + '</h2>');
  });

  it('exports flush and does not normalize whitespace itself (FR-17 is saveNote\'s)', () => {
    expect(noteSource).toMatch(/export function flush\(/);
    expect(noteSource).not.toMatch(/\.trim\(/);
  });

  it('keeps the field edge at 3:1: the global page.ink-muted edge, not page.rule (WCAG 1.4.11)', () => {
    const style = noteSource.slice(noteSource.indexOf('<style>'));
    expect(style).not.toMatch(/\.note-field\s*\{[^}]*border:\s*1px solid var\(--page-rule\)/);
    expect(style).not.toMatch(/\n\s*\.note-field\s*\{[^}]*\bborder:/);
    expect(style).toMatch(/main\[data-appearance="eink"\]\)\s*\.note-field\s*\{\s*border:\s*var\(--page-edge\)/);
    expect(read('./style.css')).toMatch(/\ntextarea\s*\{[^}]*border:\s*1px solid var\(--page-ink-muted\)/);
  });

  it('is a compact, light-dismiss Sheet', () => {
    expect(noteSource).toMatch(/<Sheet[^>]*\bcompact\b/);
    expect(noteSource).toMatch(/<Sheet[^>]*\blightDismiss\b/);
  });
});

describe('Sheet additive props', () => {
  it('declares compact and lightDismiss as optional, defaulting to false', () => {
    expect(sheetSource).toMatch(/compact\?: boolean/);
    expect(sheetSource).toMatch(/lightDismiss\?: boolean/);
    expect(sheetSource).toMatch(/compact = false/);
    expect(sheetSource).toMatch(/lightDismiss = false/);
  });

  it('renders an existing caller unchanged: no compact class by default', () => {
    const props = { title: 'Appearance', closeLabel: 'Close', onclose: () => {}, children: (() => {}) as never };
    expect(render(Sheet, { props }).body).toMatch(/class="sheet"/);
    expect(render(Sheet, { props: { ...props, compact: true } }).body).toMatch(/class="sheet compact"/);
  });
});
