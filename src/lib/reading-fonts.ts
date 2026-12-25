// SPDX-License-Identifier: MPL-2.0
/**
 * The bundled reading fonts (bible §4.3): Literata for Serif and Atkinson
 * Hyperlegible Next for Sans, both SIL OFL 1.1. The publication frame's CSP
 * allows fonts only from blob: and data: URLs, so the app fetches each face
 * from its own assets once, hands the frame blob URLs, and revokes them on dispose.
 */
import literata400 from '@fontsource/literata/files/literata-latin-400-normal.woff2?url';
import literata400i from '@fontsource/literata/files/literata-latin-400-italic.woff2?url';
import literata700 from '@fontsource/literata/files/literata-latin-700-normal.woff2?url';
import literata700i from '@fontsource/literata/files/literata-latin-700-italic.woff2?url';
import literata600 from '@fontsource/literata/files/literata-latin-600-normal.woff2?url';
import atkinson400 from '@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-400-normal.woff2?url';
import atkinson400i from '@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-400-italic.woff2?url';
import atkinson700 from '@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-700-normal.woff2?url';
import atkinson700i from '@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-700-italic.woff2?url';

export interface FontFace { family: string; weight: 400 | 600 | 700; style: 'normal' | 'italic'; url: string }

export const BUNDLED_FACES: readonly FontFace[] = [
  { family: 'minima Literata', weight: 400, style: 'normal', url: literata400 },
  { family: 'minima Literata', weight: 400, style: 'italic', url: literata400i },
  { family: 'minima Literata', weight: 700, style: 'normal', url: literata700 },
  { family: 'minima Literata', weight: 700, style: 'italic', url: literata700i },
  { family: 'minima Atkinson', weight: 400, style: 'normal', url: atkinson400 },
  { family: 'minima Atkinson', weight: 400, style: 'italic', url: atkinson400i },
  { family: 'minima Atkinson', weight: 700, style: 'normal', url: atkinson700 },
  { family: 'minima Atkinson', weight: 700, style: 'italic', url: atkinson700i },
];

/**
 * The app's own document adds the semibold of its book titles (bible §4.3). The publication
 * frame does not get it: a book's text knows only regular and bold.
 */
export const CHROME_FACES: readonly FontFace[] = [
  ...BUNDLED_FACES,
  { family: 'minima Literata', weight: 600, style: 'normal', url: literata600 },
];

/** One @font-face rule per face; `swap` keeps the fallback on screen until a face arrives. */
export function fontFaceCSS(faces: readonly FontFace[]): string {
  return faces.map(face => "@font-face { font-family: '" + face.family + "'; src: url(" + JSON.stringify(face.url)
    + ") format('woff2'); font-weight: " + face.weight + '; font-style: ' + face.style + '; font-display: swap; }').join(' ');
}

export interface ReadingFonts { css: string; dispose(): void }

/**
 * Fetches every bundled face and returns the @font-face CSS over blob URLs.
 * Rejects if a face can't be fetched; the caller then reads with the system
 * fallbacks. The caller owns the URLs: `dispose` revokes them.
 */
export async function loadReadingFonts(fetchFont: (url: string) => Promise<Response> = url => fetch(url)): Promise<ReadingFonts> {
  const urls: string[] = [];
  try {
    const faces: FontFace[] = [];
    for (const face of BUNDLED_FACES) {
      const response = await fetchFont(face.url);
      if (!response.ok) throw new Error('Reading font unavailable: ' + face.family);
      const url = URL.createObjectURL(await response.blob());
      urls.push(url);
      faces.push({ ...face, url });
    }
    return { css: fontFaceCSS(faces), dispose: () => urls.forEach(url => URL.revokeObjectURL(url)) };
  } catch (error) {
    urls.forEach(url => URL.revokeObjectURL(url));
    throw error;
  }
}
