/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { closeSettings, openSettings, openSyncPanel, openSyncSetup, settingsPage } from './support/sync-ui';

/**
 * Appearance, accessibility, size and timing checks of the surfaces the Settings page
 * adds: the page, its synchronization sub-page, the Disconnect dialog and the cloud
 * status panel, in Paper, Night and E-ink at phone width (spec FR-35, NFR-02, NFR-03,
 * NFR-04, NFR-07, EC-27, EC-28, EC-30).
 *
 * Scope: Chromium and WebKit on the Linux CI host, native layer mocked. Not a device
 * WebView run and not a screen-reader pass. Italian rendering is not testable here
 * (OQ-20) and is covered by the localization checks of the plan.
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
const DESTINATION = 'https://dav.example.test/books';
const CATEGORIES = ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'];

/**
 * The native mock: a verified, consented WebDAV connection with a completed run, so the
 * page shows the provider row, the "Last synchronized" row and Disconnect. Any command
 * the library does not need throws, so a new caller fails here instead of passing silently.
 */
async function installConnectedMock(page: Page, appearance: AppearanceName) {
  await page.addInitScript(({ book, categories, destination, appearance }) => {
    localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance, followSystem: false }));
    const provider = { kind: 'webdav', destination, verification: 'verified', active: true, appKey: null, webdavAuthMode: 'basic', credentialPresent: true };
    const consent = { destination, disclosureVersion: 4, categories };
    const lastSuccess = { scope: { configurationId: 'configuration-1', kind: 'webdav', destination }, completedAt: new Date().toISOString() };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          switch (command) {
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return [book];
            case 'supports_obsidian_file_export': return false;
            case 'read_sync_settings': return { secureStorage: 'available', provider, consent, lastSuccess, admissionWatermark: '0' };
            case 'settings_load': return [];
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
            case 'upload_cover_object': return { status: 'no-thumbnail' };
            case 'download_cover_object': return { status: 'held' };
            case 'cancel_remote_download': return { status: 'not-running' };
            default: throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, { book: BOOK, categories: CATEGORIES, destination: DESTINATION, appearance });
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

const SURFACES = ['settings page', 'sync sub-page', 'disconnect dialog', 'cloud panel'] as const;
type Surface = typeof SURFACES[number];
const slug = (surface: Surface) => surface.replace(/[ -]/g, '_');

/** Opens one of the four surfaces and returns the locator that holds it. */
async function openSurface(page: Page, surface: Surface): Promise<Locator> {
  if (surface === 'settings page') { await openSettings(page); return settingsPage(page); }
  if (surface === 'sync sub-page') { await openSyncSetup(page); return settingsPage(page); }
  if (surface === 'cloud panel') { await openSyncPanel(page); return page.locator('div.sync-panel'); }
  await openSettings(page);
  await settingsPage(page).getByRole('button', { name: 'Disconnect', exact: true }).click();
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

    test('should_colour_Disconnect_as_the_appearance_specifies_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openSettings(page);
      const style = await settingsPage(page).getByRole('button', { name: 'Disconnect', exact: true })
        .evaluate(el => ({ color: getComputedStyle(el).color, weight: Number(getComputedStyle(el).fontWeight) }));
      expect(style.color).toBe(DISCONNECT[appearance].color);
      expect(style.weight).toBeGreaterThanOrEqual(DISCONNECT[appearance].minWeight);
    });

    test('should_run_no_animation_on_the_page_sub_page_and_dialog_under_reduced_motion_in_' + appearance, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openLibrary(page, appearance);
      const running = (root: Locator) => root.evaluate(el => el.getAnimations({ subtree: true }).length);
      await openSettings(page);
      expect(await running(settingsPage(page)), 'settings page').toBe(0);
      await openSyncSetup(page);
      expect(await running(settingsPage(page)), 'sub-page').toBe(0);
      await closeSettings(page);
      await openSettings(page);
      await settingsPage(page).getByRole('button', { name: 'Disconnect', exact: true }).click();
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

  test('should_paint_the_sync_sub_page_in_black_and_white_with_no_shadow', async ({ page }) => {
    await openLibrary(page, 'eink');
    await openSurface(page, 'sync sub-page');
    const result = await painted(page);
    expect(result.colours.filter(value => !allowed.includes(value))).toEqual([]);
    expect(result.shadows).toEqual([]);
  });

  test('should_draw_the_gear_and_the_row_chevron_at_a_1_9_px_stroke', async ({ page }) => {
    await openLibrary(page, 'eink');
    const gear = await page.getByRole('button', { name: 'Settings', exact: true }).locator('svg').evaluate(svg => getComputedStyle(svg).strokeWidth);
    await openSettings(page);
    const chevron = await settingsPage(page).locator('button.settings-row > svg').evaluate(svg => getComputedStyle(svg).strokeWidth);
    expect([gear, chevron]).toEqual(['1.9px', '1.9px']);
  });
});

test.describe('rows follow radius.control in Paper and Night (FR-35)', () => {
  for (const appearance of ['paper', 'night'] as const) {
    test('should_round_the_settings_rows_with_radius_control_in_' + appearance, async ({ page }) => {
      await openLibrary(page, appearance);
      await openSettings(page);
      const radii = await settingsPage(page).evaluate(root => {
        const probe = document.createElement('i');
        probe.style.borderTopLeftRadius = 'var(--radius-control)';
        root.append(probe);
        const token = getComputedStyle(probe).borderTopLeftRadius;
        probe.remove();
        return { token, rows: Array.from(root.querySelectorAll('button.settings-row')).map(row => getComputedStyle(row).borderTopLeftRadius) };
      });
      expect(radii.token).not.toBe('0px');
      expect(radii.rows).toEqual([radii.token]);
    });
  }
});

test.describe('200% root text size (NFR-03)', () => {
  for (const width of [360, 390]) {
    test('should_keep_rows_apart_with_a_trailing_centred_chevron_and_no_clipped_label_at_' + width + '_px', async ({ page }) => {
      await openLibrary(page, 'paper', width);
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      await openSettings(page);
      const layout = await settingsPage(page).evaluate(root => {
        const rect = (el: Element) => el.getBoundingClientRect();
        const rows = Array.from(root.querySelectorAll('.settings-row')).map(rect);
        const overlaps = rows.flatMap((a, i) => rows.slice(i + 1).filter(b => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5).map(() => i));
        const row = root.querySelector('button.settings-row')!;
        const text = rect(row.querySelector('.settings-row-text')!);
        const chevron = rect(row.querySelector(':scope > svg')!);
        const box = rect(row);
        const labels = Array.from(root.querySelectorAll('.settings-row-text, .settings-row-text > *, .settings-danger, h2, h3'));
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
