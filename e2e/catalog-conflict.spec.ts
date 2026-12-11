/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';

async function mockNativeCatalog(page: Page, reject: boolean, remote = false) {
  await page.addInitScript(({reject,remote}) => {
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
      ]}});
    let attempts = 0;
    Object.assign(window,{isTauri:true,__TAURI_INTERNALS__:{
      invoke: async (command: string, args: Record<string,unknown>) => {
        switch (command) {
          case 'supports_obsidian_file_export': return false;
          case 'list_library': return remote ? [] : [book];
          case 'read_sync_snapshot': return {revision,document:documentText,pending:null};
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
          default: throw new Error('Unexpected native command: ' + command);
        }
      },
    }});
  },{reject,remote});
  await page.goto('/');
  if (!remote) await expect(page.getByRole('button',{name:'Local title Author'})).toBeVisible();
  await page.getByRole('button',{name:'Remote catalog',exact:true}).click();
  await expect(page.getByText('Conflict; review required')).toBeVisible();
}

test('native catalog requires explicit confirmation and refreshes resolved metadata', async ({page}) => {
  await mockNativeCatalog(page,false);
  const review = page.getByRole('button',{name:'Review this version'});
  await expect(review).toHaveCount(1); // The deletion record is not a selectable mutation.
  await review.click();
  await page.getByRole('button',{name:'Cancel review'}).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts',/.+/);
  await review.click();
  await page.getByRole('button',{name:'Confirm selected version'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByText('Conflict resolved on this device.')).toBeVisible();
  await expect(page.getByText('Journal revision 8')).toBeVisible();
  await expect(page.getByRole('button',{name:'Reviewed title Author'})).toBeVisible();
  await expect(review).toHaveCount(0);
});

test('native catalog does not silently retry a rejected conflict review', async ({page}) => {
  await mockNativeCatalog(page,true);
  await page.getByRole('button',{name:'Review this version'}).click();
  await page.getByRole('button',{name:'Confirm selected version'}).click();
  await expect(page.getByText('Review no longer applicable. Review the refreshed catalog.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByRole('button',{name:'Local title Author'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Confirm selected version'})).toHaveCount(0);
});

test('remote-only conflict confirmation resolves the journal without adding a local book', async ({page}) => {
  await mockNativeCatalog(page,false,true);
  const review = page.getByRole('button',{name:'Review this version'});
  await expect(review).toHaveCount(1);
  await review.click();
  await expect(page.getByText('The book will remain undownloaded.')).toBeVisible();
  await page.getByRole('button',{name:'Cancel review'}).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-resolution-attempts',/.+/);
  await review.click();
  await page.getByRole('button',{name:'Confirm selected version'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByText('Conflict resolved on this device.')).toBeVisible();
  await expect(page.getByText('Journal revision 8')).toBeVisible();
  await expect(page.getByText('Not downloaded')).toBeVisible();
  await expect(page.getByRole('button',{name:'Reviewed title Author'})).toHaveCount(0);
  await expect(review).toHaveCount(0);
});

test('remote-only rejected review requires fresh confirmation', async ({page}) => {
  await mockNativeCatalog(page,true,true);
  await page.getByRole('button',{name:'Review this version'}).click();
  await page.getByRole('button',{name:'Confirm selected version'}).click();
  await expect(page.getByText('Review no longer applicable. Review the refreshed catalog.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-resolution-attempts','1');
  await expect(page.getByRole('button',{name:'Confirm selected version'})).toHaveCount(0);
});
