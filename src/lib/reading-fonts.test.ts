// SPDX-License-Identifier: MPL-2.0
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_FACES, CHROME_FACES, fontFaceCSS, loadReadingFonts } from './reading-fonts';

afterEach(() => vi.restoreAllMocks());

describe('bundled reading fonts', () => {
  it('registers regular, italic and bold faces for both families', () => {
    expect(BUNDLED_FACES.map(face => face.family + ' ' + face.weight + ' ' + face.style)).toEqual([
      'minima Literata 400 normal', 'minima Literata 400 italic', 'minima Literata 700 normal', 'minima Literata 700 italic',
      'minima Atkinson 400 normal', 'minima Atkinson 400 italic', 'minima Atkinson 700 normal', 'minima Atkinson 700 italic',
    ]);
  });

  it('adds the semibold of the titles to the app document only', () => {
    expect(CHROME_FACES.slice(0, BUNDLED_FACES.length)).toEqual(BUNDLED_FACES);
    expect(CHROME_FACES.slice(BUNDLED_FACES.length)).toMatchObject([{ family: 'minima Literata', weight: 600, style: 'normal' }]);
  });

  it('writes one quoted @font-face rule per face', () => {
    expect(fontFaceCSS([{ family: 'minima Literata', weight: 700, style: 'italic', url: 'blob:x' }]))
      .toBe("@font-face { font-family: 'minima Literata'; src: url(\"blob:x\") format('woff2'); font-weight: 700; font-style: italic; font-display: swap; }");
  });

  it('hands the frame blob URLs and revokes them on dispose', async () => {
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:face-' + n++);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const fonts = await loadReadingFonts(async () => new Response(new Blob(['woff2'])));
    expect(fonts.css).toContain('url("blob:face-0")');
    expect(fonts.css).toContain('url("blob:face-7")');
    expect(revoke).not.toHaveBeenCalled();
    fonts.dispose();
    expect(revoke).toHaveBeenCalledTimes(8);
  });

  it('rejects when a face is missing and revokes what it had made', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:face');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    let calls = 0;
    const fetchFont = async () => (++calls === 3 ? new Response(null, { status: 404 }) : new Response(new Blob(['woff2'])));
    await expect(loadReadingFonts(fetchFont)).rejects.toThrow('Reading font unavailable');
    expect(revoke).toHaveBeenCalledTimes(2);
  });
});

/** The OFL asks that every copy of the fonts keeps its licence: Vite copies `public/` into the build as it is. */
describe('font licences', () => {
  const root = new URL('../../', import.meta.url);
  const SHIPPED = [
    { file: 'public/licenses/Literata-OFL.txt', package: 'literata', holder: 'The Literata Project Authors' },
    { file: 'public/licenses/Atkinson-Hyperlegible-Next-OFL.txt', package: 'atkinson-hyperlegible-next', holder: 'The Atkinson Hyperlegible Next Project Authors' },
  ] as const;

  for (const { file, package: name, holder } of SHIPPED) {
    it(file + ' carries the copyright holder and the full OFL 1.1', () => {
      const text = readFileSync(new URL(file, root), 'utf8');
      expect(text).toContain(holder);
      expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1');
      expect(text).toContain('PERMISSION & CONDITIONS');
      expect(text).toContain('DISCLAIMER');
    });

    it(file + ' is the licence of the installed font package, unedited', () => {
      const installed = new URL('node_modules/@fontsource/' + name + '/LICENSE', root);
      // The packages are devDependencies of the build: without them there is nothing to compare with.
      if (!existsSync(installed)) return;
      expect(readFileSync(new URL(file, root), 'utf8')).toBe(readFileSync(installed, 'utf8'));
    });
  }
});
