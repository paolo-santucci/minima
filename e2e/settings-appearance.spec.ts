/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { closeSettings, cloudRow, openConnect, openRemovedBooks, openService, openSettings, openSyncMenu, openSyncPanel, settingsPage } from './support/sync-ui';
import { EXPORT, SETTINGS, SETTINGS_SECTIONS } from './support/names';

/**
 * Appearance, accessibility, size and timing checks of the surfaces the Settings page
 * adds: the page, the Synchronization menu and the pages under it, the Disconnect dialog and the
 * sync details, in Paper, Night and E-ink at phone width (spec FR-35, NFR-02, NFR-03,
 * NFR-04, NFR-07, EC-27, EC-28, EC-30).
 *
 * Scope: Chromium and WebKit on the Linux CI host, native layer mocked. Not a device
 * WebView run and not a screen-reader pass. The Italian
 * interface has its own spec, `italian.spec.ts`.
 *
 * axe-core is not a dependency of this repository, and a dependency change is outside
 * this spec's scope, so accessibilityViolations runs the structural rules the Settings
 * surfaces can break (accessible names, dialog names, duplicate ids, images without a
 * text alternative) in the page itself. Contrast is asserted separately for the rules
 * the spec names (focus ring, Disconnect colour).
 */

type AppearanceName = 'paper' | 'night' | 'eink';
const APPEARANCES: AppearanceName[] = ['paper', 'night', 'eink'];

/** The Disconnect colour per appearance (bible §4.1) and the font weight floor. */
const DISCONNECT: Record<AppearanceName, { color: string; minWeight: number }> = {
  paper: { color: 'rgb(158, 47, 34)', minWeight: 400 }, // #9E2F22
  night: { color: 'rgb(240, 160, 143)', minWeight: 400 }, // #F0A08F
  eink: { color: 'rgb(0, 0, 0)', minWeight: 600 }, // #000000, weight 600 or more
};

const BOOK = { id: 'a'.repeat(64), title: 'Local title', author: 'Author', filename: 'a.epub' };

/** A removed book: a retained native row or a journal-only tombstone (bible 6.8, Removed books). */
interface RemovedSeed { title: string; author: string; filename: string; source: 'native' | 'journal' }

/** Two removed books, one of each source, one without an author, so the page shows a count and the level a list. */
const REMOVED: RemovedSeed[] = [
  { title: 'Removed alpha', author: 'Alpha Author', filename: 'alpha.epub', source: 'journal' },
  { title: 'Removed beta', author: '', filename: 'beta.epub', source: 'native' },
];
const DESTINATION = 'https://dav.example.test/books';
const CATEGORIES = ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'];

/**
 * The native mock: a verified, consented WebDAV connection with a completed run, so the
 * menu shows the cloud in use, and its page the last synchronization and Disconnect. Any command
 * the library does not need throws, so a new caller fails here instead of passing silently.
 */
async function installConnectedMock(page: Page, appearance: AppearanceName) {
  await page.addInitScript(({ book, categories, destination, appearance, removed }) => {
    localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance, followSystem: false }));
    const provider = { kind: 'webdav', destination, verification: 'verified', active: true, appKey: null, webdavAuthMode: 'basic', credentialPresent: true };
    const consent = { destination, disclosureVersion: 4, categories };
    const lastSuccess = { scope: { configurationId: 'configuration-1', kind: 'webdav', destination }, completedAt: new Date().toISOString() };
    const idOf = (index: number) => String(index + 1).padStart(64, '0');
    const operationId = (index: number) => '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0');
    const valueOf = (seed: RemovedSeed) => ({
      title: seed.title, author: seed.author, filename: seed.filename, subtitle: null, titleSort: seed.title,
      authors: seed.author === '' ? [] : [{ name: seed.author, sort: seed.author }], published: null, series: null,
      seriesIndex: null, publisher: null, language: null, isbn10: null, isbn13: null, subjects: [], pages: null,
    });
    // Each removed book is a live book operation and a tombstone over it, the shape the native removal writes.
    const operations = removed.flatMap((seed, index) => [
      { kind: 'book', id: operationId(100 + index * 2), bookId: idOf(7000 + index), parents: [], value: valueOf(seed) },
      { kind: 'book', id: operationId(101 + index * 2), bookId: idOf(7000 + index), parents: [operationId(100 + index * 2)], value: null },
    ]);
    const journal = JSON.stringify({ version: 1, deviceId: '00000000-0000-4000-8000-000000000001', observed: {}, journal: { version: 2, operations } });
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          switch (command) {
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return [book];
            case 'take_highlight_link': return null;
            case 'supports_obsidian_file_export': return false;
            case 'read_sync_settings': return { secureStorage: 'available', provider, consent, lastSuccess, admissionWatermark: '0' };
            case 'settings_load': return [];
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
            case 'upload_cover_object': return { status: 'no-thumbnail' };
            case 'download_cover_object': return { status: 'held' };
            case 'cancel_remote_download': return { status: 'not-running' };
            case 'read_sync_snapshot': return { revision: 1, document: journal, pending: null };
            case 'list_materialization_catalog':
              return {
                revision: 1,
                pendingCapture: false,
                items: removed.flatMap((seed, index) => seed.source === 'native'
                  ? [{
                      metadata: { id: idOf(7000 + index), title: seed.title, author: seed.author, filename: seed.filename },
                      content: { kind: 'absent', generation: 0 }, removed: true, recoverability: { kind: 'missing' },
                    }]
                  : []),
              };
            case 'read_reading_state_v2': return null;
            case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
            case 'release_book_lease': return { released: true };
            // Every Restore is refused, so the failure line can be measured; a restore that works is the settings-page spec's.
            case 'restore_sync_publication': return { kind: 'refused', reason: 'stale-review' };
            case 'settings_load': return [];
            case 'read_vault': return { supported: true, name: 'Reading', reachable: true, folderPicker: true };
            default: throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, { book: BOOK, categories: CATEGORIES, destination: DESTINATION, appearance, removed: REMOVED });
}

async function openLibrary(page: Page, appearance: AppearanceName, width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await installConnectedMock(page, appearance);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-appearance', appearance);
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
}

/** One named finding, so a failure says which element broke which rule. */
type Finding = { element: string; rule: string };

/**
 * Structural accessibility rules, evaluated in the page over the visible content of one
 * surface (the stand-in for axe, see the file header). Empty when the surface passes.
 */
async function accessibilityViolations(surface: Locator): Promise<Finding[]> {
  return surface.evaluate(root => {
    const found: { element: string; rule: string }[] = [];
    const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
    const describe = (el: Element) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '');
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && !el.closest('[hidden]') && getComputedStyle(el).visibility !== 'hidden';
    };
    const nameOf = (el: Element) => {
      const by = el.getAttribute('aria-labelledby');
      if (by) return clean(by.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' '));
      const labels = (el as HTMLInputElement).labels;
      return clean(el.getAttribute('aria-label') ?? (labels && labels.length ? Array.from(labels).map(l => l.textContent).join(' ') : el.textContent));
    };
    const scope = [root, ...Array.from(root.querySelectorAll('*'))];
    for (const el of scope.filter(visible)) {
      if (el.matches('button, a[href], select, input:not([type=hidden]), textarea, [role=button]') && !nameOf(el)) {
        found.push({ element: describe(el), rule: 'interactive element without an accessible name' });
      }
      if (el.matches('dialog, [role=dialog]') && !nameOf(el)) found.push({ element: describe(el), rule: 'dialog without an accessible name' });
      if (el.matches('img') && !el.hasAttribute('alt')) found.push({ element: describe(el), rule: 'image without a text alternative' });
    }
    const ids = scope.map(el => el.id).filter(Boolean);
    for (const id of new Set(ids.filter((id, n) => ids.indexOf(id) !== n))) found.push({ element: '#' + id, rule: 'duplicate id' });
    return found;
  });
}

/** The interactive elements of one surface whose box is smaller than the touch target. */
async function undersizedControls(surface: Locator, minimum = 48): Promise<Finding[]> {
  return surface.evaluate((root, min) => {
    const out: { element: string; rule: string }[] = [];
    for (const el of Array.from(root.querySelectorAll('button, a[href], select, textarea, input:not([type=hidden])'))) {
      // A checkbox or radio is operated through its label, which carries the target.
      const target = el.matches('input[type=checkbox], input[type=radio]') ? el.closest('label') ?? el : el;
      const box = target.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || el.closest('[hidden]')) continue;
      if (box.width < min - 0.5 || box.height < min - 0.5) {
        out.push({ element: el.tagName.toLowerCase() + '.' + String(el.className) + ' "' + (el.textContent ?? '').trim() + '"', rule: Math.round(box.width) + ' x ' + Math.round(box.height) });
      }
    }
    return out;
  }, minimum);
}

const SURFACES = ['settings page', 'sync menu', 'service page', 'connect page', 'removed books level', 'disconnect dialog', 'cloud panel'] as const;
type Surface = typeof SURFACES[number];
const slug = (surface: Surface) => surface.replace(/[ -]/g, '_');

/** Opens one of the surfaces and returns the locator that holds it. */
async function openSurface(page: Page, surface: Surface): Promise<Locator> {
  if (surface === 'settings page') { await openSettings(page); return settingsPage(page); }
  if (surface === 'sync menu') { await openSyncMenu(page); return settingsPage(page); }
  if (surface === 'service page') { await openService(page); return settingsPage(page); }
  if (surface === 'connect page') { await openConnect(page, 'webdav'); return settingsPage(page); }
  if (surface === 'removed books level') { await openRemovedBooks(page); return settingsPage(page); }
  if (surface === 'cloud panel') { await openSyncPanel(page); return page.locator('div.sync-panel'); }
  await openService(page);
  await settingsPage(page).locator('[data-opener="disconnect"]').click();
  const dialog = page.locator('dialog.confirm-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The focus ring of the control a Tab reaches inside the surface, and its contrast against what it is drawn on. */
async function focusRing(page: Page, root: Locator) {
  for (let step = 0; step < 8; step += 1) {
    await page.keyboard.press('Tab');
    const reached = await root.evaluate(el => el.contains(document.activeElement) && document.activeElement !== el && document.activeElement!.matches('button, select, input, a[href]'));
    if (reached) break;
  }
  return root.evaluate(surface => {
    const channel = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    const luminance = (css: string) => {
      const [r, g, b] = (css.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const el = document.activeElement as HTMLElement;
    const style = getComputedStyle(el);
    const probe = document.createElement('i');
    probe.style.color = getComputedStyle(document.querySelector('main')!).getPropertyValue('--page-accent');
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    // The ring is drawn on the nearest opaque background behind the control.
    let background = 'rgba(0, 0, 0, 0)';
    // An outset ring is drawn on the surface around the control; an inset one on the control itself.
    for (let node: HTMLElement | null = parseFloat(style.outlineOffset) >= 0 ? el.parentElement : el; node && /, 0\)$|transparent/.test(background); node = node.parentElement) background = getComputedStyle(node).backgroundColor;
    const a = luminance(style.outlineColor); const b = luminance(background);
    return { inside: surface.contains(el), style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor, accent, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
  });
}

for (const appearance of APPEARANCES) {
  test.describe('Settings surfaces in ' + appearance + ' at 390 px', () => {
    for (const surface of SURFACES) {
      test('should_have_no_structural_accessibility_violations_on_the_' + slug(surface) + '_in_' + appearance, async ({ page }) => {
        await openLibrary(page, appearance);
        const root = await openSurface(page, surface);
        expect(await accessibilityViolations(root)).toEqual([]);
      });

      test('should_make_every_control_of_the_' + slug(surface) + '_at_least_48_by_48_in_' + appearance, async ({ page }) => {
        await openLibrary(page, appearance);
        const root = await openSurface(page, surface);
        expect(await undersizedControls(root)).toEqual([]);
      });

      test('should_draw_the_focus_ring_of_the_' + slug(surface) + '_in_the_focus_token_at_3_to_1_in_' + appearance, async ({ page }) => {
        await openLibrary(page, appearance);
        const root = await openSurface(page, surface);
        const ring = await focusRing(page, root);
        expect(ring).toMatchObject({ inside: true, style: 'solid' });
        expect(ring.width).toBeGreaterThanOrEqual(2);
        expect(ring.color).toBe(ring.accent);
        expect(ring.ratio).toBeGreaterThanOrEqual(3);
      });
    }

    test('should_draw_the_row_of_the_books_in_page_ink_with_a_muted_count_and_chevron_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openSyncMenu(page);
      const row = cloudRow(page);
      const [ink, muted] = [await tokenColour(settingsPage(page), '--page-ink'), await tokenColour(settingsPage(page), '--page-ink-muted')];

      const painted = await row.evaluate(element => {
        const style = (el: Element) => getComputedStyle(el);
        return {
          title: style(element.querySelector('.settings-row-text > span')!).color,
          count: style(element.querySelector('.settings-detail')!).color,
          countSize: style(element.querySelector('.settings-detail')!).fontSize,
          countText: element.querySelector('.settings-detail')!.textContent,
          chevron: style(element.querySelector(':scope > svg')!).color,
          minHeight: element.getBoundingClientRect().height,
        };
      });

      expect(painted).toMatchObject({ title: ink, count: muted, countSize: '14px', countText: SETTINGS.shelfCounts(0, 0), chevron: muted });
      expect(painted.minHeight).toBeGreaterThanOrEqual(47.5);
    });

    test('should_draw_the_export_section_with_a_muted_label_and_a_rule_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openSettings(page);
      const [muted, rule] = [await tokenColour(settingsPage(page), '--page-ink-muted'), await tokenColour(settingsPage(page), '--page-rule')];

      const sections = await settingsPage(page).locator('section.settings-section').evaluateAll(list => list.slice(1, 2).map(section => {
        const label = getComputedStyle(section.querySelector('h3')!);
        return {
          heading: section.querySelector('h3')!.textContent,
          label: { color: label.color, transform: label.textTransform, weight: label.fontWeight, size: label.fontSize },
          rule: getComputedStyle(section).borderTopColor,
        };
      }));

      expect(sections).toEqual([{
        heading: EXPORT.section,
        label: { color: muted, transform: 'none', weight: '600', size: '14px' },
        rule,
      }]);
    });

    test('should_draw_the_removed_books_rows_and_their_restore_in_the_chrome_tokens_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openRemovedBooks(page);
      const [ink, muted, accent] = [
        await tokenColour(settingsPage(page), '--page-ink'), await tokenColour(settingsPage(page), '--page-ink-muted'), await tokenColour(settingsPage(page), '--page-accent'),
      ];

      const rows = await settingsPage(page).getByRole('listitem').evaluateAll(items => items.map(item => {
        const restore = item.querySelector('button')!;
        const author = item.querySelector('.settings-detail');
        const probe = document.createElement('i');
        probe.style.borderTopLeftRadius = 'var(--radius-control)';
        item.append(probe);
        const radius = getComputedStyle(probe).borderTopLeftRadius;
        probe.remove();
        return {
          title: getComputedStyle(item.querySelector('.settings-row-text > span')!).color,
          author: author === null ? null : getComputedStyle(author).color,
          restore: getComputedStyle(restore).color,
          restoreWeight: Number(getComputedStyle(restore).fontWeight),
          rowRadius: getComputedStyle(item).borderTopLeftRadius,
          radius,
        };
      }));

      expect(rows.map(row => [row.title, row.author, row.restore])).toEqual([
        [ink, muted, accent], [ink, null, accent],
      ]);
      expect(rows.every(row => row.restoreWeight >= 600 && row.rowRadius === row.radius && row.radius !== '0px')).toBe(true);
    });

    test('should_draw_the_restore_failure_line_in_the_danger_tone_without_a_box_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openRemovedBooks(page);
      await removedRestore(page).first().click();
      const alert = settingsPage(page).getByRole('alert');
      await expect(alert).toHaveText(SETTINGS.restoreFailed);
      // E-ink has no hue: the line is ink there (the settings-failure rule), and Paper and Night use the danger token.
      const expected = await tokenColour(settingsPage(page), appearance === 'eink' ? '--page-ink' : '--page-danger');

      const style = await alert.evaluate(element => ({ color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor, border: getComputedStyle(element).borderTopWidth }));

      expect(style).toEqual({ color: expected, background: 'rgba(0, 0, 0, 0)', border: '0px' });
    });

    test('should_colour_Disconnect_as_the_appearance_specifies_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openService(page);
      const style = await settingsPage(page).locator('[data-opener="disconnect"]')
        .evaluate(el => ({ color: getComputedStyle(el).color, weight: Number(getComputedStyle(el).fontWeight) }));
      expect(style.color).toBe(DISCONNECT[appearance].color);
      expect(style.weight).toBeGreaterThanOrEqual(DISCONNECT[appearance].minWeight);
    });

    test('should_run_no_animation_on_the_pages_and_dialog_under_reduced_motion_in_' + appearance, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openLibrary(page, appearance);
      const running = (root: Locator) => root.evaluate(el => el.getAnimations({ subtree: true }).length);
      await openSettings(page);
      expect(await running(settingsPage(page)), 'settings page').toBe(0);
      await openSyncMenu(page);
      expect(await running(settingsPage(page)), 'menu').toBe(0);
      await openConnect(page, 'webdav');
      expect(await running(settingsPage(page)), 'connect page').toBe(0);
      await closeSettings(page);
      await openService(page);
      await settingsPage(page).locator('[data-opener="disconnect"]').click();
      await expect(page.locator('dialog.confirm-dialog')).toBeVisible();
      expect(await running(page.locator('dialog.confirm-dialog')), 'disconnect dialog').toBe(0);
    });
  });
}

test.describe('E-ink only black and white, no shadows, 1.9 px strokes (FR-35)', () => {
  /** Every colour and shadow painted by the Settings page and the confirmation dialog, when open. */
  const painted = (page: Page) => page.evaluate(() => {
    const colours = new Set<string>(); const shadows = new Set<string>();
    const roots = Array.from(document.querySelectorAll('dialog.settings-page, dialog.confirm-dialog'));
    for (const el of roots.flatMap(root => [root, ...Array.from(root.querySelectorAll('*'))])) {
      const style = getComputedStyle(el);
      for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.outlineColor]) colours.add(value);
      if (style.boxShadow !== 'none') shadows.add(style.boxShadow);
    }
    return { colours: [...colours], shadows: [...shadows] };
  });
  const allowed = ['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'];

  test('should_paint_the_settings_page_and_the_disconnect_dialog_in_black_and_white_with_no_shadow', async ({ page }) => {
    await openLibrary(page, 'eink');
    await openSurface(page, 'disconnect dialog');
    const result = await painted(page);
    expect(result.colours.filter(value => !allowed.includes(value))).toEqual([]);
    expect(result.shadows).toEqual([]);
  });

  for (const surface of ['sync menu', 'service page', 'connect page'] as const) {
    test('should_paint_the_' + slug(surface) + '_in_black_and_white_with_no_shadow', async ({ page }) => {
      await openLibrary(page, 'eink');
      await openSurface(page, surface);
      const result = await painted(page);
      expect(result.colours.filter(value => !allowed.includes(value))).toEqual([]);
      expect(result.shadows).toEqual([]);
    });
  }

  test('should_draw_the_gear_and_the_row_chevron_at_a_1_9_px_stroke', async ({ page }) => {
    await openLibrary(page, 'eink');
    const gear = await page.getByRole('button', { name: 'Settings', exact: true }).locator('svg').evaluate(svg => getComputedStyle(svg).strokeWidth);
    await openSyncMenu(page);
    // The books and the two clouds each end with a chevron.
    const chevrons = await settingsPage(page).locator('button.settings-row > svg:last-child').evaluateAll(svgs => svgs.map(svg => getComputedStyle(svg).strokeWidth));
    expect([gear, ...chevrons]).toEqual(['1.9px', '1.9px', '1.9px', '1.9px']);
  });
});

test.describe('E-ink Removed books level and Restore failure (FR-35)', () => {
  test('should_paint_the_removed_books_level_and_the_restore_alert_in_black_and_white_with_no_shadow', async ({ page }) => {
    await openLibrary(page, 'eink');
    await openRemovedBooks(page);
    await removedRestore(page).first().click();
    await expect(settingsPage(page).getByRole('alert')).toHaveText(SETTINGS.restoreFailed);

    const result = await page.evaluate(() => {
      const colours = new Set<string>(); const shadows = new Set<string>();
      const root = document.querySelector('dialog.settings-page')!;
      for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
        const style = getComputedStyle(el);
        for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.outlineColor]) colours.add(value);
        if (style.boxShadow !== 'none') shadows.add(style.boxShadow);
      }
      return { colours: [...colours], shadows: [...shadows] };
    });

    expect(result.colours.filter(value => !['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'].includes(value))).toEqual([]);
    expect(result.shadows).toEqual([]);
  });
});

/** The Restore controls of the open Removed books level. */
const removedRestore = (page: Page) => settingsPage(page).getByRole('button', { name: SETTINGS.restore, exact: true });

/** The colour a design token resolves to inside `root`, so an assertion names the token, not its Paper hex. */
async function tokenColour(root: Locator, token: string): Promise<string> {
  return root.evaluate((element, name) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(' + name + ')';
    element.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);
}

test.describe('rows follow radius.control in Paper and Night (FR-35)', () => {
  for (const appearance of ['paper', 'night'] as const) {
    test('should_round_the_settings_rows_with_radius_control_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openSyncMenu(page);
      const radii = await settingsPage(page).evaluate(root => {
        const probe = document.createElement('i');
        probe.style.borderTopLeftRadius = 'var(--radius-control)';
        root.append(probe);
        const token = getComputedStyle(probe).borderTopLeftRadius;
        probe.remove();
        return { token, rows: Array.from(root.querySelectorAll('button.settings-row')).map(row => getComputedStyle(row).borderTopLeftRadius) };
      });
      expect(radii.token).not.toBe('0px');
      // The books and the two clouds.
      expect(radii.rows).toEqual([radii.token, radii.token, radii.token]);
    });
  }
});

test.describe('200% root text size (NFR-03)', () => {
  for (const [width, surface] of [360, 390].flatMap(width => (['settings page', 'sync menu', 'service page'] as const).map(surface => [width, surface] as const))) {
    test('should_keep_rows_apart_with_a_trailing_centred_chevron_and_no_clipped_label_on_the_' + slug(surface) + '_at_' + width + '_px', async ({ page }) => {
      await openLibrary(page, 'paper', width);
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      await openSurface(page, surface);
      const layout = await settingsPage(page).evaluate(root => {
        const rect = (el: Element) => el.getBoundingClientRect();
        const rows = Array.from(root.querySelectorAll('.settings-row')).map(rect);
        const overlaps = rows.flatMap((a, i) => rows.slice(i + 1).filter(b => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5).map(() => i));
        const row = root.querySelector('button.settings-row')!;
        const text = rect(row.querySelector('.settings-row-text')!);
        const chevron = rect(row.querySelector(':scope > svg:last-child')!);
        const box = rect(row);
        const labels = Array.from(root.querySelectorAll('.settings-row-text, .settings-row-text > *, .settings-danger, .sync-title, .sync-text, dt, dd, h2, h3'));
        // Width only: a heading's line box is a rounded fraction of a pixel shorter than its glyphs and is not a clip.
        return {
          overlaps,
          trailing: chevron.left >= text.right - 0.5 && chevron.right <= box.right + 0.5,
          centred: Math.abs((chevron.top + chevron.height / 2) - (box.top + box.height / 2)) <= 1,
          clipped: labels.filter(el => el.scrollWidth > el.clientWidth + 1 || rect(el).left < -0.5 || rect(el).right > window.innerWidth + 0.5).map(el => el.tagName + '.' + el.className + ' "' + el.textContent + '"'),
          pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(layout).toEqual({ overlaps: [], trailing: true, centred: true, clipped: [], pageOverflow: false });
    });
  }
});

test.describe('200% root text size, Removed books and the inert sections (NFR-03)', () => {
  /** What breaks when text is doubled: overlapping or clipped lines, a control pushed past the edge, a sideways scroll. */
  const layoutOf = (root: Locator, selector: string) => root.evaluate((dialog, rowSelector) => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const rows = Array.from(dialog.querySelectorAll(rowSelector)).map(rect);
    const overlaps = rows.flatMap((a, i) => rows.slice(i + 1).filter(b => a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5).map(() => i));
    const labels = Array.from(dialog.querySelectorAll('.settings-row-text, .settings-row-text > *, h2, h3, .settings-note'));
    // A control's label may be wider than its box when the row is crowded; what matters is that it stays clear of the title.
    const crowded = Array.from(dialog.querySelectorAll(rowSelector)).flatMap(row => {
      const button = row.matches('[role=listitem]') ? row.querySelector('button') : null;
      if (!button) return [];
      const range = document.createRange();
      range.selectNodeContents(button);
      const label = range.getBoundingClientRect();
      const title = rect(row.querySelector('.settings-row-text > span')!);
      const touches = label.left < title.right - 0.5 && label.right > title.left + 0.5 && label.top < title.bottom - 0.5 && label.bottom > title.top + 0.5;
      return touches || label.left < -0.5 || label.right > window.innerWidth + 0.5 ? [button.textContent] : [];
    });
    return {
      rows: rows.length,
      overlaps,
      crowded,
      clipped: labels.filter(el => el.scrollWidth > el.clientWidth + 1 || rect(el).left < -0.5 || rect(el).right > window.innerWidth + 0.5).map(el => el.tagName + ' "' + el.textContent + '"'),
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  }, selector);

  for (const width of [360, 390]) {
    test('should_keep_the_removed_books_rows_whole_and_inside_the_screen_at_' + width + '_px', async ({ page }) => {
      await openLibrary(page, 'paper', width);
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      await openRemovedBooks(page);

      expect(await layoutOf(settingsPage(page), '[role=listitem]')).toEqual({ rows: REMOVED.length, overlaps: [], crowded: [], clipped: [], pageOverflow: false });
    });

    test('should_keep_the_sections_whole_and_inside_the_screen_at_' + width + '_px', async ({ page }) => {
      await openLibrary(page, 'paper', width);
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      await openSettings(page);

      expect(await layoutOf(settingsPage(page), 'section.settings-section')).toEqual({ rows: SETTINGS_SECTIONS.length + 2, overlaps: [], crowded: [], clipped: [], pageOverflow: false });
    });
  }
});

test.describe('motion on the Removed books level', () => {
  test('should_run_no_animation_on_the_removed_books_level_under_reduced_motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openLibrary(page, 'paper');
    await openRemovedBooks(page);

    expect(await settingsPage(page).evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  });
});

test.describe('open timing (NFR-02, OQ-21)', () => {
  test('should_record_the_gear_to_page_time_over_20_activations_and_warn_above_100_ms', async ({ page }, testInfo) => {
    await openLibrary(page, 'paper');
    const samples = await page.evaluate(async () => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const out: number[] = [];
      for (let n = 0; n < 20; n += 1) {
        const start = performance.now();
        (document.querySelector('button[aria-label="Settings"]') as HTMLButtonElement).click();
        for (let guard = 0; !document.querySelector('dialog.settings-page[open]'); guard += 1) { if (guard > 120) throw new Error('page did not open at ' + n); await frame(); }
        out.push(performance.now() - start);
        (document.querySelector('dialog.settings-page button[aria-label="Back"]') as HTMLButtonElement).click();
        // The page unmounts after its close event; the next activation waits for that, as a user's next tap would.
        for (let guard = 0; document.querySelector('dialog.settings-page'); guard += 1) { if (guard > 120) throw new Error('page did not close at ' + n); await frame(); }
      }
      return out;
    });
    const sorted = [...samples].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
    // A measurement, not a gate: shared CI hosts make a hard bound flaky (OQ-21).
    testInfo.annotations.push({ type: 'gear-open-p95-ms', description: p95.toFixed(1) });
    console.log('gear to Settings page, 20 activations (' + testInfo.project.name + '): p95 ' + p95.toFixed(1) + ' ms; max ' + sorted[sorted.length - 1].toFixed(1) + ' ms; host: linux browser preview');
    if (p95 > 100) {
      testInfo.annotations.push({ type: 'warning', description: 'p95 ' + p95.toFixed(1) + ' ms is above the 100 ms target (OQ-21); recorded, not failed' });
      console.warn('WARNING: gear open p95 ' + p95.toFixed(1) + ' ms exceeds 100 ms (OQ-21)');
    }
    expect(samples).toHaveLength(20);
  });
});
