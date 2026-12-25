// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

// Vitest has no DOM: the component is compiled and its structure asserted; behaviour is covered by e2e.
const source = readFileSync(new URL('./SelectionBar.svelte', import.meta.url), 'utf8');
const markup = source.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');

describe('SelectionBar.svelte', () => {
  it('compiles without warnings', () => {
    const result = compile(source, { filename: 'SelectionBar.svelte', generate: 'client' });
    expect(result.warnings.map(w => w.code + ': ' + w.message)).toEqual([]);
  });

  it('is a horizontal toolbar named by the catalog', () => {
    expect(markup).toContain('role="toolbar"');
    expect(markup).toContain('aria-label={strings.barLabel}');
    expect(markup).toContain('aria-orientation="horizontal"');
    expect(markup).toMatch(/class="selection-bar"/);
  });

  it('draws one named icon button per action, never taking the selection', () => {
    expect(markup).toMatch(/{#each actions as action/);
    expect(markup).toContain('class="icon-button"');
    expect(markup).toContain('aria-label={label(action)}');
    expect(markup).toMatch(/title=\{fine \? label\(action\) : undefined\}/);
    expect(markup).toMatch(/onpointerdown=\{e => e\.preventDefault\(\)\}/);
    for (const key of ['strings.highlight', 'strings.addNote', 'strings.editNote', 'strings.remove']) {
      expect(source).toContain(key);
    }
  });

  it('places itself with placeSelectionBar and offers no export', () => {
    expect(source).toContain('placeSelectionBar');
    expect(source).not.toMatch(/export[ -]quote|Export quote/i);
  });

  it('carries no colour or px literal', () => {
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/rgba?\(|hsla?\(/);
    expect(source).not.toMatch(/\d\s*px\b/);
  });

  it('declares exactly four actions', () => {
    const decl = source.match(/export type SelectionBarAction\s*=([^;]+);/);
    expect(decl).not.toBeNull();
    const members = [...decl![1].matchAll(/'([^']+)'/g)].map(m => m[1]);
    expect(members).toEqual(['highlight', 'add-note', 'edit-note', 'remove']);
  });
});
