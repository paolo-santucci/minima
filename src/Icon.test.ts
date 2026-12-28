// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Icon, { type IconName } from './Icon.svelte';
import { cssVariables } from './lib/appearance';

const source = readFileSync(new URL('./Icon.svelte', import.meta.url), 'utf8');

/** Renders one glyph by name. The name is typed, so a name outside the union is a type error. */
const icon = (name: IconName): string => render(Icon, { props: { name } }).body;

/** Renders a name the union does not allow, to pin the mark the component still draws for it. */
const outside = (name: string): string => render(Icon, { props: { name: name as IconName } }).body;

/** The strokes a glyph draws, in document order. */
const strokes = (body: string): string[] =>
  [...body.matchAll(/<path\b[^>]*?\bd="([^"]*)"/g)].map((match) => match[1]);

/** Every name the family already had, so a new glyph can be compared with the whole set. */
const FAMILY = [
  'library', 'contents', 'highlights', 'appearance', 'export', 'import', 'obsidian',
  'settings', 'sync', 'close', 'view', 'back', 'forward', 'check',
] as const satisfies readonly IconName[];

/** The four sheet-row icons of the book actions (spec §5.1.5, bible §6.6). */
const SHEET_ICONS = ['trash', 'cloud-off', 'clear', 'edit'] as const satisfies readonly IconName[];
const sync = (mark: 'none' | 'synced' | 'syncing' | 'attention') => render(Icon, { props: { name: 'sync', mark } }).body;
/** The path data the mark adds inside the cloud, which every other state lacks. */
const markPaths = (mark: 'synced' | 'syncing' | 'attention') =>
  [...sync(mark).matchAll(/<path d="([^"]*)"/g)].map(match => match[1]).slice(1);

describe('sync cloud marks (bible §5)', () => {
  it('draws the cloud alone when there is no state to show', () => {
    expect([...sync('none').matchAll(/<path /g)]).toHaveLength(1);
  });

  it('gives each state its own shape, so no state depends on colour', () => {
    const [synced, syncing, attention] = (['synced', 'syncing', 'attention'] as const).map(markPaths);
    expect(new Set([synced.join(), syncing.join(), attention.join()]).size).toBe(3);
  });

  it('draws syncing as two opposed arrows and attention as a bar and a dot, never both as rows of dots', () => {
    const [syncing] = markPaths('syncing');
    // Two arrows, each a shaft and a head.
    expect(syncing.match(/M/g)).toHaveLength(4);
    expect(syncing).not.toContain('.01');
    const [attention] = markPaths('attention');
    expect(attention).toMatch(/^M12 [\d.]+v[\d.]+M12 [\d.]+h\.01$/);
  });

  it('makes the exclamation mark heavier than the other marks so it reads at 24 px', () => {
    expect(sync('attention')).toContain('stroke-width="2.4"');
    expect(sync('syncing')).not.toContain('stroke-width');
  });
});

describe('icon sizes (bible §2, §5)', () => {
  it('follows the OS text size up to three quarters of the 48 px target, which stays in CSS px', () => {
    const style = source.slice(source.indexOf('<style>'));
    expect(style).toContain('min(1.5rem, calc(var(--minima-touch-target) * .75))');
    expect(style).not.toMatch(/font[^;]*\d+px|(?:width|height): *\d+px/);
  });
});

describe('forward chevron (bible §5)', () => {
  const html = (name: 'forward' | 'back' | 'settings') => render(Icon, { props: { name } }).body;
  it('is one 24 px line drawing in currentColor, hidden from assistive technology', () => {
    const body = html('forward');
    expect(body.match(/<svg /g)).toHaveLength(1);
    expect(body).toContain('viewBox="0 0 24 24"');
    expect(body).toContain('stroke="currentColor"');
    expect(body).toContain('fill="none"');
    expect(body).toContain('aria-hidden="true"');
  });

  it('mirrors the back chevron rather than repeating it', () => {
    const path = (name: 'forward' | 'back') => html(name).match(/<path d="([^"]*)"/)?.[1];
    expect(path('forward')).toBe('M9 5l7 7-7 7');
    expect(path('forward')).not.toBe(path('back'));
    expect(html('forward').match(/<path /g)).toHaveLength(1);
  });

  it('leaves the six-tooth settings gear as it was', () => {
    const body = html('settings');
    expect(body.match(/<svg /g)).toHaveLength(1);
    // Each tooth is one rounded outline segment ending in a Q corner pair; six teeth, six "Q... L" runs.
    const outline = body.match(/<path d="([^"]*)"/)?.[1] ?? '';
    expect(outline.match(/ L\d+\.\d+ \d+\.\d+ Q/g)?.length).toBeGreaterThanOrEqual(6);
    expect(body).toContain('<circle');
  });
});

describe('book action sheet icons (bible §5, §6.6)', () => {
  it('draws each sheet icon as one 24 px line drawing in currentColor, hidden from assistive technology', () => {
    for (const name of SHEET_ICONS) {
      const body = icon(name);
      expect(body.match(/<svg /g)).toHaveLength(1);
      expect(body).toContain('width="24"');
      expect(body).toContain('height="24"');
      expect(body).toContain('viewBox="0 0 24 24"');
      expect(body).toContain('stroke="currentColor"');
      expect(body).toContain('fill="none"');
      expect(body).toContain('aria-hidden="true"');
    }
  });

  it('draws them as strokes only, with no text of their own', () => {
    for (const name of SHEET_ICONS) {
      const body = icon(name);
      expect(body).not.toContain('<text');
      // Nothing but the strokes survives once the tags are gone.
      expect(body.replace(/<[^>]*>/g, '').trim()).toBe('');
    }
  });

  it('gives each sheet icon its own strokes, different from every other glyph in the family', () => {
    for (const name of SHEET_ICONS) {
      const mine = strokes(icon(name));
      expect(mine.length).toBeGreaterThan(0);
      for (const other of [...FAMILY, ...SHEET_ICONS]) {
        if (other === name) continue;
        const theirs = strokes(icon(other));
        expect(mine.join('|'), `${name} must differ from ${other}`).not.toBe(theirs.join('|'));
        for (const stroke of mine) {
          expect(theirs, `${name} must not reuse a stroke of ${other}`).not.toContain(stroke);
        }
      }
    }
  });

  it('takes the stroke width from the appearance, so E-ink draws it at 1.9 px', () => {
    expect(cssVariables('eink')['--icon-stroke']).toBe('1.9');
    expect(cssVariables('paper')['--icon-stroke']).toBe('1.5');
    expect(cssVariables('night')['--icon-stroke']).toBe('1.5');
    // The glyphs carry no width of their own, so the appearance decides it.
    const style = source.slice(source.indexOf('<style>'));
    expect(style).toContain('stroke-width: var(--icon-stroke, 1.5)');
    for (const name of SHEET_ICONS) expect(icon(name)).not.toContain('stroke-width');
  });

  it('leaves the existing names drawing what they drew', () => {
    for (const name of FAMILY) expect(icon(name).length).toBeGreaterThan(0);
    expect(icon('close')).toContain('M7 7l10 10M17 7L7 17');
    expect(icon('sync')).toContain('M7 18.5h10a4 4 0 0 0 .6-7.95');
  });

  it('keeps the union closed: a name outside it still draws the close mark', () => {
    expect(outside('not-a-glyph')).toBe(icon('close'));
  });
});

describe('reading action icons highlight and note (bible §5, §6.4)', () => {
  const READING = ['highlight', 'note'] as const satisfies readonly IconName[];

  it('draws each as one 24 px svg in currentColor, hidden from assistive technology, with no colour literal', () => {
    for (const name of READING) {
      const body = icon(name);
      expect(body.match(/<svg /g), name).toHaveLength(1);
      expect(body).toContain('viewBox="0 0 24 24"');
      expect(body).toContain('stroke="currentColor"');
      expect(body).toContain('aria-hidden="true"');
      expect(body).not.toContain('#');
      expect(body).not.toContain('<text');
    }
  });

  it('draws highlight as a tint behind a serif a and a solid underline, and note as a quill over a dotted underline', () => {
    const highlight = icon('highlight');
    for (const part of ['tint', 'serif-a', 'underline']) expect(highlight).toMatch(new RegExp('class="' + part + '[ "]'));
    const note = icon('note');
    expect(note).toContain('stroke-dasharray');
    expect(note).not.toMatch(/class="tint[ "]/);
  });

  it('draws the letter in every appearance and drops only the tint in E-ink', () => {
    const style = source.slice(source.indexOf('<style>'));
    expect(style).not.toMatch(/\.serif-a[^{]*\{[^}]*display: none/);
    expect(style).toMatch(/\.serif-a \{ fill: currentColor; stroke: none/);
    expect(style).toMatch(/\[data-appearance="eink"\][^{]*\.tint[^{]*\{[^}]*display: none/);
    for (const name of READING) expect(icon(name)).not.toContain('stroke-width');
  });

  it('differs from every other glyph and leaves trash drawing', () => {
    for (const name of READING) {
      const mine = strokes(icon(name)).join('|');
      for (const other of [...FAMILY, ...SHEET_ICONS]) {
        expect(mine, name + ' vs ' + other).not.toBe(strokes(icon(other)).join('|'));
      }
    }
    expect(icon('trash')).toContain('M6 7l1 13h10l1-13');
  });
});
