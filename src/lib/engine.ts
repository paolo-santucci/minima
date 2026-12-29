/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight, Location, TocItem } from './model';
import { validateEpub } from './epub-validation';
import type { LocatorResolution, LocatorValidator } from './sync/materialization-contract';
import '@foliate/view.js';
import { makeBook } from '@foliate/view.js';
import { Overlayer } from '@foliate/overlayer.js';
import { pageLayout, readerCSS, type PageLayout, type Typography, DEFAULT_TYPOGRAPHY } from './typography';
import { tapAction, type TapPreset } from './tap-zones';
import { pageGeometry } from './page-geometry';
import { EdgeScroll, type ScrollDirection, type ScrollEdges } from './edge-scroll';
import { releaseSpeed, SWIPE_MIN_DISTANCE } from './swipe-release';
import { SelectionTurn, type PageAsked } from './selection-turn';
import { PAGE_TOKENS, highlightFill, isEink, type AppearanceName } from './appearance';
import { lastVisibleLines } from './passage-anchor';
import type { AnchorRect } from './selection-bar-placement';
import { HIGHLIGHT_LIMITS, type TextSpan, type UnionRange } from './highlight-merge';

/** DOM Range.compareBoundaryPoints modes, as numbers because the unit tests have no Range global. */
const RANGE_START_TO_START = 0;
const RANGE_END_TO_END = 2;

export interface Publication {
  metadata?: { title?: unknown; author?: unknown };
  dir?: string;
  toc?: TocItem[];
  rendition?: { layout?: string };
  sections: { linear?: string; cfi?: string; createDocument?: () => Promise<Document>; unload?: () => void }[];
  resolveHref?: (href: string) => { index: number; anchor: (doc: Document) => Node | number | null } | null;
  resolveCFI?: (cfi: string) => { index: number; anchor: (doc: Document) => unknown } | null;
  transformTarget?: EventTarget;
  getCover?: () => Promise<Blob | null> | Blob | null;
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
  addAnnotation(annotation: { value: string }): Promise<unknown>;
  deleteAnnotation(annotation: { value: string }): Promise<unknown>;
  /**
   * `page` and `pages` count the paginator's pages, including one empty page at each end.
   * `atEnd`, `scrolled`, `viewSize`, `size`, `start` and `end` exist on the paginator only; the
   * fixed-layout renderer has none of them. Scrolled, the sizes are pixels along the chapter.
   */
  renderer: HTMLElement & {
    setStyles?: (css: string) => void; page?: number; pages?: number;
    atEnd?: boolean; scrolled?: boolean; viewSize?: number; size?: number; start?: number; end?: number;
    next?: (distance?: number) => Promise<unknown>; prev?: (distance?: number) => Promise<unknown>;
    snap?: (vx: number, vy: number) => void;
    getContents(): { doc: Document; index?: number; overlayer?: { hitTest(point: { x: number; y: number }): unknown[] } }[];
  };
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
export interface Selection {
  cfi: string; text: string; section: number; chapter: string; offset: number; clear: () => void;
  /** Bounding box of the range's client rects in window coordinates: the selection bar's anchor. */
  rect: AnchorRect;
}
/** A highlight the reader tapped or right-clicked, and where it is in the window. */
export interface AnnotationTarget { cfi: string; rect: AnchorRect }
/** A relocate report; `navigated` is true only for the relocate that follows `navigate()` or `goTo()`. */
export type EngineLocation = Location & { navigated: boolean };
export interface EngineEvents {
  relocate: (location: EngineLocation) => void;
  select: (selection: Selection | null) => void;
  toggle: () => void;
  error: (error: unknown) => void;
  annotation: (target: AnnotationTarget) => void;
  /** Whether temporary chrome is over the page, where a tap closes it (bible §9.1). */
  controlsOpen?: () => boolean;
  /** A key pressed inside the book; the application owns what keys do, in and out of the frame. */
  key?: (event: KeyboardEvent) => void;
  /** The reader turned or jumped, as opposed to the page being laid out again. */
  turned?: () => void;
  /** The text moved under the reader in the Scroll layout, so anything placed beside it is misplaced. */
  scrolled?: () => void;
  /** A forward page turn was requested while the book's last page was shown; nothing turns. */
  pastEnd?: () => void;
}

/** Swipes starting this close to a side edge of the window belong to the system (bible §9.2). */
const SWIPE_GESTURE_INSET = 24;
// <!-- CANON GAP: bible §9.2 gives no swipe distance and no gesture inset width. -->
/** The anchor of a tapped highlight whose range reported no rects; it only keeps the bar on screen. */
const ORIGIN_RECT: AnchorRect = { left: 0, top: 0, right: 0, bottom: 0 };

/** CSS pixels of one wheel line, for the devices that report lines. */
const EDGE_WHEEL_LINE = 20;
/** Lines of the last screen kept in view when a scrolled page turns, so no line is cut in two. */
const TURN_OVERLAP_LINES = 2;
/** Lines an arrow key moves the text in the Scroll layout. */
const ARROW_LINES = 3;
/** Characters of a word cut by a page break; text without spaces, as in Chinese, must not run on for a page. */
const LONGEST_WORD = 30;
/** Longer than the paginator's own 250 ms wait before it reports where a scroll ended. */
const SCROLL_REPORT_DELAY = 400;
/** How long a dragged selection rests on E-ink before it is reported, in ms: longer than the rest that turns the page. */
const SELECTION_REST = 1000;
/** The same once the finger is up: the last change can be announced just after it. */
const SELECTION_RELEASED = 100;
/** How long after the release an end is still held where it turned the page, in ms: a slow device tells of it late. */
const TURN_RELEASED = 300;
/** How near to the line of the turn a dragged end counts as still there, in lines: a finger trembles. */
const TURN_LINES = 1.5;

/** The two boundary points of a selection, and which of them moved last: the one under the finger. */
interface SelectionEnds { range: StaticRangeInit; moving: 'start' | 'end' | null }

interface HighlightHit { cfi: string; range: Range | undefined }

export class ReaderEngine {
  private view: View;
  private location: EngineLocation | undefined;
  private disposed = false;
  private forwardPageTurn = false;
  private navigated = false;
  private navigating = false;
  private pageTurnMotion = false;
  private annotations: Highlight[];
  private appearance: AppearanceName = 'paper';
  private typography: Typography = DEFAULT_TYPOGRAPHY;
  private fontFaces = '';
  /** `prefers-contrast: more`: the book's ink is raised like the chrome's (bible §4.1). */
  private moreContrast = false;
  /** Which tap zones the page uses (bible §9.1); set by the reader from its preference. */
  tapPreset: TapPreset = 'edges';
  private documents = new Map<number, Document>();
  private abort = new AbortController();
  private resize: ResizeObserver | undefined;
  private width = 0;
  /** Whether the last press began with text selected: the press itself may drop the selection before the click. */
  private pressedOnSelection = false;
  /** The document that last reported a selection, so a relayout can report it again; null once it was cleared. */
  private reported: { doc: Document; section: number; selection: Selection } | null = null;
  /** Where the selection's ends were at its last change; null while nothing is selected. */
  private selectionEnds: SelectionEnds | null = null;
  /** Whether a finger or the mouse is what moves the selection, and not the keys, which the paginator follows. */
  private pointerSelects = false;
  /** The touch under way, and whether text was selected at some moment of it: dragging a handle can empty the selection. */
  private touch: { selects: boolean } | null = null;
  /** The text on the page shown, from the last relocate. */
  private shown: Range | null = null;
  private selectionTurn = new SelectionTurn(direction => { this.turnWithSelection(direction).catch(this.events.error); });
  /** Where the dragged end was when it turned the page, until it comes away from there or is let go. */
  private turnedAt: { direction: -1 | 1; top: number | null } | null = null;
  private selectionReport: ReturnType<typeof setTimeout> | undefined;
  private layout: PageLayout = 'pages';
  /** The scroll offset of the last relocate, to notice a scroll the paginator did not report. */
  private reportedStart = 0;
  /** How far the page was dragged at most since the last relocate, in CSS pixels. */
  private furthestDrag = 0;
  /** A finger lifted while a turn was running, so the page may still need to settle. */
  private snapPending = false;
  /** Whether the last report found the page somewhere else than the report before it. */
  private moved = false;
  /** Where the last scroll event left the chapter, and when (`performance.now()`). */
  private lastScroll = { start: 0, at: -Infinity };
  private scrollReport: ReturnType<typeof setTimeout> | undefined;
  constructor(private host: HTMLElement, readonly book: Publication, highlights: Highlight[], private events: EngineEvents) {
    this.annotations = [...highlights];
    this.view = document.createElement('foliate-view') as View;
    this.view.style.cssText = 'display:block;width:100%;height:100%';
    this.host.replaceChildren(this.view);
    this.on('relocate', event => {
      this.location = { ...event.detail as Location, pagesLeft: this.pagesLeft(), forwardPageTurn: this.forwardPageTurn, navigated: this.navigated };
      this.forwardPageTurn = false;
      this.navigated = false;
      events.relocate(this.location);
    });
    this.on('external-link', event => event.preventDefault());
    this.on('show-annotation', event => {
      const range = event.detail.range as Range | undefined;
      events.annotation({ cfi: event.detail.value, rect: this.windowRect(range, range?.startContainer?.ownerDocument ?? undefined) ?? ORIGIN_RECT });
    });
    this.on('draw-annotation', event => event.detail.draw((rects: unknown[]) => this.mark(rects)));
    this.on('create-overlay', event => {
      const index = event.detail.index as number;
      queueMicrotask(() => {
        if (this.disposed) return;
        for (const h of this.annotations.filter(h => h.section === index)) this.draw(h);
      });
    });
    this.on('load', event => this.bindDocument(event.detail.doc, event.detail.index));
    this.on('pointerdown', () => this.notePress());
    // The margins beside the measure are outside the page frames; their touches pass through the view.
    this.guardGestureInset(this.view);
    // Its own clicks never get here.
    this.on('click', event => {
      const { clientX, clientY } = event as unknown as MouseEvent;
      this.tap(clientX, clientY);
    });
  }
  /** Content pages after the visible one in this section, for the status line (bible §4.5). */
  private pagesLeft(): number | null {
    const { page, pages, scrolled } = this.view.renderer;
    if (scrolled || typeof page !== 'number' || typeof pages !== 'number' || pages <= 2) return null;
    return Math.max(0, pages - 2 - page);
  }
  private on(name: string, listener: (event: CustomEvent) => void) {
    this.view.addEventListener(name, listener as EventListener, { signal: this.abort.signal });
  }
  /**
   * One highlight style per appearance (bible §4.2): the tint plus an underline,
   * or the underline alone where the appearance has no tint (E-ink).
   */
  private mark(rects: unknown[]) {
    const t = PAGE_TOKENS[this.appearance];
    const underline = Overlayer.underline(rects, { color: t.highlightMark, width: t.highlightWidth });
    const fill = highlightFill(this.appearance);
    if (fill === null) return underline;
    const tint = Overlayer.highlight(rects, { color: fill });
    tint.append(underline);
    return tint;
  }
  async start(cfi: string | null, appearance: AppearanceName = 'paper', typography = DEFAULT_TYPOGRAPHY, moreContrast = false) {
    await this.view.open(this.book);
    this.view.renderer.setAttribute('flow', 'paginated');
    this.refuseSelectionTurns();
    this.settleTouches();
    if (this.pageTurnMotion) this.view.renderer.setAttribute('animated', '');
    this.appearance = appearance;
    this.setAppearance(appearance, typography, moreContrast);
    // The geometry is in pixels of the page's width, so it follows rotation and window resizes.
    if (typeof ResizeObserver === 'function') {
      this.resize = new ResizeObserver(() => { if (this.host.clientWidth !== this.width) this.applyGeometry(); });
      this.resize.observe(this.host);
    }
    // Ahead of the view's own listener, which builds the location: a scroll by finger, wheel or
    // scrollbar is the reader's own move, like a turn, though it does not pass through navigate().
    this.view.renderer.addEventListener?.('relocate', event => {
      if ((event as CustomEvent<{ reason?: string }>).detail?.reason === 'scroll') this.navigated = true;
      this.shown = (event as CustomEvent<{ range?: Range }>).detail?.range ?? null;
      const start = this.view.renderer.start ?? 0;
      this.moved = Math.abs(start - this.reportedStart) > 1;
      this.reportedStart = start;
      this.furthestDrag = 0;
    }, { signal: this.abort.signal, capture: true });
    this.view.renderer.addEventListener?.('scroll', () => { this.furthestDrag = Math.max(this.furthestDrag, Math.abs(this.dragged())); this.holdPage(); this.followScroll(); }, { signal: this.abort.signal });
    // A swipe turns inside the paginator, without passing through navigate(). The paginator snaps after
    // every touch, a tap too, so only a snap that lands on another page is a turn.
    this.view.renderer.addEventListener?.('relocate', event => {
      if ((event as CustomEvent<{ reason?: string }>).detail?.reason === 'snap' && this.moved) this.events.turned?.();
    }, { signal: this.abort.signal });
    await this.view.init({ lastLocation: cfi ?? undefined, showTextStart: true });
  }
  /**
   * The paginator follows a pointer-drag selection that ends beyond the visible page by turning the
   * page itself, 700 ms after the last selection change: it holds a drag still, and it also fires after
   * the button is released (foliate-js `checkPointerSelection`). Only a selection still held at the edge
   * of the page's text turns it (`SelectionTurn`), so a turn that `navigate()` did not ask for is dropped.
   * Taps, keys and the page buttons all go through `navigate()`; a swipe snaps inside the paginator
   * without `next` or `prev`.
   *
   * Scrolled, a turn also gets its distance here, and one past either end of the book is dropped: the
   * paginator would look for a section that does not exist, throw, and refuse every later turn.
   */
  private refuseSelectionTurns() {
    const { renderer } = this.view;
    for (const direction of ['next', 'prev'] as const) {
      const turn = renderer[direction]?.bind(renderer);
      if (!turn) continue;
      const step = direction === 'next' ? 1 : -1;
      renderer[direction] = (distance?: number) => {
        if (!this.navigating) return Promise.resolve();
        if (!renderer.scrolled) return turn(distance);
        if (this.atEdge(step) && !this.hasSectionBeyond(step)) return Promise.resolve();
        return turn(distance ?? this.screenDistance());
      };
    }
  }
  /** How far the page stands from where the last relocate left it, in CSS pixels, positive towards the next page. */
  private dragged(): number { return (this.view.renderer.start ?? 0) - this.reportedStart; }
  /**
   * The paginator snaps to a page after every touch, a tap too. Where a CSS pixel is not a whole
   * number of screen pixels (many Android phones), a page never rests exactly on the offset it snaps
   * to, so the snap of a tap slides back to the page the tap has just left, against the turn. A snap
   * with nothing to settle is therefore dropped, and one asked for during a turn waits for its end.
   */
  private settleTouches() {
    const { renderer } = this.view;
    const snap = renderer.snap?.bind(renderer);
    if (!snap) return;
    renderer.snap = (vx, vy) => {
      if (this.navigating) { this.snapPending = true; return; }
      const moved = this.dragged();
      if (Math.abs(moved) <= 1) return;
      const furthest = Math.max(this.furthestDrag, Math.abs(moved));
      // The paginator's speed follows the finger, which goes the other way in a right-to-left chapter.
      const forward = renderer.getAttribute('dir') === 'rtl' ? -1 : 1;
      const settled = (speed: number) => forward * releaseSpeed({ moved, furthest, speed: forward * speed });
      snap(settled(vx), settled(vy));
    };
  }
  /** Whether text is selected on a page of the Pages layout, where the page must not move under the finger. */
  private holdsPage(): boolean {
    const { scrolled, start } = this.view.renderer;
    if (scrolled || typeof start !== 'number') return false;
    return !!this.touch?.selects || this.view.renderer.getContents().some(({ doc }) => hasSelection(doc));
  }
  /**
   * Puts the page back where it rested while text is selected. The browser scrolls the paginator's box by
   * itself to follow a selection that nears its edge, and leaves it between two pages; the scroll event
   * comes before the frame is drawn, so the reader never sees the page move.
   */
  private holdPage() {
    if (this.navigating || !this.holdsPage()) return;
    const moved = this.dragged();
    if (Math.abs(moved) <= 1) return;
    // `start` has no sign, while a right-to-left chapter scrolls towards negative offsets.
    const back = this.view.renderer.getAttribute('dir') === 'rtl' ? moved : -moved;
    this.view.renderer.scrollBy(back, back);
  }
  /** Settles a page that a finger dragged and left during a turn. */
  private settleAfterTurn() {
    if (!this.snapPending) return;
    this.snapPending = false;
    if (!this.disposed) this.view.renderer.snap?.(0, 0);
  }
  private lineHeight(): number { return this.typography.lineHeight * 16 * this.typography.size / 100; }
  /** How far one turn scrolls: a screen, less the lines kept in view; never less than half a screen.
   * Distances are whole pixels: WebKit drops the fraction, so a turn and its way back would not meet. */
  private screenDistance(): number {
    const size = this.view.renderer.size ?? 0;
    return Math.round(Math.max(size / 2, size - TURN_OVERLAP_LINES * this.lineHeight()));
  }
  /** Which ends of the chapter are on screen; the 2 px are the paginator's own tolerance. */
  private scrollEdges(): ScrollEdges {
    const { scrolled, start = 0, end = 0, viewSize = 0 } = this.view.renderer;
    return { start: !!scrolled && start <= 2, end: !!scrolled && viewSize - end <= 2 };
  }
  /**
   * The ends that were on screen before a wheel event of time `at`. The browser may scroll first and
   * tell the page of the wheel after, so an end that this very event reached is already on screen.
   */
  private edgesBefore(at: number): ScrollEdges {
    const { start = 0 } = this.view.renderer;
    const movedSince = this.lastScroll.at >= at || Math.abs(start - this.lastScroll.start) > 1;
    return movedSince ? { start: false, end: false } : this.scrollEdges();
  }
  private atEdge(direction: ScrollDirection): boolean {
    const edges = this.scrollEdges();
    return direction > 0 ? edges.end : edges.start;
  }
  private hasSectionBeyond(direction: ScrollDirection): boolean {
    const index = this.view.renderer.getContents()[0]?.index;
    if (index === undefined) return false;
    const beyond = direction > 0 ? this.book.sections.slice(index + 1) : this.book.sections.slice(0, index);
    return beyond.some(section => section.linear !== 'no');
  }
  /** Leaves the chapter by scrolling on. The end of the book is no turn past it (`pastEnd`): only a key or a tap is. */
  private async crossChapter(direction: ScrollDirection) {
    if (this.navigating || this.disposed || !this.hasSectionBeyond(direction)) return;
    this.navigating = true;
    this.navigated = true;
    this.events.turned?.();
    try { await (direction > 0 ? this.view.renderer.next?.() : this.view.renderer.prev?.()); }
    finally { this.navigated = false; this.navigating = false; }
  }
  /**
   * Moves the text by a few lines, for the arrow keys of the Scroll layout. A press at the chapter's
   * end goes on to the next one; `held` keys stop there, so holding ↓ never runs through the book.
   */
  async scrollLines(direction: ScrollDirection, held = false) {
    if (this.navigating || this.disposed || !this.view.renderer.scrolled) return;
    if (this.atEdge(direction)) { if (!held) await this.crossChapter(direction); return; }
    const { renderer } = this.view;
    const distance = Math.round(ARROW_LINES * this.lineHeight());
    this.navigating = true;
    this.navigated = true;
    try { await (direction > 0 ? renderer.next?.(distance) : renderer.prev?.(distance)); }
    finally { this.navigated = false; this.navigating = false; }
  }
  /** Keeps a selection's anchor on its text while the page scrolls, and sees that the place is reported. */
  private followScroll() {
    this.lastScroll = { start: this.view.renderer.start ?? 0, at: performance.now() };
    if (this.disposed || !this.view.renderer.scrolled) return;
    this.events.scrolled?.();
    if (this.reported) {
      const { doc, selection } = this.reported;
      const live = doc.getSelection();
      const rect = live?.rangeCount ? this.windowRect(live.getRangeAt(0), doc) : null;
      if (rect) this.events.select({ ...selection, rect });
    }
    clearTimeout(this.scrollReport);
    this.scrollReport = setTimeout(() => this.reportMissedScroll().catch(this.events.error), SCROLL_REPORT_DELAY);
  }
  /**
   * After each jump or relayout the paginator ignores one scroll, taking it for its own. When its
   * jump moved nothing (the start of a chapter), the scroll it ignores is the reader's, and the
   * place would be neither saved nor kept. A turn of no distance makes it report where it is.
   */
  private async reportMissedScroll() {
    const { renderer } = this.view;
    if (this.navigating || this.disposed || !renderer.scrolled) return;
    if (Math.abs((renderer.start ?? 0) - this.reportedStart) <= 1) return;
    const edges = this.scrollEdges();
    if (edges.start && edges.end) return;
    this.navigating = true;
    this.navigated = true;
    try {
      // `next` reads 0 as "a whole screen", so back at the start the distance is the least above it.
      await (edges.start ? renderer.next?.(Number.MIN_VALUE) : renderer.prev?.(0));
    } finally { this.navigated = false; this.navigating = false; }
  }
  private highlightAt(doc: Document, point: { x: number; y: number }): HighlightHit | null {
    const overlayer = this.view.renderer.getContents?.().find(c => c.doc === doc)?.overlayer;
    const [cfi, range] = overlayer?.hitTest(point) ?? [];
    return typeof cfi === 'string' ? { cfi, range: range as Range | undefined } : null;
  }
  /**
   * The highlight that has a line both above and below `point`. A highlight covers its lines and not the
   * space between them, about a tenth of the text's height, where a finger lands as easily as elsewhere.
   */
  private highlightAround(doc: Document, { x, y }: { x: number; y: number }): HighlightHit | null {
    const reach = this.lineHeight() / 2;
    const above = this.highlightAt(doc, { x, y: y - reach });
    return above && above.cfi === this.highlightAt(doc, { x, y: y + reach })?.cfi ? above : null;
  }
  private reportHighlight(doc: Document, { cfi, range }: HighlightHit, { clientX, clientY }: MouseEvent) {
    this.events.annotation({ cfi, rect: this.windowRect(range, doc) ?? this.pointRect(doc, clientX, clientY) });
  }
  private bindDocument(doc: Document, section: number) {
    if (this.documents.get(section) === doc) return;
    this.documents.set(section, doc);
    const options = { signal: this.abort.signal };
    doc.addEventListener('selectionchange', () => this.followSelection(doc, section), options);
    doc.addEventListener('contextmenu', e => {
      const hit = this.highlightAt(doc, e) ?? this.highlightAround(doc, e);
      if (!hit) return;
      e.preventDefault();
      this.reportHighlight(doc, hit, e);
    }, options);
    doc.addEventListener('pointerdown', () => this.notePress(), options);
    doc.addEventListener('keydown', e => this.events.key?.(e), options);
    this.guardGestureInset(doc);
    this.bindSelection(doc, section);
    doc.addEventListener('click', e => {
      if (doc.getSelection()?.toString().trim() || (e.target as Element | null)?.closest?.('a')) return;
      // A tap on a highlight belongs to the highlight and never turns a page.
      // The view reports one that lands on a line; the space between two lines is left to us.
      if (this.highlightAt(doc, e)) return;
      const around = this.highlightAround(doc, e);
      if (around) { this.reportHighlight(doc, around, e); return; }
      // The paginator makes the frame as wide as the whole section and scrolls it, so the
      // event's coordinates only become a place on the visible page once offset by the frame.
      const page = this.host.getBoundingClientRect();
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
      this.tap((frame?.left ?? page.left) + e.clientX, (frame?.top ?? page.top) + e.clientY);
    }, options);
    this.bindSwipe(doc);
    this.bindEdgeScroll(doc);
  }
  /**
   * Follows a selection while it is made: the page holds still, and an end held at the edge of its text
   * turns it. The paginator drags and snaps the page on every touch, the ones that move a selection
   * too, and cancels them, so those touches stop here, ahead of it.
   */
  private bindSelection(doc: Document, section: number) {
    const options = { signal: this.abort.signal, capture: true, passive: true };
    const release = () => {
      // Notes where the ends are now: the last change may be announced only after the release.
      this.followEnds(doc);
      this.selectionTurn.released();
      const turnedAt = this.turnedAt;
      // Android can make the last change after it tells of the release, with the finger still at the corner.
      if (turnedAt) setTimeout(() => { if (this.turnedAt === turnedAt) this.turnedAt = null; }, TURN_RELEASED);
      if (this.selectionReport !== undefined) this.reportSelectionAfter(SELECTION_RELEASED, doc, section);
    };
    const holdTouch = (event: Event) => { if (this.holdsPage()) event.stopImmediatePropagation(); };
    doc.addEventListener('pointerdown', () => { this.pointerSelects = true; }, options);
    doc.addEventListener('keydown', () => { this.pointerSelects = false; }, options);
    doc.addEventListener('touchstart', () => { this.touch = { selects: hasSelection(doc) }; }, options);
    doc.addEventListener('selectionchange', () => {
      if (this.touch && hasSelection(doc)) this.touch.selects = true;
      this.holdPage();
      if (this.followEnds(doc)) this.selectionTurn.moved(this.pageAsked(doc));
    }, options);
    doc.addEventListener('pointerup', release, options);
    // Android tells the page nothing of a handle while it is dragged, but asks for a menu once it is let go.
    doc.addEventListener('contextmenu', release, options);
    doc.addEventListener('touchmove', holdTouch, options);
    doc.addEventListener('touchend', event => {
      release();
      holdTouch(event);
      this.touch = null;
    }, options);
    doc.addEventListener('touchcancel', () => {
      this.touch = null;
      // The browser takes a touch over by cancelling it, and the paginator settles only when a finger
      // lifts: a page dragged a little before that would stay between two pages.
      if (!this.holdsPage() && !this.view.renderer.scrolled) this.view.renderer.snap?.(0, 0);
    }, options);
  }
  /** Notes a change of the selection and corrects a dragged end that took too much; false when nothing new is asked for. */
  private followEnds(doc: Document): boolean {
    const before = this.selectionEnds;
    if (!this.noteSelectionEnds(doc)) return false;
    if (before && this.restsAfterTurn(doc)) { this.putSelectionBack(doc, before); return false; }
    if (before) this.keepSelectionOnPage(doc, before);
    return true;
  }
  /** Notes where the selection's ends are, and which of them moved; false when neither has. */
  private noteSelectionEnds(doc: Document): boolean {
    const s = doc.getSelection();
    if (!s?.rangeCount) { this.selectionEnds = null; return true; }
    const { startContainer, startOffset, endContainer, endOffset } = s.getRangeAt(0);
    const before = this.selectionEnds?.range;
    const startMoved = !before || startContainer !== before.startContainer || startOffset !== before.startOffset;
    const endMoved = !before || endContainer !== before.endContainer || endOffset !== before.endOffset;
    if (!startMoved && !endMoved) return false;
    // Both at once is a new selection (a word, the whole text), not an end that a finger drags.
    const moving = startMoved && endMoved ? null : startMoved ? 'start' : 'end';
    this.selectionEnds = { range: { startContainer, startOffset, endContainer, endOffset }, moving };
    return true;
  }
  /** The end of the selection that a finger or the mouse is dragging, on a page of the Pages layout. */
  private draggedEnd(doc: Document): Range | null {
    const s = doc.getSelection();
    const moving = this.selectionEnds?.moving;
    if (!this.pointerSelects || !moving || !s?.rangeCount || this.view.renderer.scrolled || this.shown?.startContainer.ownerDocument !== doc) return null;
    const end = s.getRangeAt(0).cloneRange();
    end.collapse(moving === 'start');
    return end;
  }
  /**
   * Puts a dragged end back where it was when it leaves the text on the page. The other pages lie beside
   * this one, out of sight: past the page's side, or below its last line on iOS, the browser takes text
   * from there, up to the end of the chapter, and the reader would keep a passage never seen.
   */
  private keepSelectionOnPage(doc: Document, before: SelectionEnds) {
    const end = this.draggedEnd(doc);
    if (!end || !this.shown) return;
    const beyond = textBetween(this.shown, 'end', end, 'start') || textBetween(end, 'start', this.shown, 'start');
    // Android selects whole words, so a word that the page break cuts may end or begin on the other page.
    if (beyond.trim().length <= LONGEST_WORD && !/\s/.test(beyond.trim())) return;
    this.putSelectionBack(doc, before);
  }
  private putSelectionBack(doc: Document, before: SelectionEnds) {
    const { startContainer, startOffset, endContainer, endOffset } = before.range;
    // The end that stays is the anchor, so the browser goes on moving the other one.
    if (this.selectionEnds?.moving === 'end') doc.getSelection()?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
    else doc.getSelection()?.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
    this.noteSelectionEnds(doc);
  }
  /** The page a dragged end asks for: it is at the last text of this one (1), at its first (-1), or neither. */
  private pageAsked(doc: Document): PageAsked {
    const end = this.draggedEnd(doc);
    const { page, pages } = this.view.renderer;
    if (!end || !this.shown || page === undefined || pages === undefined) return 0;
    // Where a page break cuts a word, the paginator can be one letter off.
    const isAtEdge = (left: string) => left.trim().length <= 1;
    // The first and last pages of the paginator are blank, and a selection cannot leave its chapter.
    if (page < pages - 2 && isAtEdge(textBetween(end, 'start', this.shown, 'end'))) return 1;
    return page > 1 && isAtEdge(textBetween(this.shown, 'start', end, 'start')) ? -1 : 0;
  }
  /**
   * Whether the dragged end is still where it turned the page. The finger has not moved, but the page under it
   * is another one: its corner would take the whole of a page that the reader has not read yet.
   */
  private restsAfterTurn(doc: Document): boolean {
    const end = this.draggedEnd(doc);
    if (!this.turnedAt || !end) return false;
    const { direction, top } = this.turnedAt;
    const now = lineTop(end, direction);
    const near = top !== null && now !== null && direction * (now - top) > -TURN_LINES * this.lineHeight();
    if (near || this.pageAsked(doc) === direction) return true;
    this.turnedAt = null;
    return false;
  }
  /**
   * Goes to the page the held selection asks for, always in the same chapter. The selection takes the first word
   * there, which shows that it goes on.
   */
  private async turnWithSelection(direction: -1 | 1) {
    const doc = this.view.renderer.getContents()[0]?.doc;
    // The page may have moved by other means in the meantime.
    const end = doc && this.draggedEnd(doc);
    if (this.disposed || !end || this.pageAsked(doc) !== direction) return;
    const turnedAt = { direction, top: lineTop(end, direction) };
    this.turnedAt = turnedAt;
    await this.navigate(this.rtl ? -direction : direction);
    // A finger let go, or back on the text, during a slow turn has ended the wait at the line of the turn. The
    // selection then goes on to the new page only if it does not reach it yet.
    if (this.turnedAt === turnedAt || !this.reachesPage(doc, direction)) this.takeFirstWord(doc, direction);
    if (this.reported) this.reportSelection(this.reported.doc, this.reported.section);
  }
  /** Whether the dragged end has text of the page shown, coming from the page before it (1) or after it (-1). */
  private reachesPage(doc: Document, direction: -1 | 1): boolean {
    const end = this.draggedEnd(doc);
    if (!end || !this.shown) return true;
    return !!(direction > 0 ? textBetween(this.shown, 'start', end, 'start') : textBetween(end, 'start', this.shown, 'end')).trim();
  }
  /** Moves the dragged end past the first word of the page shown, or before its last one when going back. */
  private takeFirstWord(doc: Document, direction: -1 | 1) {
    const selection = doc.getSelection();
    if (!selection?.rangeCount || !this.shown || this.shown.startContainer.ownerDocument !== doc) return;
    const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
    if (direction > 0) selection.setBaseAndExtent(startContainer, startOffset, this.shown.startContainer, this.shown.startOffset);
    else selection.setBaseAndExtent(endContainer, endOffset, this.shown.endContainer, this.shown.endOffset);
    selection.modify('extend', direction > 0 ? 'forward' : 'backward', 'word');
    this.noteSelectionEnds(doc);
  }
  /**
   * Reports each change of the selection at once, except on E-ink while an end is dragged: there the bar
   * goes away and comes back when the selection rests, because each of its moves is a refresh that holds
   * up the panel, and the selection with it (bible §8.3).
   */
  private followSelection(doc: Document, section: number) {
    clearTimeout(this.selectionReport);
    this.selectionReport = undefined;
    if (!isEink(this.appearance) || !this.draggedEnd(doc) || !hasSelection(doc)) { this.reportSelection(doc, section); return; }
    if (this.reported) { this.reported = null; this.events.select(null); }
    this.reportSelectionAfter(SELECTION_REST, doc, section);
  }
  private reportSelectionAfter(delay: number, doc: Document, section: number) {
    clearTimeout(this.selectionReport);
    this.selectionReport = setTimeout(() => {
      this.selectionReport = undefined;
      if (!this.disposed) this.reportSelection(doc, section);
    }, delay);
  }
  /**
   * Tells the application what is selected in `doc` now: the selection with its anchor rect, or null.
   * A relayout calls it again through `reported`, because the rect moves with the text.
   */
  private reportSelection(doc: Document, section: number) {
    const s = doc.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount || !s.toString().trim()) {
      this.reported = null;
      this.events.select(null);
      return;
    }
    const range = s.getRangeAt(0);
    if (!doc.body?.contains(range.commonAncestorContainer)) return;
    const rect = this.windowRect(range, doc);
    if (!rect) {
      this.reported = null;
      this.events.select(null);
      return;
    }
    const prefix = doc.createRange();
    prefix.selectNodeContents(doc.body);
    prefix.setEnd(range.startContainer, range.startOffset);
    try {
      const selection: Selection = {
        cfi: this.view.getCFI(section, range), text: s.toString().trim(),
        section, chapter: this.location?.tocItem?.label ?? 'Section ' + (section + 1),
        offset: prefix.toString().length, clear: () => s.removeAllRanges(), rect,
      };
      this.reported = { doc, section, selection };
      this.events.select(selection);
    } catch (e) { this.events.error(e); }
  }
  /**
   * The bounding box of a range's client rects on the page shown, in window coordinates; of all of them
   * when none is on it, and null when it has none.
   * The paginator makes the frame as wide as the whole section and scrolls it, so the rects only
   * become window places once offset by the frame, as in `tap`.
   */
  private windowRect(range: Range | undefined, doc: Document | undefined): AnchorRect | null {
    const all = this.windowRects(range, doc);
    if (!all.length) return null;
    // A passage that began on another page is beside this one: only its part on this page is an anchor.
    const page = this.host.getBoundingClientRect?.();
    // By their middle: the next page's column can touch this one, by a fraction of a pixel on many screens.
    const shown = page ? all.filter(r => Math.abs((r.left + r.right) / 2 - (page.left + page.width / 2)) < page.width / 2) : all;
    const rects = shown.length ? shown : all;
    return {
      left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)),
      right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)),
    };
  }
  /** A range's client rects in window coordinates, in reading order. */
  private windowRects(range: Range | undefined, doc: Document | undefined): AnchorRect[] {
    const { left, top } = this.frameOrigin(doc);
    return Array.from(range?.getClientRects?.() ?? [], r => ({ left: left + r.left, top: top + r.top, right: left + r.right, bottom: top + r.bottom }));
  }
  /** A point in `doc` as an empty rect in window coordinates. */
  private pointRect(doc: Document, x: number, y: number): AnchorRect {
    const { left, top } = this.frameOrigin(doc);
    return { left: left + x, top: top + y, right: left + x, bottom: top + y };
  }
  private frameOrigin(doc: Document | undefined): { left: number; top: number } {
    const frame = doc?.defaultView?.frameElement?.getBoundingClientRect();
    const page = frame ? undefined : this.host.getBoundingClientRect?.();
    return { left: frame?.left ?? page?.left ?? 0, top: frame?.top ?? page?.top ?? 0 };
  }
  /** A tap at a place in the window: it closes open chrome, and otherwise follows the tap zones (bible §9.1). */
  private tap(clientX: number, clientY: number) {
    // A tap that drops a selection does only that: it never moves the position (bible §6.4).
    const held = this.selected();
    held?.removeAllRanges();
    if (held || this.pressedOnSelection) { this.pressedOnSelection = false; return; }
    if (this.events.controlsOpen?.()) { this.events.toggle(); return; }
    const page = this.host.getBoundingClientRect();
    const x = (clientX - page.left) / (page.width || 1);
    const y = (clientY - page.top) / (page.height || 1);
    const action = tapAction(x, y, this.tapPreset, this.rtl);
    if (action === 'controls') this.events.toggle();
    else this.navigate(action === 'left' ? -1 : 1).catch(this.events.error);
  }
  private selected(): globalThis.Selection | undefined {
    return this.view.renderer.getContents?.().map(c => c.doc.getSelection?.()).find(s => s?.toString().trim()) ?? undefined;
  }
  private notePress() { this.pressedOnSelection = !!this.selected(); }
  /**
   * The renderers turn pages (or ignore the finger) without going through `navigate`, so a swipe
   * past the end is recognized here. The end is read at touchstart, before the paginator scrolls,
   * and positions are screen ones because the page frame moves under the finger.
   */
  private bindSwipe(doc: Document) {
    const options = { signal: this.abort.signal, passive: true };
    let start: { x: number; y: number } | null = null;
    doc.addEventListener('touchstart', e => {
      const touch = e.changedTouches[0];
      // A start in the system gesture inset never gets here: guardGestureInset stops it first.
      const counts = touch && e.touches.length === 1 && !doc.getSelection()?.toString().trim()
        && (window.visualViewport?.scale ?? 1) <= 1
        && !this.view.renderer.scrolled && this.atBookEnd();
      start = counts ? { x: touch.screenX, y: touch.screenY } : null;
    }, options);
    doc.addEventListener('touchmove', e => {
      if (e.touches.length > 1) start = null;
    }, options);
    doc.addEventListener('touchcancel', () => { start = null; }, options);
    doc.addEventListener('touchend', e => {
      const from = start;
      const touch = e.changedTouches[0];
      start = null;
      if (!from || !touch || doc.getSelection()?.toString().trim()) return;
      const dx = touch.screenX - from.x;
      const forward = this.book.dir === 'rtl' ? dx : -dx;
      if (forward > SWIPE_MIN_DISTANCE && forward > Math.abs(touch.screenY - from.y)) this.events.pastEnd?.();
    }, options);
  }
  /** Scrolling on at a chapter's end goes to the next chapter, by finger or wheel (Scroll layout only). */
  private bindEdgeScroll(doc: Document) {
    const options = { signal: this.abort.signal, passive: true };
    const edges = new EdgeScroll(at => at === undefined ? this.scrollEdges() : this.edgesBefore(at), direction => { this.crossChapter(direction).catch(this.events.error); });
    const selecting = () => !!doc.getSelection()?.toString().trim();
    // Each document counts time from its own start; the event's age is the same on every clock.
    const heardAt = (e: Event) => performance.now() - ((doc.defaultView?.performance ?? performance).now() - e.timeStamp);
    doc.addEventListener('wheel', e => {
      if (!this.view.renderer.scrolled || e.ctrlKey || selecting()) return;
      // Lines and pages, which some mice report, are far more than the distance that counts.
      edges.wheel(e.deltaMode === 0 ? e.deltaY : e.deltaY * EDGE_WHEEL_LINE, heardAt(e));
    }, options);
    doc.addEventListener('touchstart', e => {
      const touch = e.changedTouches[0];
      if (touch && e.touches.length === 1 && !selecting() && (window.visualViewport?.scale ?? 1) <= 1) {
        edges.startTouch({ x: touch.screenX, y: touch.screenY });
      } else edges.cancelTouch();
    }, options);
    doc.addEventListener('touchcancel', () => edges.cancelTouch(), options);
    doc.addEventListener('touchend', e => {
      const touch = e.changedTouches[0];
      if (touch && !selecting()) edges.endTouch({ x: touch.screenX, y: touch.screenY });
      else edges.cancelTouch();
    }, options);
  }
  /**
   * Touches that start within the system gesture inset belong to the OS (bible §9.2): neither a
   * page turn nor a mark may come of them. Their events stop in the capture phase of `target`,
   * ahead of the paginator's own touch handlers (which would drag and snap the page) and of the
   * swipe recogniser below. The gesture is tracked from its first finger to its last, so a later
   * finger cannot hand a gesture that began in the inset back to the paginator.
   */
  private guardGestureInset(target: EventTarget) {
    let owned = false;
    const options = { signal: this.abort.signal, capture: true, passive: false };
    const guard = (event: Event) => {
      const touch = event as TouchEvent;
      if (event.type === 'touchstart' && touch.touches.length === 1) {
        const x = (touch.changedTouches[0]?.screenX ?? 0) - window.screenX;
        owned = x < SWIPE_GESTURE_INSET || x > window.innerWidth - SWIPE_GESTURE_INSET;
      }
      if (!owned) return;
      event.stopImmediatePropagation();
      if (event.type === 'touchmove' && event.cancelable) event.preventDefault();
      if (event.type !== 'touchstart' && event.type !== 'touchmove' && touch.touches.length === 0) owned = false;
    };
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) target.addEventListener(type, guard, options);
  }
  /** Whether the book's last page is on screen, so a forward turn has nowhere to go. */
  atBookEnd(): boolean {
    const { renderer } = this.view;
    if (this.book.rendition?.layout === 'pre-paginated') {
      // A portrait spread hides one of its two frames, so loaded is not the same as shown.
      const last = this.documents.get(this.book.sections.length - 1);
      return renderer.getContents().some(({ doc }) => doc === last
        && doc.defaultView?.frameElement?.parentElement?.style.display !== 'none');
    }
    if (!renderer.atEnd) return false;
    const index = renderer.getContents()[0]?.index;
    if (index === undefined || this.book.sections[index]?.linear === 'no') return false;
    // Scrolled flow has no blank edge pages, so atEnd alone is true up to two screens early.
    return !renderer.scrolled || (renderer.viewSize ?? 0) - (renderer.end ?? 0) <= 2;
  }
  /** Whether the publication reads right to left. */
  get rtl(): boolean { return this.book.dir === 'rtl'; }
  async navigate(direction: number) {
    if (this.navigating || this.disposed) return;
    this.navigating = true;
    this.navigated = true;
    this.forwardPageTurn = this.book.dir === 'rtl' ? direction < 0 : direction > 0;
    this.events.turned?.();
    try {
      if (this.forwardPageTurn && this.atBookEnd()) this.events.pastEnd?.();
      await (direction < 0 ? this.view.goLeft() : this.view.goRight());
    } finally {
      this.forwardPageTurn = false;
      this.navigated = false;
      this.navigating = false;
      this.settleAfterTurn();
    }
  }
  async goTo(target: string) {
    if (this.navigating || this.disposed) return;
    this.navigating = true;
    this.navigated = true;
    this.forwardPageTurn = false;
    this.events.turned?.();
    try { return await this.view.goTo(target); }
    finally { this.navigated = false; this.navigating = false; this.settleAfterTurn(); }
  }
  private draw(h: Highlight) {
    this.view.addAnnotation({ value: h.cfi }).catch(this.events.error);
  }
  add(h: Highlight) { this.annotations.push(h); this.draw(h); }
  remove(h: Highlight) {
    this.annotations = this.annotations.filter(x => x.id !== h.id);
    return this.view.deleteAnnotation({ value: h.cfi });
  }
  /**
   * Spans of the given CFIs in a loaded section, in characters of its body text, measured on the
   * live document. A CFI that is not in that section, does not resolve or throws is left out of the
   * map; nothing throws. The end is not trimmed, so spans of touching ranges meet exactly.
   */
  measureSpans(section: number, cfis: readonly string[]): Map<string, TextSpan> {
    const spans = new Map<string, TextSpan>();
    for (const cfi of cfis) {
      try {
        const range = this.rangeOf(section, cfi);
        const doc = this.documents.get(section)!;
        spans.set(cfi, { start: this.charsBefore(doc, range.startContainer, range.startOffset), end: this.charsBefore(doc, range.endContainer, range.endOffset) });
      } catch { /* An unresolvable CFI is not a merge candidate (EC-04); the caller leaves it alone. */ }
    }
    return spans;
  }
  /**
   * Where the page shows the end of a passage now, in window coordinates: its last lines, in one
   * column. Null when none is in view or the CFI does not resolve in a loaded section.
   */
  passageRect(section: number, cfi: string): AnchorRect | null {
    let range: Range;
    try { range = this.rangeOf(section, cfi); } catch { return null; }
    return lastVisibleLines(this.windowRects(range, this.documents.get(section)), this.host.getBoundingClientRect());
  }
  /**
   * The range from the earliest start to the latest end of the given CFIs in a loaded section,
   * compared as DOM boundary points so the order of `cfis` does not matter.
   * @throws Error when the section is not loaded, no CFI is given or a CFI does not resolve. The
   * message never contains a CFI: it may be shown to the reader.
   */
  unionRange(section: number, cfis: readonly string[]): UnionRange {
    const doc = this.documents.get(section);
    if (!doc) throw new Error('The section is not loaded');
    if (!cfis.length) throw new Error('No highlight to join');
    let first: Range | undefined;
    let last: Range | undefined;
    for (const cfi of cfis) {
      let range: Range;
      try { range = this.rangeOf(section, cfi); } catch (cause) { throw new Error('A highlight could not be found in the text', { cause }); }
      if (!first || range.compareBoundaryPoints(RANGE_START_TO_START, first) < 0) first = range;
      if (!last || range.compareBoundaryPoints(RANGE_END_TO_END, last) > 0) last = range;
    }
    const union = doc.createRange();
    union.setStart(first!.startContainer, first!.startOffset);
    union.setEnd(last!.endContainer, last!.endOffset);
    return {
      cfi: this.view.getCFI(section, union), text: union.toString().trim(),
      offset: this.charsBefore(doc, union.startContainer, union.startOffset),
    };
  }
  /** The live range of `cfi` in a loaded section; throws when it is not there. The message omits the CFI. */
  private rangeOf(section: number, cfi: string): Range {
    const doc = this.documents.get(section);
    if (!doc) throw new Error('The section is not loaded');
    if (!cfi || cfi.length > HIGHLIGHT_LIMITS.cfi) throw new Error('Not a usable CFI');
    const resolved = this.book.resolveCFI?.(cfi);
    if (!resolved || resolved.index !== section) throw new Error('Not in this section');
    const target = resolved.anchor(doc);
    if (!target || typeof (target as Range).compareBoundaryPoints !== 'function') throw new Error('Not a range');
    return target as Range;
  }
  /** Characters of the body text before a point: the measure shared by spans and offsets. */
  private charsBefore(doc: Document, container: Node, offset: number): number {
    const prefix = doc.createRange();
    prefix.selectNodeContents(doc.body);
    prefix.setEnd(container, offset);
    return prefix.toString().length;
  }
  /**
   * Replaces the marks of `before` with those of `after`. foliate's deleteAnnotation is async and
   * keyed by cfi, so a deletion landing after a redraw of the same cfi would erase the new mark:
   * every deletion settles before anything is drawn. The state changes first, so it stays
   * authoritative (the next redraw draws it) when a deletion rejects; the first rejection is then
   * rethrown.
   */
  async replaceMarks(before: readonly Highlight[], after: readonly Highlight[]): Promise<void> {
    const gone = new Set(before.map(h => h.id));
    this.annotations = [...this.annotations.filter(h => !gone.has(h.id)), ...after];
    const deletions = await Promise.allSettled(before.map(h => this.view.deleteAnnotation({ value: h.cfi })));
    for (const h of after) this.draw(h);
    const failed = deletions.find((d): d is PromiseRejectedResult => d.status === 'rejected');
    if (failed) throw failed.reason;
  }
  /** The @font-face rules for the bundled fonts, set once they are loaded (reading-fonts.ts). */
  setFontFaces(css: string) {
    this.fontFaces = css;
    // Before start() there is no renderer yet; start() applies the faces with the first styles.
    this.view.renderer?.setStyles?.(readerCSS(this.appearance, this.typography, css, this.moreContrast));
  }
  setAppearance(appearance: AppearanceName, typography: Typography, moreContrast = this.moreContrast) {
    this.typography = typography;
    this.moreContrast = moreContrast;
    this.view.renderer.setStyles?.(readerCSS(appearance, typography, this.fontFaces, moreContrast));
    const recoloured = appearance !== this.appearance;
    this.appearance = appearance;
    this.applyGeometry();
    if (!recoloured) return;
    // addAnnotation replaces an existing mark, so drawn highlights take the new style.
    for (const h of this.annotations) this.draw(h);
  }
  /**
   * `motion.page-turn` (bible §7): the paginator's short horizontal slide on a page turn. Off for
   * reduced motion and E-ink, where a turn is one frame. Remembered, so it holds from the first page.
   */
  setPageTurnMotion(on: boolean) {
    this.pageTurnMotion = on;
    // Before start() there is no renderer; start() applies the choice with the first attributes.
    this.view.renderer?.toggleAttribute('animated', on);
  }
  /** Margins, measure and column count for the current page width (bible §4.4). */
  private applyGeometry() {
    const { renderer } = this.view;
    const { margin, size, font } = this.typography;
    renderer.setAttribute('margin', margin + 'px');
    const layout = pageLayout(this.appearance, this.typography);
    if (layout !== this.layout) {
      this.layout = layout;
      renderer.setAttribute('flow', layout === 'scroll' ? 'scrolled' : 'paginated');
    }
    this.width = this.host.clientWidth ?? 0;
    if (this.width) {
      const geometry = pageGeometry({ width: this.width, margin, size, font, layout });
      renderer.setAttribute('gap', geometry.gap);
      renderer.setAttribute('max-column-count', String(geometry.columns));
      // Last: this is the attribute the paginator renders again for.
      renderer.setAttribute('max-inline-size', geometry.maxInlineSize + 'px');
    }
    // The text moved, so a selection held across the layout gets its anchor again (or is reported gone).
    if (this.reported) this.reportSelection(this.reported.doc, this.reported.section);
  }
  dispose() {
    this.disposed = true;
    this.resize?.disconnect();
    clearTimeout(this.scrollReport);
    clearTimeout(this.selectionReport);
    this.selectionTurn.released();
    this.abort.abort();
    this.view.close();
    this.book.destroy?.();
    this.host.replaceChildren();
    this.documents.clear();
  }
}

function hasSelection(doc: Document): boolean {
  return !!doc.getSelection()?.toString();
}

/** The top of the line a dragged end is on, by the character it has just taken; null when that has no box. */
function lineTop(end: Range, direction: -1 | 1): number | null {
  const taken = end.cloneRange();
  const { startContainer: text, startOffset: offset } = end;
  // At the edge of a line a bare caret can belong to the next one, which may be on another page.
  if (text.nodeType === 3 && direction > 0 && offset > 0) taken.setStart(text, offset - 1);
  if (text.nodeType === 3 && direction < 0 && offset < (text.nodeValue?.length ?? 0)) taken.setEnd(text, offset + 1);
  return taken.getClientRects()[0]?.top ?? null;
}

/** The text from a boundary of `from` to one of `to`; none when `to` comes first. */
function textBetween(from: Range, fromEdge: 'start' | 'end', to: Range, toEdge: 'start' | 'end'): string {
  const between = from.cloneRange();
  between.collapse(fromEdge === 'start');
  const until = to.cloneRange();
  until.collapse(toEdge === 'start');
  if (between.compareBoundaryPoints(RANGE_START_TO_START, until) >= 0) return '';
  between.setEnd(until.startContainer, until.startOffset);
  return between.toString();
}

const MAX_CFI_TEXT = 8192;

interface LocatorCfiPart {
  index: number;
  offset: number | null;
  idAssertion: string | null;
}

type LocatorCfiPath = LocatorCfiPart[][];

type ParsedLocatorCfi =
  | { kind: 'point'; path: LocatorCfiPath }
  | { kind: 'range'; parent: LocatorCfiPath; start: LocatorCfiPath; end: LocatorCfiPath };

interface LocatedCfi {
  packagePath: LocatorCfiPart[];
  packageStep: LocatorCfiPart;
  contentParts: LocatorCfiPart[];
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function invoke(fn: unknown, receiver: unknown, ...args: unknown[]): unknown {
  if (typeof fn !== 'function') return undefined;
  return Reflect.apply(fn, receiver, args);
}

function splitCfiTopLevel(text: string, separator: string): string[] | null {
  const segments: string[] = [];
  let current = '';
  let bracket = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (char === '^') {
      if (i + 1 >= text.length) return null;
      current += char + (text[i + 1] as string);
      i++;
      continue;
    }
    if (char === '[') {
      if (bracket !== 0) return null;
      bracket = 1;
      current += char;
      continue;
    }
    if (char === ']') {
      if (bracket !== 1) return null;
      bracket = 0;
      current += char;
      continue;
    }
    if (bracket === 0 && char === separator) {
      segments.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (bracket !== 0) return null;
  segments.push(current);
  return segments;
}

function unescapeCfi(raw: string): string | null {
  let result = '';
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i] as string;
    if (char === '^') {
      if (i + 1 >= raw.length) return null;
      result += raw[i + 1] as string;
      i++;
      continue;
    }
    result += char;
  }
  return result;
}

function readCfiAssertion(text: string, start: number): { value: string; end: number } | null {
  let i = start + 1;
  let raw = '';
  while (i < text.length) {
    const char = text[i] as string;
    if (char === '^') {
      if (i + 1 >= text.length) return null;
      raw += char + (text[i + 1] as string);
      i += 2;
      continue;
    }
    if (char === ']') {
      i++;
      const pieces = splitCfiTopLevel(raw, ';');
      if (!pieces || pieces.length > 2) return null;
      if (pieces.length === 2) {
        const side = pieces[1] as string;
        if (side !== 's=a' && side !== 's=b') return null;
      }
      const content = pieces[0] as string;
      if (content.length === 0 && pieces.length === 1) return null;
      const value = unescapeCfi(content);
      if (value === null) return null;
      return { value, end: i };
    }
    raw += char;
    i++;
  }
  return null;
}

function readCfiNumber(
  text: string,
  start: number,
  allowDecimal: boolean,
): { value: number; end: number } | null {
  let i = start;
  while (i < text.length && isDigit(text[i] as string)) i++;
  let hasDigits = i > start;
  if (allowDecimal && text[i] === '.') {
    i++;
    const fractionStart = i;
    while (i < text.length && isDigit(text[i] as string)) i++;
    hasDigits = hasDigits || i > fractionStart;
  }
  if (!hasDigits) return null;
  const value = Number(text.slice(start, i));
  if (!Number.isFinite(value)) return null;
  if (!allowDecimal && !Number.isSafeInteger(value)) return null;
  return { value, end: i };
}

function readCfiSpatial(text: string, start: number): number | null {
  const first = readCfiNumber(text, start, true);
  if (!first) return null;
  let end = first.end;
  while (text[end] === ':') {
    const next = readCfiNumber(text, end + 1, true);
    if (!next) return null;
    end = next.end;
  }
  return end;
}

function parseCfiIndirection(text: string): LocatorCfiPart[] | null {
  const parts: LocatorCfiPart[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '/') return null;
    i++;
    const start = i;
    while (i < text.length && isDigit(text[i] as string)) i++;
    if (i === start) return null;
    const index = Number(text.slice(start, i));
    if (!Number.isSafeInteger(index)) return null;
    const part: LocatorCfiPart = { index, offset: null, idAssertion: null };
    let afterStep = false;
    let assertionSeen = false;
    let offsetSeen = false;
    let temporalSeen = false;
    let spatialSeen = false;
    while (i < text.length && text[i] !== '/') {
      const char = text[i] as string;
      if (char === '[') {
        const assertion = readCfiAssertion(text, i);
        if (!assertion) return null;
        if (!afterStep && !assertionSeen && assertion.value.length > 0) {
          part.idAssertion = assertion.value;
        }
        assertionSeen = true;
        i = assertion.end;
        continue;
      }
      if (char === ':') {
        if (offsetSeen) return null;
        const number = readCfiNumber(text, i + 1, false);
        if (!number) return null;
        part.offset = number.value;
        offsetSeen = true;
        afterStep = true;
        i = number.end;
        continue;
      }
      if (char === '~') {
        if (temporalSeen) return null;
        const number = readCfiNumber(text, i + 1, true);
        if (!number) return null;
        temporalSeen = true;
        afterStep = true;
        i = number.end;
        continue;
      }
      if (char === '@') {
        if (spatialSeen) return null;
        const end = readCfiSpatial(text, i + 1);
        if (end === null) return null;
        spatialSeen = true;
        afterStep = true;
        i = end;
        continue;
      }
      return null;
    }
    parts.push(part);
  }
  return parts.length > 0 ? parts : null;
}

function parseCfiPath(text: string): LocatorCfiPath | null {
  if (text.length === 0) return null;
  const segments = splitCfiTopLevel(text, '!');
  if (!segments || segments.some(segment => segment.length === 0)) return null;
  const path: LocatorCfiPath = [];
  for (const segment of segments) {
    const parts = parseCfiIndirection(segment);
    if (!parts) return null;
    path.push(parts);
  }
  return path;
}

function parseCfiString(cfi: string): ParsedLocatorCfi | null {
  if (cfi.length === 0 || cfi.length > MAX_CFI_TEXT) return null;
  if (!cfi.startsWith('epubcfi(') || !cfi.endsWith(')')) return null;
  const inner = cfi.slice(8, -1);
  if (inner.length === 0) return null;
  const segments = splitCfiTopLevel(inner, ',');
  if (!segments) return null;
  if (segments.length === 1) {
    const path = parseCfiPath(inner);
    return path ? { kind: 'point', path } : null;
  }
  if (segments.length !== 3) return null;
  const parentText = segments[0] as string;
  const startText = segments[1] as string;
  const endText = segments[2] as string;
  // The engine emits an empty side when one boundary is the parent itself.
  if (startText === '' && endText === '') return null;
  const parent = parseCfiPath(parentText);
  const start = startText === '' ? [[]] : parseCfiPath(startText);
  const end = endText === '' ? [[]] : parseCfiPath(endText);
  if (!parent || !start || !end) return null;
  return { kind: 'range', parent, start, end };
}

function locateCfiParts(cfi: string): LocatedCfi | null {
  const parsed = parseCfiString(cfi);
  if (!parsed) return null;
  if (parsed.kind === 'point') {
    const packagePath = parsed.path[0];
    if (!packagePath || packagePath.length < 2) return null;
    const packageStep = packagePath[packagePath.length - 1];
    if (!packageStep) return null;
    // A lone segment names a spine item, which has no character offset.
    if (parsed.path.length === 1 && packageStep.offset !== null) return null;
    return { packagePath, packageStep, contentParts: parsed.path.slice(1).flat() };
  }
  if (parsed.parent.length + parsed.start.length - 1 < 2) return null;
  if (parsed.parent.length + parsed.end.length - 1 < 2) return null;
  const packagePath = parsed.parent[0];
  if (!packagePath || packagePath.length < 2) return null;
  const packageStep = packagePath[packagePath.length - 1];
  if (!packageStep) return null;
  return {
    packagePath,
    packageStep,
    contentParts: [
      ...parsed.parent.slice(1).flat(),
      ...parsed.start.flat(),
      ...parsed.end.flat(),
    ],
  };
}

function packageMatchesSection(locator: LocatedCfi, sectionCfi: string | undefined): boolean {
  if (sectionCfi === undefined) return true;
  const base = parseCfiString(sectionCfi);
  if (!base || base.kind !== 'point' || base.path.length === 0) return false;
  const basePath = base.path[0];
  if (!basePath || basePath.length !== locator.packagePath.length) return false;
  for (let i = 0; i < basePath.length; i++) {
    const requested = locator.packagePath[i];
    const actual = basePath[i];
    if (!requested || !actual || requested.index !== actual.index) return false;
  }
  const baseStep = basePath[basePath.length - 1];
  if (!baseStep) return false;
  return locator.packageStep.idAssertion === null || locator.packageStep.idAssertion === baseStep.idAssertion;
}

function checkContentAssertions(
  locator: LocatedCfi,
  doc: Record<string, unknown>,
): 'ok' | 'invalid' | 'unavailable' {
  const ids: string[] = [];
  for (const part of locator.contentParts) {
    if (part.idAssertion !== null) ids.push(part.idAssertion);
  }
  if (ids.length === 0) return 'ok';
  const lookup = doc['getElementById'];
  if (typeof lookup !== 'function') return 'unavailable';
  for (const id of ids) {
    const element = invoke(lookup, doc, id);
    if (element === null || element === undefined) return 'invalid';
  }
  return 'ok';
}

function maxOffsetForNode(node: unknown): number | null {
  if (!isObjectLike(node)) return null;
  const nodeType = node['nodeType'];
  if (nodeType === 3 || nodeType === 4 || nodeType === 7 || nodeType === 8) {
    const value = node['nodeValue'];
    return typeof value === 'string' ? value.length : null;
  }
  if (nodeType === 1 || nodeType === 9 || nodeType === 11) {
    const children = node['childNodes'];
    if (!isObjectLike(children)) return null;
    const length = children['length'];
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) return null;
    return length;
  }
  return null;
}

function nodeInDocument(doc: Record<string, unknown>, node: unknown): boolean {
  const root = doc['documentElement'];
  let current: unknown = node;
  for (let depth = 0; depth < 4096; depth++) {
    if (current === root || current === doc) return true;
    if (!isObjectLike(current)) return false;
    const parent = current['parentNode'];
    if (!isObjectLike(parent)) return false;
    current = parent;
  }
  return false;
}

function validOffset(node: unknown, offset: unknown): boolean {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return false;
  const max = maxOffsetForNode(node);
  return max !== null && offset <= max;
}

function validRangeTarget(target: unknown, doc: Record<string, unknown>): boolean {
  if (!isObjectLike(target)) return false;
  const startContainer = target['startContainer'];
  const endContainer = target['endContainer'];
  if (
    !nodeInDocument(doc, startContainer) ||
    !nodeInDocument(doc, endContainer) ||
    !validOffset(startContainer, target['startOffset']) ||
    !validOffset(endContainer, target['endOffset'])
  ) {
    return false;
  }
  return true;
}

function denyExternalLoads(book: Record<string, unknown>): AbortController | null {
  const target = book['transformTarget'];
  if (!isObjectLike(target)) return null;
  const add = target['addEventListener'];
  if (typeof add !== 'function') return null;
  const controller = new AbortController();
  const listener = (event: Event) => {
    const detail: unknown = Reflect.get(event, 'detail');
    if (isObjectLike(detail) && 'allow' in detail) detail['allow'] = false;
  };
  try {
    invoke(add, target, 'load', listener, { signal: controller.signal });
  } catch {
    // A publication transform target that refuses listeners grants no access.
  }
  return controller;
}

function runTeardown(target: Record<string, unknown>, hook: string): void {
  try {
    invoke(target[hook], target);
  } catch {
    // Teardown must not mask the locator resolution result.
  }
}

/**
 * Isolated offline CFI validator behind the §5.1 `LocatorValidator` port.
 * Each resolution parses the supplied immutable bytes into a detached
 * publication document, resolves the target without rendering or navigation,
 * and releases the book, section and listeners before returning.
 */
export class FoliateLocatorValidator implements LocatorValidator {
  private disposed = false;
  private cleanups = new Set<() => void>();

  async resolveLocator(bytes: ArrayBuffer, cfi: string): Promise<LocatorResolution> {
    if (this.disposed) return { kind: 'unavailable' };
    if (!(bytes instanceof ArrayBuffer) || typeof cfi !== 'string') return { kind: 'invalid' };
    const locator = locateCfiParts(cfi);
    if (!locator) return { kind: 'invalid' };
    if (typeof File === 'undefined' || typeof makeBook !== 'function') return { kind: 'unavailable' };
    let cleanup: (() => void) | undefined;
    try {
      const file = new File([bytes], 'locator.epub', { type: 'application/epub+zip' });
      try {
        await validateEpub(file);
      } catch {
        return { kind: 'invalid' };
      }
      let loaded: unknown;
      try {
        loaded = await makeBook(file);
      } catch {
        return { kind: 'unavailable' };
      }
      if (!isObjectLike(loaded)) return { kind: 'unavailable' };
      const book = loaded;
      const controller = denyExternalLoads(book);
      let section: Record<string, unknown> | undefined;
      let released = false;
      cleanup = () => {
        if (released) return;
        released = true;
        controller?.abort();
        if (section) runTeardown(section, 'unload');
        runTeardown(book, 'destroy');
      };
      this.cleanups.add(cleanup);
      if (typeof book['resolveCFI'] !== 'function') return { kind: 'unavailable' };
      let resolved: unknown;
      try {
        resolved = invoke(book['resolveCFI'], book, cfi);
      } catch {
        return { kind: 'invalid' };
      }
      if (!isObjectLike(resolved)) return { kind: 'invalid' };
      const index = resolved['index'];
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
        return { kind: 'invalid' };
      }
      const sectionsValue = book['sections'];
      if (!Array.isArray(sectionsValue)) return { kind: 'unavailable' };
      const sections: unknown[] = sectionsValue;
      if (index >= sections.length) return { kind: 'invalid' };
      const candidate = sections[index];
      if (!isObjectLike(candidate)) return { kind: 'unavailable' };
      section = candidate;
      const sectionCfi = section['cfi'];
      if (!packageMatchesSection(locator, typeof sectionCfi === 'string' ? sectionCfi : undefined)) {
        return { kind: 'invalid' };
      }
      // The fixed-layout renderer relocates without a range, so its locators are a
      // bare spine step. The paginator needs a content path to restore a position.
      if (locator.contentParts.length === 0) {
        const rendition = book['rendition'];
        return isObjectLike(rendition) && rendition['layout'] === 'pre-paginated'
          ? { kind: 'resolved', cfi }
          : { kind: 'invalid' };
      }
      if (typeof section['createDocument'] !== 'function') return { kind: 'unavailable' };
      let documentValue: unknown;
      try {
        documentValue = await invoke(section['createDocument'], section);
      } catch {
        return { kind: 'unavailable' };
      }
      if (!isObjectLike(documentValue) || !isObjectLike(documentValue['documentElement'])) {
        return { kind: 'unavailable' };
      }
      const doc = documentValue;
      const assertionStatus = checkContentAssertions(locator, doc);
      if (assertionStatus !== 'ok') return { kind: assertionStatus };
      const anchor = resolved['anchor'];
      if (typeof anchor !== 'function') return { kind: 'unavailable' };
      let target: unknown;
      try {
        target = invoke(anchor, resolved, doc);
      } catch {
        return { kind: 'invalid' };
      }
      if (!validRangeTarget(target, doc)) return { kind: 'invalid' };
      return { kind: 'resolved', cfi };
    } catch {
      return { kind: 'unavailable' };
    } finally {
      if (cleanup) {
        cleanup();
        this.cleanups.delete(cleanup);
      }
    }
  }

  destroy(): void {
    this.disposed = true;
    const cleanups = [...this.cleanups];
    this.cleanups.clear();
    for (const cleanup of cleanups) cleanup();
  }
}
