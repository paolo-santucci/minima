/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame, type Locator } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { cardNotes, deleteCard, highlightSelection, writeCardNote } from './support/annotation';

/**
 * Keyboard-only accessibility walkthrough of the Linux browser preview.
 *
 * Scope: Chromium and WebKit on the Linux CI host. This is not a screen-reader
 * pass and not installed-device evidence: VoiceOver, TalkBack, NVDA and Orca
 * walkthroughs are recorded as OPEN and are never claimed here. A 48 CSS px
 * minimum touch target is adopted on every platform and asserted here for
 * buttons, selects, text inputs, ranges, textareas and radio rows, together with
 * the overlaps the reader layout must avoid at that size. CANON GAP: no ui-design-bible exists, so the existing
 * src/style.css conventions apply.
 */

const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-a11y-fixture</dc:identifier><dc:title>Accessible Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>Reading is the quiet beginning.</p><p>' + 'word '.repeat(400) + '</p></body></html>'),
}));

/** A book with one short section per title, for lists longer than a screen. */
const chaptersFixture = (titles: string[]) => {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-a11y-long</dc:identifier><dc:title>Long Fixture</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
      + titles.map((_, n) => '<item id="s' + n + '" href="s' + n + '.xhtml" media-type="application/xhtml+xml"/>').join('')
      + '</manifest><spine>' + titles.map((_, n) => '<itemref idref="s' + n + '"/>').join('') + '</spine></package>'),
    'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>'
      + titles.map((title, n) => '<li><a href="s' + n + '.xhtml">' + title + '</a></li>').join('') + '</ol></nav></body></html>'),
  };
  titles.forEach((title, n) => { files['s' + n + '.xhtml'] = strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + title + '</title></head><body><h1>' + title + '</h1><p>' + 'word '.repeat(50) + '</p></body></html>'); });
  return Buffer.from(zipSync(files));
};

/** One interactive element that failed an accessibility rule, named for the report. */
type Violation = { element: string; rule: string };

/** One measured control: the CSS-px box of an interactive element. */
type Measure = { element: string; width: number; height: number };

const STATUS = /(min left in chapter|End of chapter|Chapter time unavailable)/;

/**
 * Reports, for the element that currently has focus, whether its accessible name
 * contains its visible text and whether it shows a non-zero focus indicator.
 * The name is the simplified computation the controls in scope need: aria-labelledby,
 * aria-label, an associated label, then the text content. The check is evaluated in
 * the page so it sees the computed style of the real focused element.
 */
async function inspectFocused(page: Page): Promise<{ element: string; name: string; text: string; outlineWidth: number; outlineStyle: string; tag: string } | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el === document.documentElement) return null;
    const describe = (node: Element) => node.tagName.toLowerCase() + (node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).join('.') : '');
    const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
    const labelledby = el.getAttribute('aria-labelledby');
    const labels = (el as HTMLInputElement).labels ? Array.from((el as HTMLInputElement).labels ?? []).map(l => l.textContent) : [];
    const name = clean(
      labelledby ? labelledby.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' ')
        : el.getAttribute('aria-label') ?? (labels.length ? labels.join(' ') : el.textContent));
    const style = getComputedStyle(el);
    return {
      element: describe(el) + ' "' + (clean(el.textContent) || el.getAttribute('aria-label') || '') + '"',
      name,
      text: ['BUTTON', 'A'].includes(el.tagName) ? clean(el.textContent) : '',
      outlineWidth: parseFloat(style.outlineWidth),
      outlineStyle: style.outlineStyle,
      tag: el.tagName.toLowerCase(),
    };
  });
}

const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Rules for one focused element; empty when it passes. */
function violationsOf(info: NonNullable<Awaited<ReturnType<typeof inspectFocused>>>): Violation[] {
  const found: Violation[] = [];
  if (!info.name) found.push({ element: info.element, rule: 'empty accessible name' });
  // Spoken words are compared, so punctuation and the breaks between lines do not count (WCAG 2.5.3).
  else if (info.text && !words(info.name).includes(words(info.text))) {
    found.push({ element: info.element, rule: 'accessible name "' + info.name + '" does not contain visible text "' + info.text + '"' });
  }
  if (!(info.outlineWidth > 0) || info.outlineStyle === 'none') {
    found.push({ element: info.element, rule: 'no focus indicator (outline ' + info.outlineStyle + ' ' + info.outlineWidth + 'px)' });
  }
  return found;
}

/**
 * Presses Tab until the focus has visited every reachable control or returned to
 * one already seen, collecting the violations of each. Keyboard only: no pointer.
 * The visited list names each element so the caller can assert coverage.
 */
async function walkTabOrder(page: Page): Promise<{ visited: string[]; violations: Violation[] }> {
  const visited: string[] = [];
  const violations: Violation[] = [];
  // Stop on a node already walked: several controls have the same description.
  await page.evaluate(() => document.querySelectorAll('[data-walked]').forEach(node => node.removeAttribute('data-walked')));
  for (let step = 0; step < 60; step += 1) {
    await page.keyboard.press('Tab');
    const info = await inspectFocused(page);
    if (!info) continue;
    // The publication host is the book, not an application control: its own
    // accessibility is the publication's and is recorded as open, not asserted here.
    if (info.tag === 'foliate-view') continue;
    const walked = await page.evaluate(() => {
      const node = document.activeElement!;
      const seen = node.hasAttribute('data-walked');
      node.setAttribute('data-walked', '');
      return seen;
    });
    if (walked) break;
    visited.push(info.element);
    violations.push(...violationsOf(info));
  }
  return { visited, violations };
}

/** Presses Tab until the focused element satisfies the predicate; fails by naming the target. */
/** The keyboard way into the reading controls (bible §6.2): Enter on the focus-only toggle. */
const revealControls = (page: Page) => page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');

async function tabTo(page: Page, label: string, matches: (element: string) => boolean) {
  for (let step = 0; step < 60; step += 1) {
    await page.keyboard.press('Tab');
    const info = await inspectFocused(page);
    if (info && matches(info.element)) return;
  }
  throw new Error('Keyboard focus never reached: ' + label);
}

/** Measures every visible reader and library control against the computed token. */
async function measureControls(page: Page): Promise<{ token: number; measures: Measure[] }> {
  return page.evaluate(() => {
    const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--minima-touch-target'));
    const measures: { element: string; width: number; height: number }[] = [];
    for (const el of Array.from(document.querySelectorAll('button, select, input, textarea'))) {
      // A radio or checkbox keeps its native size; its enclosing label is the target.
      const choice = el.matches('input[type=radio], input[type=checkbox]');
      const box = ((choice ? el.closest('label') : null) ?? el).getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      const record = {
        element: el.tagName.toLowerCase() + ' "' + (el.textContent?.trim() || el.getAttribute('aria-label') || '').slice(0, 40) + '"',
        width: Math.round(box.width * 10) / 10,
        height: Math.round(box.height * 10) / 10,
      };
      measures.push(record);
    }
    return { token, measures };
  });
}

/** Highlights one paragraph of the fixture, so the Highlights panel holds a quote and a note field. */
async function createHighlight(page: Page) {
  const frame = await publicationFrame(page, 'Reading is the quiet beginning.');
  await frame.getByText('Reading is the quiet beginning.').evaluate(el => {
    const doc = el.ownerDocument; const range = doc.createRange(); range.selectNodeContents(el);
    const selection = doc.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
    doc.dispatchEvent(new Event('selectionchange'));
  });
  await highlightSelection(page, 'enter');
}

async function publicationFrame(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try {
        if (await candidate.getByText(text, { exact: true }).isVisible()) { found = candidate; return true; }
      } catch { /* a paginator frame may have been replaced */ }
    }
    return false;
  }, { message: 'Find publication text: ' + text, timeout: 15000 }).toBe(true);
  if (!found) throw new Error('Publication frame missing');
  return found;
}

/** Opens the fixture and returns the chapter-time control; the file chooser is the one pointerless gap. */
async function openFixture(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeVisible();
  // Keyboard-only: the header's sync icon, then the import action, lead the tab order and are operable by name.
  await page.keyboard.press('Tab');
  const syncFocus = await inspectFocused(page);
  expect(syncFocus?.name).toBe('Synchronize now');
  expect(violationsOf(syncFocus!)).toEqual([]);
  await page.keyboard.press('Tab');
  const importFocus = await inspectFocused(page);
  expect(importFocus?.name).toBe('Import EPUB');
  expect(violationsOf(importFocus!)).toEqual([]);
  // The operating-system file chooser cannot be driven by Playwright keys; the selection is injected.
  await page.locator('input[type=file]').setInputFiles({ name: 'a11y.epub', mimeType: 'application/epub+zip', buffer: fixture() });
  const status = page.getByRole('button', { name: STATUS });
  await expect(status).toContainText('min left in chapter', { timeout: 20000 });
  await publicationFrame(page, 'Reading is the quiet beginning.');
  return status;
}

test.describe('keyboard walkthrough and accessible names', () => {
  test('the status line is named by its text and a tap switches between time and pages left', async ({ page }) => {
    const status = await openFixture(page);
    await expect(page.getByRole('button', { name: 'Toggle reading controls' })).toHaveCount(0);
    await expect(status).toHaveAccessibleName(/min left in chapter\. Show pages left$/);
    await expect(status).not.toHaveAttribute('aria-expanded', /.*/);
    // The status line no longer opens the controls (spec change 1): Enter switches its mode.
    await status.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /(pages? left in chapter|Last page of chapter)\. Show time left$/ })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(status).toHaveAccessibleName(/min left in chapter\. Show pages left$/);
  });

  test('the focus-only toggle opens the controls, reports its state and moves focus into them', async ({ page }) => {
    await openFixture(page);
    const toggle = page.getByRole('button', { name: 'Reading controls', exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toBeVisible();
    expect((await inspectFocused(page))?.name).toBe('Library');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);
  });

  test('every control reached with Tab has a named accessible name and a visible focus indicator', async ({ page }) => {
    const status = await openFixture(page);
    await revealControls(page);
    const reached: string[] = [];
    const violations: Violation[] = [];

    // Reader controls, then the Contents panel (border-less list buttons).
    await tabTo(page, 'Contents', e => e.includes('"Contents"'));
    await page.keyboard.press('Enter');
    await expect(page.locator('aside[aria-label="Contents"]')).toBeVisible();
    for (const target of ['Close', 'Chapter 1']) {
      await tabTo(page, target, e => e.includes('"' + target + '"'));
      const info = await inspectFocused(page);
      reached.push(info!.element);
      violations.push(...violationsOf(info!));
    }
    // Close the Contents panel by name with Enter. The activated button is removed and
    // WebKit then loses its sequential-focus starting point (see the dismissal test), so the
    // walkthrough restarts from the chapter-time control, which stays mounted.
    await tabTo(page, 'Close', e => e.includes('"Close"'));
    await page.keyboard.press('Enter');
    await expect(page.locator('aside[aria-label="Contents"]')).toHaveCount(0);
    await status.focus();

    // Appearance exposes the appearance and font choices, the text size and the More group.
    await tabTo(page, 'Appearance', e => e.includes('"Appearance"'));
    await page.keyboard.press('Enter');
    await expect(page.locator('aside[aria-label="Appearance"]')).toBeVisible();
    const typography = await walkTabOrder(page);
    reached.push(...typography.visited);
    violations.push(...typography.violations);
    await page.keyboard.press('Escape'); // may be consumed by the focused control; the panel is closed explicitly below
    if (await page.locator('aside[aria-label="Appearance"]').count()) {
      await tabTo(page, 'Close', e => e.includes('"Close"'));
      await page.keyboard.press('Enter');
    }
    await status.focus();

    // Highlights: create one so the quote button and its actions button are enumerated.
    await createHighlight(page);
    await status.focus(); // the activated selection button is removed; restart from a mounted control
    await tabTo(page, 'Highlights', e => e.includes('"Highlights"'));
    await page.keyboard.press('Enter');
    await expect(page.locator('aside[aria-label="Highlights"]')).toBeVisible();
    const highlights = await walkTabOrder(page);
    reached.push(...highlights.visited);
    violations.push(...highlights.violations);

    // Whole-page coverage of the named set the plan enumerates.
    expect(reached.some(e => e.includes('"Highlight actions"'))).toBe(true);
    expect(reached.some(e => e.startsWith('button.quote'))).toBe(true);
    expect(reached.some(e => e.startsWith('button.toc'))).toBe(true);
    expect(reached.some(e => e.startsWith('summary'))).toBe(true);
    expect(violations, 'controls without a name containing their text or without a focus indicator').toEqual([]);

    // The export action is reachable and operable with the keyboard alone.
    // Export lives in the book map's header (bible §6.3): Escape closes the map only, the controls stay.
    await page.keyboard.press('Escape');
    await expect(page.locator('aside.book-map')).toHaveCount(0);
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    const download = page.waitForEvent('download');
    await tabTo(page, 'Export', e => e.includes('"Export"'));
    await page.keyboard.press('Enter');
    await tabTo(page, 'Export Markdown', e => e.includes('"Export Markdown'));
    await page.keyboard.press('Enter');
    expect((await download).suggestedFilename()).toMatch(/\.md$/);
  });

  test('the library View button and every View sheet control are named and show focus', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    const view = page.getByRole('button', { name: 'View', exact: true });
    await expect(view).toBeVisible();
    await tabTo(page, 'View', e => e.startsWith('button.view-button'));
    expect(violationsOf((await inspectFocused(page))!)).toEqual([]);
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'View' });
    await expect(sheet).toBeVisible();
    // Tab stops once per radio group, on the chosen radio; the arrows reach the others.
    // Not walkTabOrder: it tells controls apart by their own text, which radios do not have.
    const reached: string[] = [];
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press('Tab');
      const info = await inspectFocused(page);
      if (!info) continue;
      expect(violationsOf(info)).toEqual([]);
      // The app's focus ring, not the WebView's own (bible §5).
      expect(info.outlineStyle, info.element).toBe('solid');
      // WebKit also stops on the sheet itself, which is named by its heading.
      if (info.tag !== 'dialog') reached.push(info.name);
    }
    expect([...new Set(reached)].sort()).toEqual(['Ascending', 'Author', 'Close', 'Publication date']);
    for (const [group, names] of [['Group by', ['Author', 'Publication year', 'Title']], ['Sort by', ['Publication date', 'Author', 'Title']], ['Order', ['Ascending', 'Descending']]] as const) {
      for (const name of names) await expect(sheet.getByRole('group', { name: group }).getByRole('radio', { name, exact: true })).toHaveCount(1);
    }
  });

  test('a control without a focus indicator makes the enumeration fail and names the element', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const bad = document.createElement('button');
      bad.className = 'fixture-no-indicator';
      bad.textContent = 'Fixture control';
      bad.setAttribute('style', 'outline: none;');
      document.body.prepend(bad);
    });
    await page.locator('.fixture-no-indicator').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const info = await inspectFocused(page);
    const found = violationsOf(info!);
    expect(found).toHaveLength(1);
    expect(found[0].element).toContain('fixture-no-indicator');
    expect(found[0].element).toContain('Fixture control');
    expect(found[0].rule).toContain('no focus indicator');
  });

  test('Escape with the highlights panel open closes it and leaves focus on a reachable control', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await tabTo(page, 'Highlights', e => e.includes('"Highlights"'));
    await page.keyboard.press('Enter');
    const panel = page.locator('aside[aria-label="Highlights"]');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    // Focus is on an element that can still be operated, not on a removed node or the document.
    const info = await inspectFocused(page);
    expect(info, 'focus must not be lost after Escape').not.toBeNull();
    expect(violationsOf(info!)).toEqual([]);
  });
});

test.describe('panel dismissal by keyboard', () => {
  test('Enter on Close dismisses the highlights panel and Tab then reaches a named control', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await tabTo(page, 'Highlights', e => e.includes('"Highlights"'));
    await page.keyboard.press('Enter');
    const panel = page.locator('aside[aria-label="Highlights"]');
    await expect(panel).toBeVisible();
    await tabTo(page, 'Close', e => e.includes('"Close"'));
    await page.keyboard.press('Enter');
    await expect(panel).toHaveCount(0);
    // The activated button was removed; within a few Tabs focus must reach a named control with a focus indicator.
    let info = null;
    for (let step = 0; step < 5 && (!info || info.tag === 'foliate-view'); step += 1) {
      await page.keyboard.press('Tab');
      info = await inspectFocused(page);
    }
    expect(info, 'focus must reach a control after the panel closes').not.toBeNull();
    expect(violationsOf(info!)).toEqual([]);
  });
});

test.describe('focus around the book map and the export sheet (bible §9.3, §11)', () => {
  test('after highlighting the focus returns to the page, not to the status line', async ({ page }) => {
    await openFixture(page);
    await createHighlight(page);
    await expect(page.locator('section.reader')).toBeFocused();
  });

  test('the map takes the focus, keeps Tab on itself while it is open and hands the focus back to its opener', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await page.locator('[data-tab="toc"]').click();
    const map = page.locator('aside.book-map');
    await expect(map).toBeFocused();
    // What the map covers is inert: the page, its focus-only buttons and the status line.
    for (const covered of ['.publication', '.reveal', '.status']) {
      expect(await page.locator(covered).evaluateAll(nodes => nodes.every(node => node.hasAttribute('inert'))), covered).toBe(true);
    }
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Tab');
      const covered = await page.evaluate(() => document.activeElement?.closest('.publication, .reveal, .status, .reader-top, .reader-tools') !== null);
      expect(covered, 'Tab must not reach what the map covers (step ' + step + ')').toBe(false);
    }
    await page.keyboard.press('Escape');
    await expect(map).toHaveCount(0);
    await expect(page.locator('[data-tab="toc"]')).toBeFocused();
  });

  for (const [width, height] of [[390, 844], [900, 700]] as const) {
    test(`at ${width} px the export sheet is a ${width < 600 ? 'bottom sheet' : 'card under Export'} and a press outside closes it`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openFixture(page);
      await revealControls(page);
      await page.locator('[data-tab="toc"]').click();
      const button = page.getByRole('button', { name: 'Export', exact: true });
      const opener = (await button.boundingBox())!;
      await button.click();
      const sheet = page.getByRole('dialog', { name: 'Export', exact: true });
      await expect(sheet.getByRole('button', { name: 'Export Markdown' })).toBeVisible();
      const box = (await sheet.boundingBox())!;
      if (width < 600) expect([box.x, box.width, Math.round(box.y + box.height)]).toEqual([0, width, height]);
      else {
        expect(box.width).toBe(384);
        expect(Math.round(box.y - opener.y - opener.height)).toBe(8);
        expect(Math.round(box.x + box.width)).toBe(Math.round(Math.min(opener.x + opener.width, width - 16)));
        expect(box.height).toBeLessThan(height / 2);
      }
      await page.mouse.click(20, height < 800 ? height - 20 : 20);
      await expect(sheet).toHaveCount(0);
      await expect(button).toBeFocused();
    });
  }

  test('the export sheet takes the focus, covers the map and returns the focus to Export when it closes', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await page.locator('[data-tab="highlights"]').click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Export', exact: true });
    await expect(sheet.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
    await expect(page.locator('aside.book-map')).toHaveAttribute('inert', '');
    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('.book-map, .publication') !== null)).toBe(false);
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('aside.book-map')).not.toHaveAttribute('inert', /.*/);
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeFocused();
  });
});

/** The boxes of every element matching a selector, as plain rectangles. */
const boxesOf = (page: Page, selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(node => {
  const { left, top, right, bottom } = node.getBoundingClientRect();
  return { left, top, right, bottom };
}));
type Box = { left: number; top: number; right: number; bottom: number };
const overlap = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
const pairwiseOverlaps = (boxes: Box[]) => boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => overlap(a, b)).map(() => i));

test.describe('under the system bars of Android', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the reading controls stay clear of bars that only the shell reports', async ({ page }) => {
    await page.addInitScript(() => {
      const request = () => window.dispatchEvent(new CustomEvent('minima-insets', { detail: { top: 24, right: 0, bottom: 48, left: 0 } }));
      Object.assign(window, { MinimaInsets: { request } });
    });
    await openFixture(page);
    await revealControls(page);
    const tabs = await boxesOf(page, '.reader-tools .tab');
    expect(tabs).toHaveLength(3);
    expect(tabs.every(tab => tab.bottom <= 844 - 48)).toBe(true);
    expect((await boxesOf(page, '.reader-top .icon-button')).every(button => button.top >= 24)).toBe(true);
    await page.locator('[data-tab="appearance"]').click();
    await expect(page.getByRole('radio', { name: 'Night' })).toBeVisible();
  });
});

test.describe('under the status bar of Android', () => {
  test.use({ viewport: { width: 390, height: 500 } });

  /** What is painted under the bar, before and after red content is scrolled beneath it. */
  const underBar = async (page: Page, selector: string) => {
    const strip = () => page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 40 } });
    const before = await strip();
    const scrolled = await page.locator(selector).evaluate(surface => {
      const filler = document.createElement('div');
      filler.style.cssText = 'height: 2000px; flex: none; background: red';
      surface.append(filler);
      surface.scrollTop = 1000;
      return surface.scrollTop;
    });
    expect(scrolled).toBe(1000);
    const after = await strip();
    await page.locator(selector).evaluate(surface => { surface.scrollTop = 0; surface.lastElementChild!.remove(); });
    return after.equals(before);
  };

  test('the scrolled library, settings and book map stay off the clock', async ({ page }) => {
    await page.addInitScript(() => {
      const request = () => window.dispatchEvent(new CustomEvent('minima-insets', { detail: { top: 40, right: 0, bottom: 0, left: 0 } }));
      Object.assign(window, { MinimaInsets: { request } });
    });
    await openFixture(page);
    await revealControls(page);
    await page.locator('[data-tab="toc"]').click();
    expect(await underBar(page, 'aside.book-map')).toBe(true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    expect(await underBar(page, '.library')).toBe(true);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    expect(await underBar(page, '.settings-page')).toBe(true);
  });
});

test.describe('200% text (WCAG 1.4.4, bible §11)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('at twice the root text size labels do not overlap, titles and rows wrap whole and nothing leaves the screen', async ({ page }) => {
    await openFixture(page);
    // The OS text scale arrives as the root font size; the page's own size is separate and unchanged.
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    await revealControls(page);
    const tabs = await boxesOf(page, '.reader-tools .tab');
    expect(tabs).toHaveLength(3);
    expect(pairwiseOverlaps(tabs), 'tab items overlap').toEqual([]);
    // Every label sits inside its own item, so no word spills into the next.
    expect(await page.locator('.reader-tools .tab').evaluateAll(items => items.every(item => {
      const label = item.lastElementChild!.getBoundingClientRect(); const box = item.getBoundingClientRect();
      return label.left >= box.left - 0.5 && label.right <= box.right + 0.5;
    }))).toBe(true);
    // The title and chapter wrap instead of being cut to one line, and the position row keeps both values.
    expect(await page.locator('.reader-title span').evaluateAll(spans => spans.every(span => span.scrollHeight <= span.clientHeight + 1 && span.scrollWidth <= span.clientWidth + 1))).toBe(true);
    expect(await page.locator('.position p:not(.save-line)').evaluate(row => row.scrollWidth <= row.clientWidth + 1)).toBe(true);
    expect(await page.locator('.position .status').evaluate(status => status.scrollHeight <= status.clientHeight + 1)).toBe(true);
    // An icon button keeps its 48 CSS px target instead of growing with the text.
    expect((await boxesOf(page, '.reader-top .icon-button'))[0].right - (await boxesOf(page, '.reader-top .icon-button'))[0].left).toBe(48);

    await page.locator('[data-tab="toc"]').click();
    const pills = await boxesOf(page, '.book-map .filters button');
    expect(pairwiseOverlaps(pills), 'filters overlap').toEqual([]);
    expect(pills.every(pill => pill.right <= 390 && pill.left >= 0)).toBe(true);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeVisible();
    const header = await boxesOf(page, '.library > header button');
    expect(pairwiseOverlaps(header), 'header buttons overlap').toEqual([]);
    expect(header.every(box => box.right <= 390 && box.left >= 0)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.locator('.library').evaluate(library => library.scrollWidth <= library.clientWidth + 1)).toBe(true);
  });
});

test.describe('touch targets (48 CSS px adopted on every platform)', () => {
  test('every library and reader control is at least the computed --minima-touch-target', async ({ page }) => {
    const status = await openFixture(page);
    const all: Measure[] = [];
    let token = 0;
    const collect = async (label: string) => {
      const result = await measureControls(page);
      token = result.token;
      all.push(...result.measures.map(m => ({ ...m, element: label + ': ' + m.element })));
    };
    await collect('reader');
    await createHighlight(page);
    await revealControls(page);
    for (const panelName of ['Contents', 'Appearance', 'Highlights']) {
      await page.getByRole('button', { name: panelName, exact: true }).click();
      await expect(page.locator('aside[aria-label="' + panelName + '"]')).toBeVisible();
      if (panelName === 'Appearance') await page.locator('summary', { hasText: 'More' }).click();
      await collect('reader ' + panelName);
      // The map covers the bar, so every panel is closed before the next one opens.
      await page.getByRole('button', { name: 'Close', exact: true }).click();
    }
    // Export is a sheet over the map, opened from the map's header.
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
    await collect('reader Export');
    await page.keyboard.press('Escape');
    // The focus comes back once the sheet is gone; an Escape before that would still be the sheet's.
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('aside.book-map')).toHaveCount(0);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeVisible();
    await collect('library');

    expect(token).toBe(48);
    console.log('touch-target minimum (adopted): ' + token + 'px; device:false; environment: linux-browser-preview');
    console.log('touch-target measured (CSS px): ' + JSON.stringify(all));

    const undersized = all.filter(m => m.width < token || m.height < token);
    expect(undersized, 'controls smaller than the computed --minima-touch-target').toEqual([]);
    // The three typography ranges, the three fonts, the two alignments, the two layouts, the three appearance choices, Follow system,
    // the three page extras, the two status line modes and the two tap zone presets
    // (both measured by their label) and the highlight card must actually have been measured.
    // Show battery is offered only where the WebView reports a level (Chromium does, WebKit doesn't).
    const battery = await page.evaluate(() => 'getBattery' in navigator) ? 1 : 0;
    expect(all.filter(m => m.element.startsWith('reader Appearance: input'))).toHaveLength(20 + battery);
    // The card on the map is one target; its note is written in the note sheet.
    expect(all.filter(m => m.element === 'reader Highlights: button "Reading is the quiet beginning."')).toHaveLength(1);
    expect(all.filter(m => m.element.startsWith('reader Highlights: textarea'))).toEqual([]);
  });
});

/** True when the topmost element at a viewport point is the target or inside it. */
async function isTopmost(target: Locator, at: 'top' | 'centre' | 'bottom'): Promise<boolean> {
  return target.evaluate((el, position) => {
    const box = el.getBoundingClientRect();
    const y = position === 'top' ? box.top + 2 : position === 'bottom' ? box.bottom - 2 : box.top + box.height / 2;
    return el.contains(document.elementFromPoint(box.left + box.width / 2, y));
  }, at);
}

async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error('Element has no box');
  return box;
}

test.describe('reader layout at the adopted touch target', () => {
  test('at 360x640 the toolbar and panel leave the status line and Library uncovered', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openFixture(page);
    await revealControls(page);
    // With the controls open the status line lives in the position row (bible §6.2).
    const status = page.locator('.position .status');
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    const panel = page.locator('aside.panel');
    await expect(panel).toBeVisible();

    for (const at of ['top', 'centre'] as const) expect(await isTopmost(status, at), 'status ' + at).toBe(true);
    const library = page.getByRole('button', { name: 'Library', exact: true });
    for (const at of ['centre', 'bottom'] as const) expect(await isTopmost(library, at), 'Library ' + at).toBe(true);
    const header = await boxOf(page.locator('.reader-top'));
    expect((await boxOf(panel)).y).toBeGreaterThanOrEqual(header.y + header.height);
  });

  test('a sheet ends above the bottom bar', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    const panel = await boxOf(page.locator('aside.panel'));
    expect(panel.y + panel.height).toBeLessThanOrEqual((await boxOf(page.locator('.reader-tools'))).y);
  });

  test('at 360x640 a second reader notice sits below the first one and its button', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');
    // Both notices need a failed save and a failed resume at once, so their markup
    // (ReaderNotices.svelte) is injected to measure the stylesheet rule alone.
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend',
        '<div class="notice reader-notice error" role="alert"><span>Reading position could not be saved.</span><button type="button">Retry</button></div>'
        + '<div class="notice reader-notice" role="status"><span>Your saved position could not be restored. The book opened at a nearby position.</span><button type="button">Dismiss</button></div>');
    });
    const first = page.locator('.reader-notice').first();
    const second = await boxOf(page.locator('.reader-notice').nth(1));
    const retry = await boxOf(first.getByRole('button'));
    const notice = await boxOf(first);
    expect(second.y).toBeGreaterThanOrEqual(retry.y + retry.height);
    expect(second.y).toBeGreaterThanOrEqual(notice.y + notice.height);
  });
});

/** The sheets that keep the page in view; Contents and Highlights open the full-screen map. */
const PANELS = ['Appearance'];

test.describe('reader layout around a wrapped toolbar', () => {
  /** Asserts that the open panel sits between the header and the toolbar. */
  async function expectPanelBetween(page: Page, label: string) {
    const panel = await boxOf(page.locator('aside.panel'));
    const header = await boxOf(page.locator('.reader-top'));
    expect(panel.y + panel.height, label + ' ends above the toolbar').toBeLessThanOrEqual((await boxOf(page.locator('.reader-tools'))).y);
    expect(panel.y, label + ' starts below the header').toBeGreaterThanOrEqual(header.y + header.height);
  }

  test('with a wrapped toolbar each panel ends where the toolbar begins', async ({ page }) => {
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      await openFixture(page);
      await revealControls(page);
      expect((await boxOf(page.locator('.reader-tools'))).height).toBeGreaterThan(1.5 * 48);
      for (const name of PANELS) {
        await page.getByRole('button', { name, exact: true }).click();
        await expectPanelBetween(page, name + ' at ' + width);
        await page.getByRole('button', { name: 'Close', exact: true }).click();
      }
    }
  });

  test('the publication box is the same with controls hidden, shown and a panel open', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openFixture(page);
    const publication = page.locator('.publication');
    const hidden = await boxOf(publication);
    await revealControls(page);
    await expect(page.locator('.reader-tools')).toBeVisible();
    expect(await boxOf(publication)).toEqual(hidden);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await expect(page.locator('aside.panel')).toBeVisible();
    expect(await boxOf(publication)).toEqual(hidden);
  });

  test('on a short screen the toolbar scrolls and the book does not grow', async ({ page }) => {
    for (const [width, height] of [[640, 320], [568, 320]]) {
      await page.setViewportSize({ width, height });
      await openFixture(page);
      const publication = page.locator('.publication');
      const hidden = await boxOf(publication);
      await revealControls(page);
      await page.getByRole('button', { name: 'Appearance', exact: true }).click();
      await expect(page.locator('aside.panel')).toBeVisible();
      const tools = page.locator('.reader-tools');
      const used = (await boxOf(page.locator('.reader-top'))).height + (await boxOf(tools)).height
        + (await boxOf(page.locator('.reader > .status'))).height;
      expect(used).toBeLessThanOrEqual((await boxOf(page.locator('.reader'))).height);
      expect(await boxOf(publication)).toEqual(hidden);
      // Whatever the cap cuts off stays reachable by scrolling.
      await expect(tools).toHaveCSS('overflow-y', 'auto');
      await expectPanelBetween(page, 'Appearance at ' + width + 'x' + height);
    }
  });
});

test.describe('book map (bible §6.3)', () => {
  test('Contents and Highlights open one full-screen map without the reader bar, and its filters switch the view', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openFixture(page);
    await createHighlight(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    const map = page.locator('aside.book-map');
    await expect(map).toHaveAttribute('aria-label', 'Contents');
    expect(await boxOf(map)).toEqual(await boxOf(page.locator('.reader')));
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Chapter 1', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(map.getByText(/^You are here · /)).toBeVisible();
    await expect(map.getByRole('button', { name: 'Reading is the quiet beginning.' })).toBeVisible();

    await map.getByRole('button', { name: 'Chapters', exact: true }).click();
    await expect(map.getByRole('button', { name: 'Reading is the quiet beginning.' })).toHaveCount(0);
    await map.getByRole('button', { name: 'Highlights', exact: true }).click();
    await expect(map).toHaveAttribute('aria-label', 'Highlights');
    await expect(map.getByRole('button', { name: 'Chapter 2', exact: true })).toHaveCount(0);

    await map.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(map).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toBeVisible();
  });

  test('in E-ink the map turns whole pages and hides the button that cannot be used', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');
    const toc = Array.from({ length: 40 }, (_, n) => 'Chapter ' + (n + 1));
    await page.locator('input[type=file]').setInputFiles({ name: 'long.epub', mimeType: 'application/epub+zip', buffer: chaptersFixture(toc) });
    await expect(page.getByRole('button', { name: STATUS })).toBeVisible({ timeout: 20000 });
    await revealControls(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.getByRole('radio', { name: 'E-ink' }).check();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Contents', exact: true }).click();

    const pager = page.getByRole('navigation', { name: 'Map pages' });
    await expect(pager).toHaveText(/^‹ Page 1 of \d+ ›$/);
    const previous = pager.getByRole('button', { name: 'Previous map page' });
    await expect(previous).toBeHidden();
    const shown = () => page.locator('.book-map .rail > li:not([hidden])').count();
    const firstPage = await shown();
    expect(firstPage).toBeLessThan(40);
    // Every row on the page fits whole inside the list.
    const fits = await page.locator('.book-map .rail').evaluate(list => Array.from(list.children)
      .filter(row => !(row as HTMLElement).hidden)
      .every(row => row.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 0.5));
    expect(fits).toBe(true);
    await pager.getByRole('button', { name: 'Next map page' }).click();
    await expect(pager).toContainText('Page 2 of');
    await expect(previous).toBeVisible();
    await expect(page.locator('.book-map')).toHaveCSS('overflow-y', 'hidden');
  });
});

test.describe('library (bible §6.6)', () => {
  test('books show as covers, and the last book read gets a Continue reading card that opens it', async ({ page }) => {
    // Records every write of the card, to see that reopening a book never blanks its saved estimate.
    await page.addInitScript(() => {
      const writes: string[] = [];
      (window as unknown as { __lastReadWrites: string[] }).__lastReadWrites = writes;
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) { if (key === 'minima.last-read.v1') writes.push(value); return set.call(this, key, value); };
    });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Continue reading' })).toHaveCount(0);
    await page.locator('input[type=file]').setInputFiles({ name: 'a11y.epub', mimeType: 'application/epub+zip', buffer: fixture() });
    await expect(page.getByRole('button', { name: STATUS })).toBeVisible({ timeout: 20000 });
    // The card keeps the estimate the status line showed (bible §6.6), so wait until there is one.
    await expect(page.getByRole('button', { name: /(min left in chapter|End of chapter)/ })).toBeVisible();
    await revealControls(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();

    const shelf = page.getByRole('list', { name: 'Library' });
    await expect(shelf.getByRole('button', { name: /Accessible Fixture/ })).toHaveCount(1);
    await expect(shelf.locator('.cover')).toHaveCount(1);
    const card = page.getByRole('button', { name: 'Continue reading' });
    await expect(card).toHaveAccessibleDescription(/Accessible Fixture.*Test Author.*Chapter 1 · (\d+ min left in chapter|End of chapter)/);
    // At 200% text and 360 px the title wraps inside the card instead of running past its edge.
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    expect(await page.locator('.continue-text strong').evaluate(title => title.scrollWidth <= title.clientWidth + 1)).toBe(true);
    expect(await page.locator('.continue').evaluate(box => box.scrollWidth <= box.clientWidth + 1)).toBe(true);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.evaluate(() => { (window as unknown as { __lastReadWrites: string[] }).__lastReadWrites.length = 0; });
    await card.click();
    await expect(page.getByRole('button', { name: STATUS })).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('button', { name: /(min left in chapter|End of chapter)/ })).toBeVisible();
    const writes = await page.evaluate(() => (window as unknown as { __lastReadWrites: string[] }).__lastReadWrites);
    expect(writes.length, 'reopening writes the card').toBeGreaterThan(0);
    expect(writes.filter(value => JSON.parse(value).minutes === null)).toEqual([]);
  });

  test('the Saved line is announced and never drawn', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await expect(page.locator('.save-line')).toHaveText('Saved');
    expect(await page.locator('.save-line').boundingBox()).toMatchObject({ width: 1, height: 1 });
  });
});

test.describe('page extras and tap zones (bible §6.5 and §9.1)', () => {
  test('the chapter title and clock appear only when chosen, and Forward anywhere turns the page from the centre', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({ name: 'long.epub', mimeType: 'application/epub+zip', buffer: chaptersFixture(['Chapter 1', 'Chapter 2', 'Chapter 3']) });
    await expect(page.getByRole('button', { name: STATUS })).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.running-head, .page-extra')).toHaveCount(0);

    await revealControls(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.locator('summary', { hasText: 'More' }).click();
    await page.getByRole('checkbox', { name: 'Show chapter title' }).check();
    await page.getByRole('checkbox', { name: 'Show clock' }).check();
    await page.getByRole('radio', { name: 'Forward anywhere' }).check();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.keyboard.press('Escape');

    const head = page.locator('.running-head');
    await expect(head).toHaveText('Chapter 1');
    await expect(page.locator('.page-extra.clock')).toHaveText(/^\d{1,2}:\d{2}/);
    const host = (await page.locator('.publication').boundingBox())!;
    await page.mouse.click(host.x + host.width / 2, host.y + host.height / 2);
    await expect(head).toHaveText('Chapter 2');
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);
    // The top band opens the controls instead.
    await page.mouse.click(host.x + host.width / 2, host.y + host.height * 0.05);
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toBeVisible();
  });
});

test.describe('motion (bible §7)', () => {
  test.use({ reducedMotion: 'no-preference' });

  const slides = (page: Page) => page.evaluate(() => (document.querySelector('foliate-view') as unknown as { renderer: Element }).renderer.hasAttribute('animated'));
  const fadeIn = (page: Page) => page.evaluate(() => ({
    token: getComputedStyle(document.querySelector('main')!).getPropertyValue('--motion-controls-in').trim(),
    animation: getComputedStyle(document.querySelector('.reader-tools')!).animationDuration,
  }));

  test('Paper fades the controls in over 120 ms and out over 80 ms, and slides the page', async ({ page }) => {
    await openFixture(page);
    expect(await slides(page)).toBe(true);
    await revealControls(page);
    expect(await fadeIn(page)).toEqual({ token: '120ms', animation: '0.12s' });
    // Let the fade in finish, then close the controls and read the running fade out in the first frame.
    await page.evaluate(() => Promise.all(document.querySelector('.reader-tools')!.getAnimations().map(animation => animation.finished)));
    const durations = await page.evaluate(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(resolve => requestAnimationFrame(resolve));
      return document.querySelector('.reader-tools')?.getAnimations().map(animation => animation.effect?.getTiming().duration) ?? null;
    });
    expect(durations).toEqual([80]);
    await expect(page.locator('.reader-tools')).toHaveCount(0);
  });

  test('E-ink has no fade and no slide', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.getByRole('radio', { name: 'E-ink' }).check();
    await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
    expect(await slides(page)).toBe(false);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.keyboard.press('Escape');
    await revealControls(page);
    expect(await fadeIn(page)).toEqual({ token: '0ms', animation: '0s' });
  });

  test('reduced motion removes the slide and the fades, also when it changes while a book is open', async ({ page }) => {
    await openFixture(page);
    expect(await slides(page)).toBe(true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(() => slides(page)).toBe(false);
    await revealControls(page);
    expect(await fadeIn(page)).toEqual({ token: '0ms', animation: '0s' });
  });
});

test.describe('system gesture inset (bible §9.2)', () => {
  test('a touch that starts in the inset neither drags nor turns the page; one from the middle drags it', async ({ page }) => {
    // Two sections, so the first page has a next page to be dragged towards.
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({ name: 'two.epub', mimeType: 'application/epub+zip', buffer: chaptersFixture(['Chapter 1', 'Chapter 2']) });
    await expect(page.getByRole('button', { name: STATUS })).toBeVisible({ timeout: 20000 });
    const frame = await publicationFrame(page, 'Chapter 1');
    const start = () => page.evaluate(() => (document.querySelector('foliate-view') as unknown as { renderer: { start: number } }).renderer.start);
    const width = await page.evaluate(() => window.innerWidth);
    const before = await start();
    /** One finger down at `from` and moved to `to`, in window coordinates, inside the page on screen. */
    const drag = async (from: number, to: number) => {
      await frame.evaluate(async ({ from, to }) => {
        const send = (type: string, x: number) => {
          const touch = { screenX: window.parent.screenX + x, screenY: 300, clientX: x, clientY: 300 };
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, { touches: { value: [touch] }, changedTouches: { value: [touch] } });
          document.body.dispatchEvent(event);
        };
        send('touchstart', from);
        await new Promise(resolve => setTimeout(resolve, 20));
        send('touchmove', to);
      }, { from, to });
      return start();
    };
    // Fingers move towards the leading edge, which drags the next page in.
    expect(await drag(10, -140), 'a start in the leading inset').toBe(before);
    expect(await drag(width - 10, width - 160), 'a start in the trailing inset').toBe(before);
    expect(await drag(width / 2, width / 2 - 150), 'a start away from the edges').toBeGreaterThan(before);
  });
});

test.describe('text scale and component specs (bible §2, §5, §6)', () => {
  test('cover text and icons follow the OS text size, while the touch target stays 48 CSS px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openFixture(page);
    await revealControls(page);
    const glyph = () => page.locator('.reader-tools .tab-icon .glyph').first().evaluate(node => node.getBoundingClientRect().width);
    expect(await glyph()).toBe(24);
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    // Three quarters of the target at most: the mark grows with the text but never fills its 48 px circle.
    expect(await glyph()).toBe(36);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeVisible();
    const sizes = () => page.evaluate(() => ({
      title: parseFloat(getComputedStyle(document.querySelector('.cover .title')!).fontSize),
      author: parseFloat(getComputedStyle(document.querySelector('.cover .author')!).fontSize),
      icon: document.querySelector('.library > header svg')!.getBoundingClientRect().width,
      target: document.querySelector('.library > header .icon-button')!.getBoundingClientRect().width,
    }));
    expect(await sizes()).toEqual({ title: 13, author: 9, icon: 24, target: 48 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    const large = await sizes();
    expect(large).toMatchObject({ icon: 36, target: 48 });
    // Cover text grows with the text size, but only as far as its frame holds it.
    expect(large.title).toBeGreaterThan(13);
    expect(large.title).toBeLessThanOrEqual(26);
    expect(large.author).toBeGreaterThan(9);
    // Every typographic cover, the Continue reading one included, shows whole lines inside its frame.
    const clipped = await page.locator('.cover .typographic').evaluateAll(covers => covers.filter(cover => {
      const title = cover.querySelector<HTMLElement>('.title')!;
      const lines = title.clientHeight / parseFloat(getComputedStyle(title).lineHeight);
      return cover.scrollHeight > cover.clientHeight + 1 || Math.abs(lines - Math.round(lines)) > .1;
    }).length);
    expect(await page.locator('.cover .typographic').count()).toBeGreaterThan(1);
    expect(clipped).toBe(0);
    expect(await page.locator('.library').evaluate(library => library.scrollWidth <= library.clientWidth + 1)).toBe(true);
  });

  test('filter pills have no border, a card shows no field, notices are rounded, and "You are here" is short', async ({ page }) => {
    await openFixture(page);
    await createHighlight(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    const map = page.locator('aside.book-map');
    await expect(map.getByText(/^You are here · .+ left$/)).toBeVisible();
    await expect(map.getByText('You are here', { exact: false })).not.toContainText('in chapter');
    for (const pill of await map.locator('.filters button').all()) await expect(pill).toHaveCSS('border-top-width', '0px');
    await map.getByRole('button', { name: 'Highlights', exact: true }).click();
    await expect(map.getByRole('textbox')).toHaveCount(0);
    await expect(map.getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await deleteCard(page);
    const toast = page.locator('.notice.annotation-toast');
    await expect(toast).toBeVisible();
    await expect(toast).toHaveCSS('border-top-left-radius', '16px');
  });

  test('a held press on a card opens its actions, a tap goes to the passage, and a note is written from the actions', async ({ page }) => {
    await openFixture(page);
    await createHighlight(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
    const quote = page.locator('.book-map .quote');
    await expect(cardNotes(page)).toHaveCount(0);
    await writeCardNote(page, 'a quiet note');
    await expect(cardNotes(page)).toHaveText('a quiet note');
    await expect(quote).toBeFocused();

    const box = await boxOf(quote);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const actions = page.getByRole('dialog', { name: 'Highlight', exact: true });
    await expect(actions).toBeVisible();
    await page.mouse.up();
    await expect(actions).toBeVisible();
    await expect(actions.getByRole('group').getByRole('button')).toHaveText(['Edit note', 'Delete']);
    await page.keyboard.press('Escape');
    await expect(actions).toHaveCount(0);
    await expect(quote).toBeFocused();
    await quote.click({ button: 'right' });
    await expect(actions).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).toHaveCount(0);

    await quote.click();
    await expect(page.locator('aside.book-map')).toHaveCount(0);
  });

  test('each chapter on the map shows its first words, and the Highlights filter leaves them out', async ({ page }) => {
    await openFixture(page);
    await createHighlight(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    const map = page.locator('aside.book-map');
    await expect(map.locator('.opening').first()).toHaveText(/^Reading is the quiet beginning/);
    await map.getByRole('button', { name: 'Highlights', exact: true }).click();
    await expect(map.locator('.opening')).toHaveCount(0);
  });

  test('the running head has a line of its own: the text starts below it and never moves with the controls', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({ name: 'long.epub', mimeType: 'application/epub+zip', buffer: chaptersFixture(['Chapter 1', 'Chapter 2']) });
    await expect(page.getByRole('button', { name: STATUS })).toBeVisible({ timeout: 20000 });
    const publication = page.locator('.publication');
    const plain = await boxOf(publication);
    await revealControls(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.locator('summary', { hasText: 'More' }).click();
    await page.getByRole('checkbox', { name: 'Show chapter title' }).check();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.keyboard.press('Escape');
    const head = page.locator('.running-head');
    await expect(head).toHaveText('Chapter 1');
    await expect(page.locator('.reader-top')).toHaveCount(0);
    const withHead = await boxOf(publication);
    const headBox = await boxOf(head);
    expect(withHead.y).toBeGreaterThanOrEqual(headBox.y + headBox.height - 0.5);
    expect(withHead.y).toBeGreaterThan(plain.y);
    // The controls come and go over the page without resizing it, so the text does not jump.
    await revealControls(page);
    expect(await boxOf(publication)).toEqual(withHead);
  });
});

test.describe('appearances (bible §4.1 and §8)', () => {
  test('E-ink paints the chrome in pure black and white only, and is remembered', async ({ page }) => {
    await openFixture(page);
    await revealControls(page);
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.getByRole('radio', { name: 'E-ink' }).check();
    await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
    await expect(page.getByRole('checkbox', { name: 'Follow system' })).not.toBeChecked();

    // Every painted colour of the chrome, the open panel included, is black or white.
    const colours = await page.evaluate(() => {
      const seen = new Set<string>();
      for (const el of [document.querySelector('main')!, ...Array.from(document.querySelectorAll('main *'))]) {
        if (el.tagName.toLowerCase() === 'foliate-view') continue;
        const style = getComputedStyle(el);
        for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.outlineColor]) seen.add(value);
      }
      return [...seen];
    });
    const allowed = ['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'];
    expect(colours.filter(value => !allowed.includes(value))).toEqual([]);

    await page.reload();
    await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
  });

  test('Follow system switches between Paper and Night with the OS scheme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(page.locator('main')).toHaveAttribute('data-appearance', 'night');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('main')).toHaveAttribute('data-appearance', 'paper');
  });
});
