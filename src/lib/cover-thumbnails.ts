// SPDX-License-Identifier: MPL-2.0
/**
 * Device-local cover thumbnails for the library grid (LIB-003).
 *
 * A thumbnail is made in the WebView from the cover of a book the reader has
 * open, so no catalog read ever parses or loads publication bytes (LIB-004).
 * It is a cache: it is never synced, and any failure just leaves the
 * typographic cover in place.
 */

export const THUMBNAIL_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ThumbnailMime = (typeof THUMBNAIL_MIMES)[number];
/** Same bound as the native store. */
export const MAX_THUMBNAIL_BYTES = 256 * 1024;
const BOX = { width: 240, height: 360 };
const QUALITY = 0.82;

/** Where thumbnails live on this device: SQLite natively, IndexedDB in preview. */
export interface CoverStore {
  read(id: string): Promise<Blob | undefined>;
  write(id: string, image: Blob): Promise<void>;
}

/** Turns a publication cover into a small image, or `null` when it cannot. */
export type Shrink = (cover: Blob) => Promise<Blob | null>;

/** Wire form shared with the native commands. */
export interface ThumbnailWire { mime: ThumbnailMime; encoded: string }

/** The largest size inside 240 × 360 with the cover's proportions, never enlarged. */
export function thumbnailSize(width: number, height: number): { width: number; height: number } | null {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = Math.min(1, BOX.width / width, BOX.height / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function isMime(value: unknown): value is ThumbnailMime {
  return THUMBNAIL_MIMES.includes(value as ThumbnailMime);
}

export async function encodeThumbnail(image: Blob): Promise<ThumbnailWire> {
  if (!isMime(image.type)) throw new Error('Unsupported thumbnail type');
  const bytes = new Uint8Array(await image.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mime: image.type, encoded: btoa(binary) };
}

/** A validated thumbnail from an untrusted reply, or `null`. */
export function decodeThumbnail(value: unknown): Blob | null {
  if (typeof value !== 'object' || value === null) return null;
  const { mime, encoded } = value as Record<string, unknown>;
  if (!isMime(mime) || typeof encoded !== 'string' || encoded.length === 0) return null;
  if (encoded.length > Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4) return null;
  let binary: string;
  try { binary = atob(encoded); } catch { return null; }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

/** A made thumbnail that the device stores accept. */
function usable(image: Blob | null): image is Blob {
  return image !== null && isMime(image.type) && image.size > 0 && image.size <= MAX_THUMBNAIL_BYTES;
}

/**
 * The thumbnail maker of a listed file's cover (LIB-008): the bytes found in the EPUB, shrunk
 * like a book's own cover. `null` leaves the typographic cover.
 */
export function listedThumbnail(shrink: Shrink = canvasShrink) {
  return async (bytes: Uint8Array, mime: string): Promise<ThumbnailWire | null> => {
    const image = await shrink(new Blob([bytes.slice()], { type: mime }));
    return usable(image) ? encodeThumbnail(image) : null;
  };
}

/** Draws the cover at thumbnail size and encodes it as JPEG. */
export const canvasShrink: Shrink = async cover => {
  const bitmap = await createImageBitmap(cover);
  try {
    const size = thumbnailSize(bitmap.width, bitmap.height);
    if (!size) return null;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
  } finally {
    bitmap.close();
  }
};

/** Makes, keeps and shows thumbnails. Owns the object URLs it hands out. */
export class CoverShelf {
  private readonly urls = new Map<string, string | null>();

  constructor(private readonly store: CoverStore, private readonly shrink: Shrink = canvasShrink) {}

  /** Makes this book's thumbnail if the device has none yet. True when one was made. */
  async remember(id: string, cover: () => Promise<Blob | null | undefined> | Blob | null | undefined): Promise<boolean> {
    try {
      if (await this.store.read(id)) return false;
      const source = await cover();
      if (!source) return false;
      const image = await this.shrink(source);
      if (!usable(image)) return false;
      await this.store.write(id, image);
      this.forget(id);
      return true;
    } catch {
      return false;
    }
  }

  /** An object URL for the book's thumbnail, or `null` for a typographic cover. */
  async url(id: string): Promise<string | null> {
    if (this.urls.has(id)) return this.urls.get(id) ?? null;
    let image: Blob | undefined;
    try { image = await this.store.read(id); } catch { return null; }
    if (this.urls.has(id)) return this.urls.get(id) ?? null;
    const url = image ? URL.createObjectURL(image) : null;
    this.urls.set(id, url);
    return url;
  }

  dispose(): void {
    for (const id of [...this.urls.keys()]) this.forget(id);
  }

  private forget(id: string): void {
    const url = this.urls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.urls.delete(id);
  }
}
