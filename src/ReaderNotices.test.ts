// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ReaderNotices from './ReaderNotices.svelte';
import SaveLine from './SaveLine.svelte';
import type { SaveStatus } from './lib/reader-session';

const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
const noop = () => {};

function html(saveStatus: SaveStatus, resumeFallback: boolean): string {
  return render(ReaderNotices, {
    props: { saveStatus, resumeFallback, onretry: noop, ondismissFallback: noop },
  }).body;
}
const line = (saveStatus: SaveStatus): string => render(SaveLine, { props: { saveStatus } }).body;

describe('ReaderNotices markup', () => {
  it('shows a role=alert notice with Retry for a failed save, even with hidden controls', () => {
    const out = html({ kind: 'failed', reason: 'storage-error' }, false);
    expect(out).toContain('role="alert"');
    expect(out).toMatch(/<button[^>]*>\s*Retry\s*<\/button>/);
  });

  it('draws no saved line of its own: that line sits in the controls, never over the page', () => {
    for (const kind of ['idle', 'saving', 'saved'] as const) {
      const out = html({ kind }, false);
      expect(out).not.toContain('save-line');
      expect(out).not.toContain('Retry');
      expect(out).not.toContain('role="alert"');
    }
  });

  it('says the state of the save as one quiet line, and leaves a failure to the banner', () => {
    expect(line({ kind: 'saved' })).toContain('>Saved<');
    expect(line({ kind: 'saving' })).toContain('Saving…');
    expect(line({ kind: 'idle' })).toContain('Not saved yet');
    expect(line({ kind: 'failed', reason: 'unavailable' }).replace(/<!--.*?-->/g, '').trim()).toBe('');
  });

  it('renders a dismissible role=status fallback notice, independent of the controls', () => {
    const out = html({ kind: 'saved' }, true);
    expect(out).toContain('role="status"');
    expect(out).toMatch(/<button[^>]*>\s*Dismiss\s*<\/button>/);
    expect(html({ kind: 'saved' }, false)).not.toContain('role="status"');
  });

  it('never moves focus on its own', () => {
    const out = html({ kind: 'failed', reason: 'unavailable' }, true);
    expect(out).not.toContain('autofocus');
    expect(out).not.toMatch(/tabindex="-?\d+"/);
  });
});

describe('style.css reader and library controls', () => {
  it('defines --minima-touch-target once and records it as adopted', () => {
    expect(css.match(/--minima-touch-target\s*:/g)).toHaveLength(1);
    expect(css).toMatch(/--minima-touch-target:\s*48px/);
    expect(css).toMatch(/Adopted minimum/);
    expect(css).not.toMatch(/not adopted|proposed/i);
  });

  it('takes the minimum control size from the custom property', () => {
    expect(css).toMatch(/min-height:\s*var\(--minima-touch-target\)/);
    expect(css).toMatch(/min-width:\s*var\(--minima-touch-target\)/);
    expect(css).not.toMatch(/\b44px/);
  });

  it('gives textarea and the border-less list buttons a non-zero focus outline', () => {
    for (const sel of ['textarea', '.toc', '.quote', '.status']) {
      const rule = css.split('}').find(r => r.includes(sel + ':focus-visible'));
      expect(rule, sel).toBeDefined();
      expect(rule).toMatch(/outline:\s*2px solid/);
    }
  });
});
