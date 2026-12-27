/* SPDX-License-Identifier: MPL-2.0 */
// Measurement harness skeleton (FR-29, NFR-08). Figures are PROPOSED values from a desktop
// Playwright run; they are never device, installed or release evidence and no threshold is asserted.
import { test, expect, type Page, type Frame, type TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { zipSync, strToU8 } from 'fflate';
// @ts-expect-error plain ESM script without declarations; validated at runtime.
import { validateMeasurement } from '../scripts/measurement-record.mjs';
import { chooseFiles, openFromShelf } from './support/import';

const PAGE_TURN_ROUND_TRIPS = 5;
// The engine ignores a turn requested while the previous one is still settling, so each timed
// sample is followed by an untimed pause.
const SETTLE_MS = 400;

const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-measurement</dc:identifier><dc:title>Measurement Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>First measured page.</p></body></html>'),
  'two.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Chapter 2</h1><p>Second measured page.</p></body></html>'),
}));

/**
 * Resolves once `text` lies fully inside the viewport of some publication frame; returns elapsed ms.
 * Plain visibility is not enough: the paginator keeps neighbouring sections laid out off-screen.
 * Tight loop on purpose, so the figure is not quantised by a poll interval.
 */
async function elapsedUntilInViewport(page: Page, text: string, since: number): Promise<number> {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Measurement needs a fixed viewport');
  const deadline = since + 15000;
  let last = 'no publication frame';
  while (performance.now() < deadline) {
    // Yield to the event loop: with no candidate frame this loop would otherwise starve the
    // protocol messages that announce the frame it is waiting for.
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const candidate of page.frames() as Frame[]) {
      if (candidate === page.mainFrame()) continue;
      try {
        const box = await candidate.getByText(text, { exact: true }).boundingBox({ timeout: 250 });
        last = JSON.stringify(box);
        if (box && box.x >= 0 && box.x + box.width <= viewport.width) return performance.now() - since;
      } catch (e) { last = String(e).split('\n')[0]; }
    }
  }
  throw new Error('Timed out waiting for publication text in viewport: ' + text + ' (last: ' + last + ')');
}

/** Chromium-only JS heap reading; WebKit exposes no memory API, so it yields null. */
const heapBytes = (page: Page) => page.evaluate(() => {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? memory.usedJSHeapSize : null;
});

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

async function collectMeasurement(page: Page, browserName: string): Promise<Record<string, unknown>> {
  const bytes = fixture();
  const heapSamples: Array<number | null> = [];
  await page.goto('/');

  const importStart = performance.now();
  await chooseFiles(page, { name: 'measurement.epub', buffer: bytes });
  await expect(page.locator('.shelf .book')).toBeEnabled({ timeout: 15000 });
  const importMs = performance.now() - importStart;

  const openStart = performance.now();
  await openFromShelf(page);
  const status = page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
  await status.waitFor({ timeout: 15000 });
  const openMs = await elapsedUntilInViewport(page, 'First measured page.', openStart);
  heapSamples.push(await heapBytes(page));

  const turns: number[] = [];
  for (let i = 0; i < PAGE_TURN_ROUND_TRIPS; i++) {
    for (const [key, text] of [['ArrowRight', 'Second measured page.'], ['ArrowLeft', 'First measured page.']]) {
      const start = performance.now();
      await page.keyboard.press(key);
      turns.push(await elapsedUntilInViewport(page, text, start));
      await page.waitForTimeout(SETTLE_MS);
    }
  }
  heapSamples.push(await heapBytes(page));

  const reflowStart = performance.now();
  await page.setViewportSize({ width: 600, height: 800 });
  const reflowMs = await elapsedUntilInViewport(page, 'First measured page.', reflowStart);
  heapSamples.push(await heapBytes(page));

  const readings = heapSamples.filter((value): value is number => value !== null);
  const sorted = [...turns].sort((a, b) => a - b);
  return {
    schema: 'minima-measurement-v1',
    environment: browserName === 'webkit' ? 'linux-webkit-playwright' : 'linux-chromium-playwright',
    proposed: true,
    device: false,
    fixture: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length },
    importMs,
    openMs,
    reflowMs,
    pageTurnMs: { samples: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) },
    peakMemoryBytes: readings.length ? Math.max(...readings) : null,
    measuredAt: new Date().toISOString(),
  };
}

async function writeRecord(testInfo: TestInfo, record: Record<string, unknown>) {
  const path = testInfo.outputPath('minima-measurement-v1.json');
  await writeFile(path, JSON.stringify(record, null, 2) + '\n');
  await testInfo.attach('minima-measurement-v1', { path, contentType: 'application/json' });
}

test('the harness writes a proposed, non-device record that validateMeasurement accepts', async ({ page, browserName }, testInfo) => {
  const record = await collectMeasurement(page, browserName);
  await writeRecord(testInfo, record);
  expect(validateMeasurement(record)).toEqual({ valid: true, errors: [] });
  expect(record.environment).toBe(browserName === 'webkit' ? 'linux-webkit-playwright' : 'linux-chromium-playwright');
  expect(record.proposed).toBe(true);
  expect(record.device).toBe(false);
  expect((record.pageTurnMs as { samples: number }).samples).toBe(PAGE_TURN_ROUND_TRIPS * 2);
});

test('WebKit exposes no memory API so its record carries peakMemoryBytes null', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'WebKit-only contract');
  const record = await collectMeasurement(page, browserName);
  expect(record.peakMemoryBytes).toBeNull();
  expect(validateMeasurement(record).valid).toBe(true);
});

test('a hand-edited device or installed label is rejected', async ({ page, browserName }) => {
  const record = await collectMeasurement(page, browserName);
  expect(validateMeasurement({ ...record, device: true }).valid).toBe(false);
  expect(validateMeasurement({ ...record, proposed: false }).valid).toBe(false);
  expect(validateMeasurement({ ...record, environment: 'installed-ios-device' }).valid).toBe(false);
});
