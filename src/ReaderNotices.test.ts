// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ReaderNotices from './ReaderNotices.svelte';
import type { SaveStatus } from './lib/reader-session';

const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
const noop = () => {};

function html(saveStatus: SaveStatus, resumeFallback: boolean, controlsVisible: boolean): string {
  return render(ReaderNotices, {
    props: { saveStatus, resumeFallback, controlsVisible, onretry: noop, ondismissFallback: noop },
  }).body;
}

describe('ReaderNotices markup', () => {
  it('shows a role=alert notice with Retry for a failed save, even with hidden controls', () => {
    const out = html({ kind: 'failed', reason: 'storage-error' }, false, false);
    expect(out).toContain('role="alert"');
    expect(out).toMatch(/<button[^>]*>\s*Retry\s*<\/button>/);
  });

  it('shows no retry control and the saved text only when controls are visible', () => {
    const hidden = html({ kind: 'saved' }, false, false);
    expect(hidden).not.toContain('Retry');
    expect(hidden).not.toContain('role="alert"');
    expect(hidden).not.toContain('Saved');
    const visible = html({ kind: 'saved' }, false, true);
    expect(visible).toContain('Saved');
    expect(visible).not.toContain('Retry');
  });

  it('renders idle and saving lines only inside the temporary controls', () => {
    for (const kind of ['idle', 'saving'] as const) {
      expect(html({ kind }, false, false).replace(/<!--.*?-->/g, '').trim()).toBe('');
      expect(html({ kind }, false, true)).toContain('save-line');
    }
  });

  it('renders a dismissible role=status fallback notice, independent of the controls', () => {
    const out = html({ kind: 'saved' }, true, false);
    expect(out).toContain('role="status"');
    expect(out).toMatch(/<button[^>]*>\s*Dismiss\s*<\/button>/);
    expect(html({ kind: 'saved' }, false, false)).not.toContain('role="status"');
  });

  it('never moves focus on its own', () => {
    const out = html({ kind: 'failed', reason: 'unavailable' }, true, true);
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
