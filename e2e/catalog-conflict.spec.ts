/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { openSyncPanel } from './support/sync-ui';
import { LIBRARY, REVIEWS } from './support/names';

/** The labelled modal dialog of the version review (bible 6.7). */
const versionDialog = (page: Page) => page.getByRole('dialog', { name: REVIEWS.chooseVersionHeading, exact: true });
const cancelReview = (page: Page) => versionDialog(page).getByRole('button', { name: REVIEWS.cancel, exact: true });
const useVersion = (page: Page) => versionDialog(page).getByRole('button', { name: REVIEWS.useThisVersion, exact: true });

/** The six audit strings that must not appear anywhere (FR-33). */
const JARGON = ['Confirm eviction', 'Confirm removal', 'Adopt selected position', 'Deletion record', 'Remote journal conflict; review required', 'Confirm resolution'];

async function installNativeCatalogMock(page: Page, reject: boolean, remote = false, cloud = false) {
  await page.addInitScript(({reject,remote,cloud}) => {
    const id = 'a'.repeat(64);
    const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
    const original = {title:'Local title',author:'Author',filename:'a.epub'};
    const chosen = {...original,title:'Reviewed title'};
    let book = {id,...original};
    let revision = 7;
    let documentText = JSON.stringify({version:1,deviceId:uuid(10),observed:remote ? {} : {[id+'/book']:uuid(1)},
      journal:{version:1,operations:[
        {kind:'book',bookId:id,id:uuid(1),parents:[],value:original},
        {kind:'book',bookId:id,id:uuid(2),parents:[uuid(1)],value:chosen},
        {kind:'book',bookId:id,id:uuid(3),parents:[uuid(1)],value:null},
        // A book known from another device only: the shelf shows it with the cloud mark.
        ...(cloud ? [{kind:'book',bookId:'b'.repeat(64),id:uuid(4),parents:[],value:{...original,title:'Cloud title',filename:'b.epub'}}] : []),
      ]}});
    let attempts = 0;
    Object.assign(window,{isTauri:true,__TAURI_INTERNALS__:{
      transformCallback: () => 0,
      invoke: async (command: string, args: Record<string,unknown>) => {
        switch (command) {
          case 'supports_obsidian_file_export': return false;
          case 'list_reading_marks': return { items: [] };
          case 'list_library': return remote ? [] : [book];
          // The library reads the credential-free settings snapshot at startup; the
          // foreground surface stays disabled without a stored provider row.
          case 'read_sync_settings': return {secureStorage:'available',provider:null};
          case 'read_sync_snapshot': return {revision,document:documentText,pending:null};
          // The M4 catalog carries the content availability of every native row. The
          // remote-only fixture has no native row at all.
          case 'list_materialization_catalog':
            return {revision,pendingCapture:false,items:remote ? [] : [{
              metadata: book,
              content: {kind:'present',generation:1,byteLength:1024},
              removed: false,
              recoverability: {kind:'missing'},
            }]};
          case 'resolve_sync_book_conflict':
          case 'resolve_sync_remote_book_conflict':
            if ((command === 'resolve_sync_remote_book_conflict') !== remote) throw new Error('Wrong resolution scope');
            document.documentElement.dataset.resolutionAttempts = String(++attempts);
            if (args.revision !== revision || args.selectedId !== uuid(2)) throw new Error('Unexpected review');
            if (reject) return false;
            if (!remote) book = {...book,...chosen};
            documentText = String(args.document);
            revision++;
            return true;
          case 'import_local_publication': {
            const { book } = args as unknown as { book: { id: string; filename: string } };
            const seen = ((window as unknown as { __importedIds?: Set<string> }).__importedIds ??= new Set<string>());
            if (book.filename === 'refused.epub') throw { code: 'malformed' };
            if (seen.has(book.id)) return { status: 'duplicate' };
            seen.add(book.id);
            return { status: 'imported' };
          }
          // The catalog metadata backfill has nothing to do in these fixtures.
          case 'backfill_catalog_metadata':
            return { updated: 0, remaining: 0, failed: 0 };
          // Device-local settings: typed rows, a closed key allowlist and string values only.
          case 'settings_load': {
            const rows = (window as unknown as { __settingsRows?: Map<string, string> }).__settingsRows;
            return [...(rows ?? new Map<string, string>()).entries()].map(([key, value]) => ({ key, value }));
          }
          case 'settings_save':
          case 'settings_reset': {
            const { key, value } = args as unknown as { key: string; value?: unknown };
            const allowed = ['obsidian.notesFolder', 'obsidian.coversFolder', 'obsidian.noteTitleTemplate', 'obsidian.noteTemplate', 'map.canvasFolder', 'map.coversFolder', 'map.canvasTitleTemplate', 'quote.folder', 'quote.titleTemplate', 'quote.template'];
            if (!allowed.includes(key) || (command === 'settings_save' && typeof value !== 'string')) throw { code: 'invalid-request' };
            const rows = ((window as unknown as { __settingsRows?: Map<string, string> }).__settingsRows ??= new Map<string, string>());
            if (command === 'settings_save') rows.set(key, value as string); else rows.delete(key);
            return null;
          }
          // Note commands reject with a typed `{ code }`, never a legacy free-text string.
          case 'choose_obsidian_note': {
            const { filename } = args as unknown as { filename: string };
            if (filename === 'cancelled.md') return null;
            if (filename === 'denied.md') throw { code: 'denied' };
            return { token: 'token', content: null, filename };
          }
          case 'write_obsidian_note':
            if ((args as unknown as { token: string }).token === 'expired') throw { code: 'expired' };
            return null;
          // The provider-scoped seam removed `sync_http_request`/`sync_binary_request`;
          // an unknown or stale command must fail loudly instead of silently succeeding.
          // Object transfer and its cancel: nothing is on the remote in this spec.
          case 'upload_cover_object':
            return { status: 'no-thumbnail' };
          case 'download_cover_object':
            return { status: 'held' };
          case 'download_remote_object':
            return { status: 'missing' };
          case 'cancel_remote_download':
            return { status: 'not-running' };
          default: throw new Error('Unexpected native command: ' + command);
        }
      },
    }});
  },{reject,remote,cloud});
}

async function mockNativeCatalog(page: Page, reject: boolean, remote = false) {
  await installNativeCatalogMock(page,reject,remote);
  await page.goto('/');
  if (!remote) await expect(page.getByRole('button',{name:'Local title Author'})).toBeVisible();
  await openSyncPanel(page);
  await page.getByRole('button',{name: 'Synchronized books',exact:true}).click();
  await expect(page.getByText('Two versions: choose one')).toBeVisible();
}

test('native catalog requires explicit confirmation and refreshes resolved metadata', async ({page}) => {
  await mockNativeCatalog(page,false);
  const review = page.getByRole('button',{name:'Review this version'});
  await expect(review).toHaveCount(1); // The deletion record is not a selectable mutation.
  await review.click();
  await cancelReview(page).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts',/.+/);
  await review.click();
  await useVersion(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByText('Conflict resolved on this device.')).toBeVisible();
  await expect(page.locator('[data-catalog-row]')).toContainText('Reviewed title');
  await expect(page.getByRole('button',{name:'Reviewed title Author'})).toBeVisible();
  await expect(review).toHaveCount(0);
});

test('catalog and conflict review move focus and Escape returns to the invoking controls', async ({page}) => {
  await installNativeCatalogMock(page, false);
  await page.goto('/');
  await openSyncPanel(page);
  const trigger = page.getByRole('button', {name: 'Synchronized books', exact:true});
  await trigger.click();
  const catalog = page.getByRole('region', {name: 'Synchronized books'});
  await expect(catalog).toBeFocused();
  const review = catalog.getByRole('button', {name:'Review this version'});
  await review.click();
  const dialog = versionDialog(page);
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node => node.matches(':modal'))).toBe(true);
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts', /.+/);
});

test('a second Escape that arrives before the dialog reports its close still ends on the list control', async ({page}) => {
  await installNativeCatalogMock(page, false);
  await page.goto('/');
  await openSyncPanel(page);
  const trigger = page.getByRole('button', {name: 'Synchronized books', exact:true});
  await trigger.click();
  await page.getByRole('button', {name:'Review this version'}).click();
  const dialog = versionDialog(page);
  await expect(dialog).toBeVisible();
  // The browser reports a close in a later task: the second key is sent in the same task as the close.
  await dialog.evaluate((node: HTMLDialogElement) => {
    const list = node.closest('section')!;
    node.close();
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return new Promise(done => setTimeout(done, 200));
  });
  await expect(trigger).toBeFocused();
});

test('native catalog does not silently retry a rejected conflict review', async ({page}) => {
  await mockNativeCatalog(page,true);
  await page.getByRole('button',{name:'Review this version'}).click();
  await useVersion(page).click();
  await expect(page.getByText('This review is out of date. Review the refreshed list.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByRole('button',{name:'Local title Author'})).toBeVisible();
  await expect(useVersion(page)).toHaveCount(0);
});

test('remote-only conflict confirmation resolves the journal without adding a local book', async ({page}) => {
  await mockNativeCatalog(page,false,true);
  const review = page.getByRole('button',{name:'Review this version'});
  await expect(review).toHaveCount(1);
  await review.click();
  await expect(page.getByText('The book will remain undownloaded.')).toBeVisible();
  await cancelReview(page).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts',/.+/);
  await review.click();
  await useVersion(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByText('Conflict resolved on this device.')).toBeVisible();
  await expect(page.locator('[data-catalog-row]')).toContainText('Reviewed title');
  await expect(page.getByText('Not downloaded')).toBeVisible();
  await expect(page.getByRole('button',{name:'Reviewed title Author'})).toHaveCount(0);
  await expect(review).toHaveCount(0);
});

test('remote-only rejected review requires fresh confirmation', async ({page}) => {
  await mockNativeCatalog(page,true,true);
  await page.getByRole('button',{name:'Review this version'}).click();
  await useVersion(page).click();
  await expect(page.getByText('This review is out of date. Review the refreshed list.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(useVersion(page)).toHaveCount(0);
});

test('a book on the shelf is not offered for download here, and the conflict action stays', async ({page}) => {
  await installNativeCatalogMock(page, false, false, true);
  await page.goto('/');
  await expect(page.locator('.library-row .book').filter({hasText:'Cloud title'})).toBeVisible();
  await openSyncPanel(page);
  await page.getByRole('button',{name: 'Synchronized books',exact:true}).click();
  const row = page.locator('[data-catalog-row="' + 'b'.repeat(64) + '"]');
  await expect(row).toContainText('Not downloaded');
  await expect(row.getByRole('button',{name:'Download',exact:true})).toHaveCount(0);
  await expect(row.locator('[data-catalog-reason]')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Review this version'})).toHaveCount(1);
});

test('the version review is a labelled modal dialog that resolves nothing until Use this version is chosen', async ({page}) => {
  await mockNativeCatalog(page,false);
  await page.getByRole('button',{name:'Review this version'}).click();
  const dialog = versionDialog(page);
  await expect(dialog.getByRole('heading',{name:REVIEWS.chooseVersionHeading})).toBeVisible();
  expect(await dialog.evaluate(node => node.matches(':modal'))).toBe(true);
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await expect(useVersion(page)).toBeEnabled();
  await expect(cancelReview(page)).toBeEnabled();
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts',/.+/);
});

test('opening Settings while a version review is open closes the dialog and resolves nothing', async ({page}) => {
  await mockNativeCatalog(page,false);
  await page.getByRole('button',{name:'Review this version'}).click();
  await expect(versionDialog(page)).toBeVisible();
  // The modal keeps the page behind it inert; the application's own guard is driven by dispatching the click.
  await page.getByRole('button',{name:'Settings',exact:true}).dispatchEvent('click');
  await expect(versionDialog(page)).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts',/.+/);
});

test('the catalog and its version dialog use none of the six audit strings', async ({page}) => {
  await mockNativeCatalog(page,false);
  await page.getByRole('button',{name:'Review this version'}).click();
  await expect(versionDialog(page)).toBeVisible();
  for (const text of JARGON) await expect(page.locator('body')).not.toContainText(text);
});

test('a version that deletes the book is labelled Removed', async ({page}) => {
  await mockNativeCatalog(page,false);
  await expect(page.locator('[data-catalog-row]')).toContainText(LIBRARY.removedLabel);
});

test('native mock rejects the removed caller-scoped sync commands', async ({page}) => {
  await installNativeCatalogMock(page,false);
  await page.goto('/');
  const outcome = await page.evaluate(async () => {
    const {invoke} = (window as unknown as {
      __TAURI_INTERNALS__: {invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>};
    }).__TAURI_INTERNALS__;
    const observe = async (command: string, args: Record<string, unknown>) => {
      try { await invoke(command,args); return 'resolved'; }
      catch (error) { return error instanceof Error ? error.message : String(error); }
    };
    const removed = {scope:{kind:'webdav',folder:'/'},request:{url:'https://example.invalid/',method:'GET',headers:[]}};
    return {
      http: await observe('sync_http_request',removed),
      binary: await observe('sync_binary_request',removed),
    };
  });
  // The seam deleted both commands; a mock that still answered them would hide the break.
  expect(outcome.http).toBe('Unexpected native command: sync_http_request');
  expect(outcome.binary).toBe('Unexpected native command: sync_binary_request');
});

test('native mock answers local import and note file commands with typed shapes only', async ({ page }) => {
  await installNativeCatalogMock(page, false);
  await page.goto('/');
  const outcome = await page.evaluate(async () => {
    const { invoke } = (window as unknown as {
      __TAURI_INTERNALS__: { invoke: (command: string, args: Record<string, unknown>) => Promise<unknown> };
    }).__TAURI_INTERNALS__;
    const observe = async (command: string, args: Record<string, unknown>) => {
      try { return { resolved: await invoke(command, args) }; }
      catch (error) { return { rejected: error instanceof Error ? error.message : error }; }
    };
    const book = { id: 'b'.repeat(64), title: 'T', author: 'A', filename: 'b.epub' };
    return {
      imported: await observe('import_local_publication', { book, encoded: '' }),
      duplicate: await observe('import_local_publication', { book, encoded: '' }),
      refused: await observe('import_local_publication', { book: { ...book, id: 'c'.repeat(64), filename: 'refused.epub' }, encoded: '' }),
      chosen: await observe('choose_obsidian_note', { filename: 'note.md' }),
      cancelled: await observe('choose_obsidian_note', { filename: 'cancelled.md' }),
      denied: await observe('choose_obsidian_note', { filename: 'denied.md' }),
      written: await observe('write_obsidian_note', { token: 'token', content: 'x' }),
      expired: await observe('write_obsidian_note', { token: 'expired', content: 'x' }),
      settingsEmpty: await observe('settings_load', {}),
      settingsSaved: await observe('settings_save', { key: 'quote.folder', value: '"Quotes"' }),
      settingsBadKey: await observe('settings_save', { key: 'vault.path', value: '"x"' }),
      settingsBadValue: await observe('settings_save', { key: 'quote.folder', value: 7 }),
      settingsLoaded: await observe('settings_load', {}),
      settingsReset: await observe('settings_reset', { key: 'quote.folder' }),
      settingsAfterReset: await observe('settings_load', {}),
      unknown: await observe('no_such_native_command', {}),
    };
  });
  expect(outcome.imported).toEqual({ resolved: { status: 'imported' } });
  expect(outcome.duplicate).toEqual({ resolved: { status: 'duplicate' } });
  expect(outcome.refused).toEqual({ rejected: { code: 'malformed' } });
  expect(outcome.chosen).toEqual({ resolved: { token: 'token', content: null, filename: 'note.md' } });
  expect(outcome.cancelled).toEqual({ resolved: null });
  // The note commands reject with a typed code, never a legacy free-text string.
  expect(outcome.denied).toEqual({ rejected: { code: 'denied' } });
  expect(outcome.written).toEqual({ resolved: null });
  expect(outcome.expired).toEqual({ rejected: { code: 'expired' } });
  expect(outcome.settingsEmpty).toEqual({ resolved: [] });
  expect(outcome.settingsSaved).toEqual({ resolved: null });
  expect(outcome.settingsBadKey).toEqual({ rejected: { code: 'invalid-request' } });
  expect(outcome.settingsBadValue).toEqual({ rejected: { code: 'invalid-request' } });
  expect(outcome.settingsLoaded).toEqual({ resolved: [{ key: 'quote.folder', value: '"Quotes"' }] });
  expect(outcome.settingsReset).toEqual({ resolved: null });
  expect(outcome.settingsAfterReset).toEqual({ resolved: [] });
  expect(outcome.unknown).toEqual({ rejected: expect.stringContaining('no_such_native_command') });
});
