// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Icon from './Icon.svelte';

const source = readFileSync(new URL('./Icon.svelte', import.meta.url), 'utf8');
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
