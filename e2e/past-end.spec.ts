/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Frame, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

/**
 * Variants of turning past the last page (spec FR-10, FR-11, EC-25 to EC-29), in the browser
 * preview. The plain left-to-right key, tap, swipe and jump cases are in book-actions.spec.ts.
 * Touch events are synthesised inside the page frame: no device gesture is exercised.
 */

interface Section { title: string; paragraphs?: number; linear?: 'no'; spread?: 'left' | 'right' }
interface Shape { rtl?: boolean; fixed?: boolean }

const sentence = '<p>A quiet page holds a few plain words.</p>';

function epub(sections: Section[], { rtl = false, fixed = false }: Shape = {}): Buffer {
  const xhtml = (head: string, body: string) => '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>' + head + '</head><body>' + body + '</body></html>';
  const viewport = fixed ? '<meta name="viewport" content="width=390, height=844"/>' : '';
  const items = sections.map((_, i) => '<item id="s' + i + '" href="s' + i + '.xhtml" media-type="application/xhtml+xml"/>').join('');
  const spine = sections.map((section, i) => '<itemref idref="s' + i + '"'
    + (section.linear ? ' linear="no"' : '')
    + (section.spread ? ' properties="page-spread-' + section.spread + '"' : '') + '/>').join('');
  const toc = sections.map((section, i) => '<li><a href="s' + i + '.xhtml">' + section.title + '</a></li>').join('');
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-past-end</dc:identifier><dc:title>Alpha</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>'
      + (fixed ? '<meta property="rendition:layout">pre-paginated</meta>' : '')
      + '</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' + items + '</manifest><spine' + (rtl ? ' page-progression-direction="rtl"' : '') + '>' + spine + '</spine></package>'),
    'nav.xhtml': strToU8(xhtml('<title>Contents</title>', '<nav epub:type="toc"><ol>' + toc + '</ol></nav>')),
    ...Object.fromEntries(sections.map((section, i) => ['s' + i + '.xhtml', strToU8(xhtml(
      '<title>' + section.title + '</title>' + viewport,
      '<h1>' + section.title + '</h1>' + sentence.repeat(section.paragraphs ?? 1)))])),
  }));
}

test.use({ viewport: { width: 390, height: 844 } });

/** The reader saves each location; a short wait lets a turn and any mark write finish. */
const settle = (page: Page) => page.waitForTimeout(700);
const finishedCount = (page: Page) => page.evaluate(() => new Promise<number>((resolve, reject) => {
  const open = indexedDB.open('minima-poc');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const request = open.result.transaction('marks').objectStore('marks').getAll();
    request.onsuccess = () => {
      open.result.close();
      resolve(request.result.filter((record: { finishedAt: string | null }) => record.finishedAt !== null).length);
    };
  };
}));
const expectMarked = (page: Page) => expect.poll(() => finishedCount(page)).toBe(1);
async function expectUnmarked(page: Page) {
  await settle(page);
  expect(await finishedCount(page)).toBe(0);
}

/**
 * The page frames on screen with their headings; a portrait spread keeps its other frame hidden.
 * A page turn or jump can detach a frame while it is being asked, and such a frame is not shown.
 */
async function shownPages(page: Page): Promise<{ frame: Frame; title: string }[]> {
  const shown: { frame: Frame; title: string }[] = [];
  for (const frame of page.frames().slice(1)) {
    const title = await frame.evaluate(() => {
      const element = window.frameElement as HTMLElement | null;
      return element && element.style.display !== 'none' && element.parentElement?.style.display !== 'none'
        ? document.querySelector('h1')?.textContent ?? null
        : null;
    }).catch(error => { if (/detached|context was destroyed/i.test(String(error))) return null; throw error; });
    if (title !== null) shown.push({ frame, title });
  }
  return shown;
}
const shownFrames = async (page: Page) => (await shownPages(page)).map(shown => shown.frame);
const expectShown = (page: Page, title: string) =>
  expect.poll(async () => (await shownPages(page)).map(shown => shown.title).join()).toBe(title);

async function open(page: Page, book: Buffer, first: string) {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'alpha.epub', mimeType: 'application/epub+zip', buffer: book });
  await expect(page.locator('section.reader')).toBeVisible();
  await expectShown(page, first);
  await settle(page);
}
async function press(page: Page, key: 'ArrowLeft' | 'ArrowRight') {
  await page.keyboard.press(key);
  await settle(page);
}
async function jump(page: Page, title: string) {
  await page.getByRole('button', { name: 'Reading controls' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('button', { name: title, exact: true }).click();
  await expectShown(page, title);
  await settle(page);
}

interface Swipe { from: [number, number]; to: [number, number]; fingers?: 1 | 2; selected?: boolean }
const LEFTWARD: Swipe = { from: [300, 300], to: [80, 300] };
const RIGHTWARD: Swipe = { from: [80, 300], to: [300, 300] };

/** A gesture in window coordinates, dispatched inside each page on screen. */
async function swipe(page: Page, gesture: Swipe) {
  const frames = await shownFrames(page);
  expect(frames.length).toBeGreaterThan(0);
  for (const frame of frames) {
    await frame.evaluate(({ from, to, fingers = 1, selected = false }) => {
      if (selected) document.getSelection()!.selectAllChildren(document.querySelector('p')!);
      const send = (type: string, [x, y]: [number, number], down: boolean) => {
        const touch = { screenX: window.parent.screenX + x, screenY: y, clientX: x, clientY: y };
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, { touches: { value: down ? Array(fingers).fill(touch) : [] }, changedTouches: { value: [touch] } });
        document.body.dispatchEvent(event);
      };
      send('touchstart', from, true);
      send('touchend', to, false);
    }, gesture);
  }
}

const TWO = [{ title: 'Chapter 1' }, { title: 'Chapter 2' }];

test.describe('right-to-left book', () => {
  const turns = [
    { name: 'key', forward: (page: Page) => page.keyboard.press('ArrowLeft'), backward: (page: Page) => page.keyboard.press('ArrowRight') },
    { name: 'tap', forward: (page: Page) => page.mouse.click(20, 420), backward: (page: Page) => page.mouse.click(370, 420) },
    { name: 'swipe', forward: (page: Page) => swipe(page, RIGHTWARD), backward: (page: Page) => swipe(page, LEFTWARD) },
  ];
  for (const turn of turns) {
    test('a forward ' + turn.name + ' past the end marks', async ({ page }) => {
      await open(page, epub(TWO, { rtl: true }), 'Chapter 1');
      await press(page, 'ArrowLeft');
      await expectShown(page, 'Chapter 2');
      await turn.forward(page);
      await expectMarked(page);
    });

    test('a backward ' + turn.name + ' on the last page does not mark', async ({ page }) => {
      await open(page, epub(TWO, { rtl: true }), 'Chapter 1');
      await press(page, 'ArrowLeft');
      await expectShown(page, 'Chapter 2');
      await turn.backward(page);
      await expectUnmarked(page);
    });
  }
});

test.describe('scrolled layout', () => {
  const LONG = [{ title: 'Chapter 1' }, { title: 'Chapter 2', paragraphs: 120 }];
  /**
   * The app has no scrolled-flow setting, so the flow is set on the paginator itself, reached
   * through the page frame because both shadow roots are closed.
   */
  async function openScrolled(page: Page) {
    await open(page, epub(LONG), 'Chapter 1');
    const [frame] = await shownFrames(page);
    await frame.evaluate(() => (window.frameElement!.getRootNode() as ShadowRoot).host.setAttribute('flow', 'scrolled'));
    await settle(page);
    await jump(page, 'Chapter 2');
  }
  /** How far the section still extends below the screen, in CSS pixels. */
  const below = async (page: Page) => {
    const [frame] = await shownFrames(page);
    return frame.evaluate(() => {
      const element = window.frameElement!;
      return element.getBoundingClientRect().bottom - window.parent.innerHeight;
    });
  };
  async function scrollToEnd(page: Page, step: () => Promise<void>) {
    await expect.poll(async () => { await step(); return below(page); }, { timeout: 20000 }).toBeLessThanOrEqual(2);
    await settle(page);
  }
  const wheel = async (page: Page) => { await page.mouse.move(195, 420); await page.mouse.wheel(0, 2000); };
  /** A browser scrolls the container itself for a finger, so the move is made on it directly. */
  const touchScroll = async (page: Page) => {
    await swipe(page, { from: [195, 700], to: [195, 100] });
    const [frame] = await shownFrames(page);
    await frame.evaluate(() => window.frameElement!.scrollIntoView({ block: 'end' }));
    await swipe(page, LEFTWARD);
  };

  test('a forward key marks at the end of the last section and not before', async ({ page }) => {
    await openScrolled(page);
    expect(await below(page)).toBeGreaterThan(844);
    await press(page, 'ArrowRight');
    expect(await finishedCount(page)).toBe(0);
    await expect.poll(async () => { await press(page, 'ArrowRight'); return finishedCount(page); }, { timeout: 30000 }).toBe(1);
  });

  for (const [name, scroll] of [['wheel', wheel], ['touch scroll and swipe', touchScroll]] as const) {
    test(name + ' to the end and beyond does not mark', async ({ page }) => {
      await openScrolled(page);
      await scrollToEnd(page, () => scroll(page));
      await scroll(page);
      await expectUnmarked(page);
    });
  }
});

test.describe('fixed layout', () => {
  /** One spread of two pages: on a portrait screen the second is hidden until a turn. */
  const SPREAD: Section[] = [{ title: 'Page 1', spread: 'left' }, { title: 'Page 2', spread: 'right' }];
  const fixed = () => epub(SPREAD, { fixed: true });
  const turns = [
    { name: 'key', turn: (page: Page) => page.keyboard.press('ArrowRight') },
    { name: 'tap', turn: (page: Page) => page.mouse.click(370, 420) },
    { name: 'swipe', turn: (page: Page) => swipe(page, LEFTWARD) },
  ];
  for (const { name, turn } of turns) {
    test('a forward ' + name + ' on the last page shown marks', async ({ page }) => {
      await open(page, fixed(), 'Page 1');
      await press(page, 'ArrowRight');
      await expectShown(page, 'Page 2');
      await turn(page);
      await expectMarked(page);
    });
  }

  test('a turn to the hidden second page of the last spread does not mark', async ({ page }) => {
    await open(page, fixed(), 'Page 1');
    await press(page, 'ArrowRight');
    await expectShown(page, 'Page 2');
    await expectUnmarked(page);
  });

  test('a jump to the last page does not mark', async ({ page }) => {
    await open(page, fixed(), 'Page 1');
    await jump(page, 'Page 2');
    await expectUnmarked(page);
  });
});

test.describe('non-linear last section', () => {
  const sections: Section[] = [...TWO, { title: 'Notes', linear: 'no' }];

  test('a forward turn inside it does not mark', async ({ page }) => {
    await open(page, epub(sections), 'Chapter 1');
    await jump(page, 'Notes');
    await press(page, 'ArrowRight');
    await expectUnmarked(page);
  });

  test('a forward turn on the last linear page before it marks', async ({ page }) => {
    await open(page, epub(sections), 'Chapter 1');
    await press(page, 'ArrowRight');
    await expectShown(page, 'Chapter 2');
    await page.keyboard.press('ArrowRight');
    await expectMarked(page);
  });
});

test.describe('gestures on the last page that are not a page turn', () => {
  const rejected: { name: string; gesture: Swipe }[] = [
    { name: 'two fingers', gesture: { ...LEFTWARD, fingers: 2 } },
    { name: 'a swipe with text selected', gesture: { ...LEFTWARD, selected: true } },
    { name: 'a mostly vertical swipe', gesture: { from: [300, 100], to: [220, 500] } },
    { name: 'a start in the leading system inset', gesture: { from: [10, 300], to: [-150, 300] } },
    { name: 'a start in the trailing system inset', gesture: { from: [380, 300], to: [160, 300] } },
    { name: 'a short swipe', gesture: { from: [300, 300], to: [270, 300] } },
    { name: 'a backward swipe', gesture: RIGHTWARD },
  ];
  for (const { name, gesture } of rejected) {
    test(name + ' does not mark', async ({ page }) => {
      await open(page, epub(TWO), 'Chapter 1');
      await press(page, 'ArrowRight');
      await expectShown(page, 'Chapter 2');
      await swipe(page, gesture);
      await expectUnmarked(page);
    });
  }
});
