/* SPDX-License-Identifier: MPL-2.0 */
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_SETTINGS } from '../src/lib/settings';
import { EXPORT } from './support/names';
import { closeSettings, openSettings, settingsPage } from './support/sync-ui';

/** The Obsidian, Book map and Quote export sections of Settings (bible §6.8, spec UX-017) over a native mock that keeps the settings and the vault. */
type Vault = { supported: boolean; name: string | null; reachable: boolean; folderPicker: boolean };
const NONE: Vault = { supported: true, name: null, reachable: false, folderPicker: false };
const READING: Vault = { supported: true, name: 'Reading', reachable: true, folderPicker: true };

interface Options {
  vault?: Vault;
  /** What the vault picker answers; null is a cancel. */
  picked?: Vault | null;
  /** What the picker inside the vault answers. */
  subfolder?: string | { code: string };
  /** The folders inside each folder of the vault; none by default. */
  folders?: Record<string, string[]>;
  failSave?: boolean;
  /** A phone: no save dialog, a share sheet instead. */
  mobile?: boolean;
  appearance?: string;
}

async function start(page: Page, options: Options = {}) {
  await page.addInitScript(options => {
    if (options.appearance) localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: options.appearance, followSystem: false }));
    const stored: Record<string, string> = {};
    let vault = options.vault;
    Object.assign(window, {
      isTauri: true,
      __stored: stored,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: Record<string, any> = {}) => {
          switch (command) {
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return [];
            case 'read_sync_settings': return { secureStorage: 'available', provider: null };
            case 'supports_obsidian_file_export': return !options.mobile;
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
            case 'read_vault': return vault;
            case 'choose_vault_folder':
              if (options.picked) vault = options.picked;
              return options.picked ?? null;
            case 'choose_vault_subfolder':
              if (typeof options.subfolder === 'object') throw options.subfolder;
              return options.subfolder ?? null;
            case 'list_vault_folders': return options.folders?.[args.folder] ?? [];
            case 'settings_load': return Object.entries(stored).map(([key, value]) => ({ key, value }));
            case 'settings_save':
              if (options.failSave) throw { code: 'storage-error' };
              stored[args.key] = args.value;
              return null;
            default: throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, { vault: NONE, ...options });
  await page.goto('/');
  await openSettings(page);
}

/** Placeholders and the reset stand in every export section, so each control is looked up in its own. */
const section = (page: Page, name: string) => settingsPage(page).getByRole('region', { name, exact: true });
const field = (page: Page, name: string, of?: string) => {
  const place = of ? section(page, of) : settingsPage(page);
  // A folder inside the vault completes from a list, so its field is a combobox.
  return place.getByRole('textbox', { name, exact: true }).or(place.getByRole('combobox', { name, exact: true }));
};
/** Both the notes and the map have a covers folder. */
const noteCovers = (page: Page) => field(page, EXPORT.coversFolder, EXPORT.section);
const button = (page: Page, name: string, of = EXPORT.section) => section(page, of).getByRole('button', { name, exact: true });
const stored = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.entries((window as unknown as { __stored: Record<string, string> }).__stored).map(([key, value]) => [key, JSON.parse(value)])));

test('the folders wait for a vault, and choosing one enables them', async ({ page }) => {
  await start(page, { picked: READING });
  await expect(field(page, EXPORT.vaultFolder)).toHaveValue(EXPORT.notChosen);
  await expect(field(page, EXPORT.notesFolder)).toBeDisabled();
  await expect(noteCovers(page)).toBeDisabled();
  await button(page, EXPORT.chooseFor(EXPORT.vaultFolder)).click();
  await expect(field(page, EXPORT.vaultFolder)).toHaveValue('Reading');
  await expect(field(page, EXPORT.notesFolder)).toBeEnabled();
});

test('a cancelled picker keeps the vault, and one that is gone asks to be chosen again', async ({ page }) => {
  await start(page, { vault: { ...READING, reachable: false }, picked: null });
  await expect(settingsPage(page).getByRole('alert')).toHaveText(EXPORT.vaultUnreachable);
  await button(page, EXPORT.chooseFor(EXPORT.vaultFolder)).click();
  await expect(field(page, EXPORT.vaultFolder)).toHaveValue('Reading');
});

test('values save as they are typed and are there when Settings opens again', async ({ page }) => {
  await start(page, { vault: READING });
  await field(page, EXPORT.notesFolder).pressSequentially('Books/Notes');
  await field(page, EXPORT.noteTitleTemplate).fill('{{title}}');
  await expect.poll(() => stored(page)).toEqual({ 'obsidian.notesFolder': 'Books/Notes', 'obsidian.noteTitleTemplate': '{{title}}' });
  await closeSettings(page);
  await openSettings(page);
  await expect(field(page, EXPORT.notesFolder)).toHaveValue('Books/Notes');
  await expect(field(page, EXPORT.noteTitleTemplate)).toHaveValue('{{title}}');
});

const FOLDERS = { '': ['Attachments', 'Reading', 'My reading'], Reading: ['Notes', 'Covers'] };
const suggestions = (page: Page) => settingsPage(page).getByRole('listbox').getByRole('option');

test('a folder is completed from those of the vault, one level at a time', async ({ page }) => {
  await start(page, { vault: READING, folders: FOLDERS });
  const notes = field(page, EXPORT.notesFolder);
  await notes.click();
  await expect(suggestions(page)).toHaveText(['Attachments', 'My reading', 'Reading']);
  await notes.pressSequentially('read');
  await expect(suggestions(page)).toHaveText(['Reading', 'My reading']);
  await suggestions(page).first().click();
  await expect(notes).toHaveValue('Reading');
  await expect(notes).toBeFocused();
  await suggestions(page).filter({ hasText: 'Notes' }).click();
  await expect(notes).toHaveValue('Reading/Notes');
  await expect(suggestions(page)).toHaveCount(0);
  await expect.poll(() => stored(page)).toEqual({ 'obsidian.notesFolder': 'Reading/Notes' });
});

test('the suggestions work from the keyboard, and Escape closes only them', async ({ page }) => {
  await start(page, { vault: READING, folders: FOLDERS });
  const covers = noteCovers(page);
  await covers.focus();
  await expect(covers).toHaveAttribute('aria-expanded', 'true');
  await covers.press('ArrowUp');
  await expect(suggestions(page).last()).toHaveAttribute('aria-selected', 'true');
  await covers.press('Enter');
  await expect(covers).toHaveValue('Reading');
  await expect(suggestions(page)).toHaveText(['Reading/Covers', 'Reading/Notes']);
  await covers.press('Escape');
  await expect(covers).toHaveAttribute('aria-expanded', 'false');
  await expect(settingsPage(page)).toBeVisible();
  await covers.press('ArrowDown');
  await expect(suggestions(page)).toHaveCount(2);
  await covers.press('Tab');
  await expect(suggestions(page)).toHaveCount(0);
});

test.describe('on Android', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 915 }, userAgent: 'Mozilla/5.0 (Linux; Android 16; wv) Chrome/140.0.0.0 Mobile' });

  test('the suggestions show above the on-screen keyboard, which covers the lower half', async ({ page }) => {
    await start(page, { vault: READING, folders: FOLDERS });
    await field(page, EXPORT.notesFolder).tap();
    await expect(suggestions(page)).toHaveCount(3);
    const lowerEdge = () => suggestions(page).last().evaluate(option => option.getBoundingClientRect().bottom / innerHeight);
    await expect.poll(lowerEdge).toBeLessThan(.5);
    await expect(settingsPage(page).getByText(EXPORT.notesFolder, { exact: true })).toBeInViewport();
    await suggestions(page).filter({ hasText: 'Attachments' }).tap();
    await expect(field(page, EXPORT.notesFolder)).toHaveValue('Attachments');
  });
});

test.describe('on iPhone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 393, height: 852 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile' });

  test('the page stays in place when the suggestions open, because the system scrolls it', async ({ page }) => {
    await start(page, { vault: READING, folders: FOLDERS });
    const notes = field(page, EXPORT.notesFolder);
    const top = () => notes.evaluate(input => input.getBoundingClientRect().top);
    const before = await top();
    await notes.tap();
    await expect(suggestions(page)).toHaveCount(3);
    expect(await top()).toBe(before);
  });
});

test('an invalid value is named under its field and never stored', async ({ page }) => {
  await start(page, { vault: READING });
  const template = field(page, EXPORT.noteTemplate);
  await template.fill('{{highlights}}\n{{nope}}');
  await expect(settingsPage(page).getByRole('alert')).toHaveText('Unknown placeholder {{nope}}.');
  await expect(template).toHaveAttribute('aria-invalid', 'true');
  await expect(template).toHaveAccessibleDescription('Unknown placeholder {{nope}}.');
  await noteCovers(page).fill('../outside');
  await expect(settingsPage(page).getByRole('alert')).toHaveCount(2);
  expect(await stored(page)).toEqual({});
  await template.fill('{{highlights}}');
  await expect(settingsPage(page).getByRole('alert')).toHaveCount(1);
  await expect.poll(() => stored(page)).toEqual({ 'obsidian.noteTemplate': '{{highlights}}' });
});

test('a save that fails is reported', async ({ page }) => {
  await start(page, { vault: READING, failSave: true });
  await field(page, EXPORT.notesFolder).fill('Books');
  await expect(settingsPage(page).getByRole('alert')).toHaveText(EXPORT.saveFailed);
});

test('a folder is chosen inside the vault, and one elsewhere is refused', async ({ page }) => {
  await start(page, { vault: READING, subfolder: 'Books/Covers' });
  await button(page, EXPORT.chooseFor(EXPORT.coversFolder)).click();
  await expect(noteCovers(page)).toHaveValue('Books/Covers');
  await expect.poll(() => stored(page)).toEqual({ 'obsidian.coversFolder': 'Books/Covers' });
});

test('a folder outside the vault changes nothing', async ({ page }) => {
  await start(page, { vault: READING, subfolder: { code: 'invalid-selection' } });
  await button(page, EXPORT.chooseFor(EXPORT.notesFolder)).click();
  await expect(settingsPage(page).getByRole('alert')).toHaveText(EXPORT.outsideVault);
  await expect(field(page, EXPORT.notesFolder)).toHaveValue('');
});

test('a reset restores the defaults and can be undone', async ({ page }) => {
  await start(page, { vault: READING });
  await field(page, EXPORT.noteTemplate).fill('Mine\n{{highlights}}');
  await button(page, EXPORT.resetTemplates).click();
  await expect(field(page, EXPORT.noteTemplate)).toHaveValue(DEFAULT_SETTINGS['obsidian.noteTemplate']);
  await button(page, EXPORT.undoReset).click();
  await expect(field(page, EXPORT.noteTemplate)).toHaveValue('Mine\n{{highlights}}');
  await expect.poll(async () => (await stored(page))['obsidian.noteTemplate']).toBe('Mine\n{{highlights}}');
});

test('the placeholder list opens on demand and describes each one', async ({ page }) => {
  await start(page);
  const list = section(page, EXPORT.section).locator('details');
  await expect(list.getByText('{{authors}}', { exact: true })).toBeHidden();
  await list.getByText(EXPORT.placeholders, { exact: true }).click();
  await expect(list.getByText('{{authors}}', { exact: true })).toBeVisible();
  await expect(list.getByText(EXPORT.placeholder.authors, { exact: true })).toBeVisible();
});

test.describe('Book map', () => {
  test('its folders and title save as they are typed, and wait for the vault chosen above', async ({ page }) => {
    await start(page, { picked: READING, subfolder: 'Books/Maps' });
    const title = field(page, EXPORT.canvasTitleTemplate);
    await expect(field(page, EXPORT.canvasFolder)).toBeDisabled();
    await expect(title).toHaveValue(DEFAULT_SETTINGS['map.canvasTitleTemplate']);
    await button(page, EXPORT.chooseFor(EXPORT.vaultFolder)).click();
    await button(page, EXPORT.chooseFor(EXPORT.canvasFolder), EXPORT.mapSection).click();
    await expect(field(page, EXPORT.canvasFolder)).toHaveValue('Books/Maps');
    await field(page, EXPORT.coversFolder, EXPORT.mapSection).fill('Books/Covers');
    await title.fill('{{author}} map');
    await expect.poll(() => stored(page)).toEqual({
      'map.canvasFolder': 'Books/Maps', 'map.coversFolder': 'Books/Covers', 'map.canvasTitleTemplate': '{{author}} map',
    });
    await button(page, EXPORT.resetTemplates, EXPORT.mapSection).click();
    await expect(title).toHaveValue(DEFAULT_SETTINGS['map.canvasTitleTemplate']);
    await button(page, EXPORT.undoReset, EXPORT.mapSection).click();
    await expect(title).toHaveValue('{{author}} map');
  });
});

test.describe('Quote export', () => {
  test('its folder and templates save as they are typed, and wait for the vault chosen above', async ({ page }) => {
    await start(page, { picked: READING, subfolder: 'Books/Quotes' });
    await expect(field(page, EXPORT.quotesFolder)).toBeDisabled();
    await expect(field(page, EXPORT.quoteTitleTemplate)).toHaveValue(DEFAULT_SETTINGS['quote.titleTemplate']);
    await expect(field(page, EXPORT.quoteTemplate)).toHaveValue(DEFAULT_SETTINGS['quote.template']);
    await button(page, EXPORT.chooseFor(EXPORT.vaultFolder)).click();
    await button(page, EXPORT.chooseFor(EXPORT.quotesFolder), EXPORT.quoteSection).click();
    await expect(field(page, EXPORT.quotesFolder)).toHaveValue('Books/Quotes');
    await field(page, EXPORT.quoteTemplate).fill('> {{quote}}');
    await expect.poll(() => stored(page)).toEqual({ 'quote.folder': 'Books/Quotes', 'quote.template': '> {{quote}}' });
  });

  test('on a phone a quote is shared, so it has templates and no folder', async ({ page }) => {
    await start(page, { vault: READING, mobile: true });
    const quotes = section(page, EXPORT.quoteSection);
    await expect(quotes.getByText(EXPORT.quotesShared)).toBeVisible();
    await expect(quotes.getByRole('textbox', { name: EXPORT.quotesFolder })).toHaveCount(0);
    await expect(field(page, EXPORT.quoteTemplate)).toBeEnabled();
    await expect(field(page, EXPORT.notesFolder)).toBeEnabled();
  });

  test('its reset leaves the note templates alone', async ({ page }) => {
    await start(page, { vault: READING });
    await field(page, EXPORT.noteTitleTemplate).fill('{{author}}');
    await field(page, EXPORT.quoteTitleTemplate).fill('{{chapter}}');
    await button(page, EXPORT.resetTemplates, EXPORT.quoteSection).click();
    await expect(field(page, EXPORT.quoteTitleTemplate)).toHaveValue(DEFAULT_SETTINGS['quote.titleTemplate']);
    await expect(field(page, EXPORT.noteTitleTemplate)).toHaveValue('{{author}}');
  });

  test('refuses a passage in the file name and lists its own placeholders', async ({ page }) => {
    await start(page, { vault: READING });
    await field(page, EXPORT.quoteTitleTemplate).fill('{{quote}}');
    await expect(section(page, EXPORT.quoteSection).getByRole('alert')).toHaveText('{{quote}} cannot be part of a file name.');
    const list = section(page, EXPORT.quoteSection).locator('details');
    await list.getByText(EXPORT.placeholders, { exact: true }).click();
    await expect(list.getByText(EXPORT.placeholder.quote, { exact: true })).toBeVisible();
    await expect(list.getByText('{{highlights}}', { exact: true })).toHaveCount(0);
  });
});

for (const appearance of ['paper', 'night', 'eink']) {
  for (const scale of [1, 2]) {
    test(`the sections fit a phone in ${appearance} at ${scale * 100}% text, with 48 px targets`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await start(page, { vault: READING, appearance });
      if (scale > 1) await page.evaluate(size => { document.documentElement.style.fontSize = size + '%'; }, scale * 100);
      for (const summary of await settingsPage(page).locator('summary').all()) await summary.click();
      for (const name of [EXPORT.section, EXPORT.mapSection, EXPORT.quoteSection]) {
        const { overflow, small } = await section(page, name).evaluate(root => ({
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          small: [...root.querySelectorAll('button, input, textarea, summary')]
            .filter(element => { const box = element.getBoundingClientRect(); return box.height < 47.5 || box.width < 47.5; }).length,
        }));
        expect(overflow, name).toBeLessThanOrEqual(0);
        expect(small, name).toBe(0);
      }
    });
  }
}
