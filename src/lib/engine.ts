/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight, Location, TocItem } from './model';
import { validateEpub } from './epub-validation';
import '@foliate/view.js';
import { makeBook } from '@foliate/view.js';
import { Overlayer } from '@foliate/overlayer.js';
import { readerCSS, type Typography, DEFAULT_TYPOGRAPHY } from './typography';

export interface Publication {
  metadata?: { title?: unknown; author?: unknown };
  dir?: string;
  toc?: TocItem[];
  sections: { linear?: string; createDocument?: () => Promise<Document> }[];
  resolveHref?: (href: string) => { index: number; anchor: (doc: Document) => Node | number | null } | null;
  transformTarget?: EventTarget;
  destroy?: () => void;
}
interface View extends HTMLElement {
  open(book: Publication): Promise<void>;
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  close(): void;
  goTo(target: string | number): Promise<unknown>;
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
  getCFI(index: number, range: Range): string;
  addAnnotation(annotation: { value: string; color: string }): Promise<unknown>;
  deleteAnnotation(annotation: { value: string; color: string }): Promise<unknown>;
  renderer: HTMLElement & { setStyles?: (css: string) => void };
}
export function metadataText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(metadataText).filter(Boolean).join(', ');
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return metadataText(obj.name ?? Object.values(obj)[0]);
  }
  return '';
}
export function sanitizeMarkup(source: string, type: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(source, type === 'text/html' ? 'text/html' : type === 'image/svg+xml' ? 'image/svg+xml' : 'application/xhtml+xml');
  if (doc.querySelector('parsererror')) throw new Error('Invalid publication markup');
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    if (['script','iframe','frame','frameset','object','embed','base','form','foreignobject','meta','animate','set','animatetransform','animatemotion'].includes(el.localName.toLowerCase())) {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.localName) || attr.localName === 'srcdoc' ||
        /^(javascript|vbscript):/i.test(attr.value.replace(/[\u0000-\u0020]/g, '')))
        el.removeAttributeNode(attr);
    }
  }
  // A publication document must not inherit the privileges of the application shell.
  if (type !== 'image/svg+xml') {
    const ns = doc.documentElement.namespaceURI;
    const head = doc.getElementsByTagNameNS(ns, 'head')[0];
    if (!head) throw new Error('Publication document has no head');
    const meta = doc.createElementNS(ns, 'meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; media-src blob: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    head.insertBefore(meta, head.firstChild);
  }
  return type === 'text/html' ? doc.documentElement.outerHTML : new XMLSerializer().serializeToString(doc);
}
export async function openPublication(file: File) {
  await validateEpub(file);
  const book = await makeBook(file);
  // Upstream also recommends strict CSP. Strip active markup as a second barrier.
  book.transformTarget?.addEventListener('load', event => {
    const detail = (event as CustomEvent<{ isScript: boolean; allow: boolean }>).detail;
    if (detail.isScript) detail.allow = false;
  });
  book.transformTarget?.addEventListener('data', event => {
    const detail = (event as CustomEvent<{ data: unknown; type: string }>).detail;
    if (['application/xhtml+xml','text/html','image/svg+xml'].includes(detail.type)) {
      detail.data = Promise.resolve(detail.data).then(async data =>
        sanitizeMarkup(data instanceof Blob ? await data.text() : String(data), detail.type));
    }
  });
  return book;
}
export interface Selection { cfi: string; text: string; section: number; chapter: string; offset: number; clear: () => void }
export interface EngineEvents {
  relocate: (location: Location) => void;
  select: (selection: Selection | null) => void;
  toggle: () => void;
  error: (error: unknown) => void;
  annotation: (cfi: string) => void;
}
export class ReaderEngine {
  private view: View;
  private location: Location | undefined;
  private disposed = false;
  private forwardPageTurn = false;
  private navigating = false;
  private annotations: Highlight[];
  private documents = new Map<number, Document>();
  private abort = new AbortController();
  constructor(private host: HTMLElement, readonly book: Publication, highlights: Highlight[], private events: EngineEvents) {
    this.annotations = [...highlights];
    this.view = document.createElement('foliate-view') as View;
    this.view.style.cssText = 'display:block;width:100%;height:100%';
    this.host.replaceChildren(this.view);
    this.on('relocate', event => {
      this.location = { ...event.detail as Location, forwardPageTurn: this.forwardPageTurn };
      this.forwardPageTurn = false;
      events.relocate(this.location);
    });
    this.on('external-link', event => event.preventDefault());
    this.on('show-annotation', event => events.annotation(event.detail.value));
    this.on('draw-annotation', event => event.detail.draw(Overlayer.highlight, { color: '#e5c76a' }));
    this.on('create-overlay', event => {
      const index = event.detail.index as number;
      queueMicrotask(() => {
        if (this.disposed) return;
        for (const h of this.annotations.filter(h => h.section === index)) this.draw(h);
      });
    });
    this.on('load', event => this.bindDocument(event.detail.doc, event.detail.index));
  }
  private on(name: string, listener: (event: CustomEvent) => void) {
    this.view.addEventListener(name, listener as EventListener, { signal: this.abort.signal });
  }
  async start(cfi: string | null, dark = false, typography = DEFAULT_TYPOGRAPHY) {
    await this.view.open(this.book);
    this.view.renderer.setAttribute('flow', 'paginated');
    this.setAppearance(dark, typography);
    await this.view.init({ lastLocation: cfi ?? undefined, showTextStart: true });
  }
  private bindDocument(doc: Document, section: number) {
    if (this.documents.get(section) === doc) return;
    this.documents.set(section, doc);
    const options = { signal: this.abort.signal };
    const selection = () => {
      const s = doc.getSelection();
      if (!s || s.isCollapsed || !s.rangeCount || !s.toString().trim()) {
        this.events.select(null);
        return;
      }
      const range = s.getRangeAt(0);
      if (!doc.body?.contains(range.commonAncestorContainer)) return;
      const prefix = doc.createRange();
      prefix.selectNodeContents(doc.body);
      prefix.setEnd(range.startContainer, range.startOffset);
      try {
        this.events.select({
          cfi: this.view.getCFI(section, range), text: s.toString().trim(),
          section, chapter: this.location?.tocItem?.label ?? 'Section ' + (section + 1),
          offset: prefix.toString().length, clear: () => s.removeAllRanges(),
        });
      } catch (e) { this.events.error(e); }
    };
    doc.addEventListener('selectionchange', selection, options);
    doc.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        this.navigate(e.key === 'ArrowLeft' ? -1 : 1).catch(this.events.error);
      } else if (e.key === 'Escape') this.events.toggle();
    }, options);
    doc.addEventListener('click', e => {
      if (doc.getSelection()?.toString().trim() || (e.target as Element | null)?.closest?.('a')) return;
      const width = doc.defaultView?.innerWidth ?? 1;
      const ratio = e.clientX / width;
      if (ratio < 0.18 || ratio > 0.82) this.navigate(ratio < 0.18 ? -1 : 1).catch(this.events.error);
      else this.events.toggle();
    }, options);
  }
  async navigate(direction: number) {
    if (this.navigating || this.disposed) return;
    this.navigating = true;
    this.forwardPageTurn = this.book.dir === 'rtl' ? direction < 0 : direction > 0;
    try {
      await (direction < 0 ? this.view.goLeft() : this.view.goRight());
    } finally {
      this.forwardPageTurn = false;
      this.navigating = false;
    }
  }
  async goTo(target: string) {
    if (this.navigating || this.disposed) return;
    this.navigating = true;
    this.forwardPageTurn = false;
    try { return await this.view.goTo(target); }
    finally { this.navigating = false; }
  }
  private draw(h: Highlight) {
    this.view.addAnnotation({ value: h.cfi, color: '#e5c76a' }).catch(this.events.error);
  }
  add(h: Highlight) { this.annotations.push(h); this.draw(h); }
  remove(h: Highlight) {
    this.annotations = this.annotations.filter(x => x.id !== h.id);
    return this.view.deleteAnnotation({ value: h.cfi, color: '#e5c76a' });
  }
  setAppearance(dark: boolean, typography: Typography) {
    this.view.renderer.setAttribute('margin', typography.margin + 'px');
    this.view.renderer.setStyles?.(readerCSS(dark, typography));
  }
  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.view.close();
    this.book.destroy?.();
    this.host.replaceChildren();
    this.documents.clear();
  }
}
