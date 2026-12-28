/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { readFileSync } from 'node:fs';

const mocks = vi.hoisted(() => ({
  makeBook: vi.fn(async (_file: File): Promise<unknown> => {
    throw new Error('makeBook mock not configured');
  }),
}));
const fetchSpy = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('network disabled');
  }),
);

vi.mock('@foliate/view.js', () => ({ makeBook: mocks.makeBook }));
const overlay = vi.hoisted(() => ({
  highlight: vi.fn((_rects: unknown, _options: unknown) => ({ append: vi.fn() })),
  underline: vi.fn((_rects: unknown, _options: unknown) => ({ underline: true })),
}));
vi.mock('@foliate/overlayer.js', () => ({
  Overlayer: class {
    static highlight(rects: unknown, options: unknown) {
      return overlay.highlight(rects, options);
    }
    static underline(rects: unknown, options: unknown) {
      return overlay.underline(rects, options);
    }
  },
}));

import { DEFAULT_TYPOGRAPHY, type Typography } from './typography';
import { FoliateLocatorValidator, ReaderEngine, type Publication } from './engine';

function epubBytes(): ArrayBuffer {
  const data = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container/>'),
  });
  return new Uint8Array(data).buffer;
}

const VALID_CFI = 'epubcfi(/6/4[chap01]!/4/2/1:0)';

type FakeNode = {
  nodeType: number;
  nodeValue?: string;
  childNodes: FakeNode[];
  parentNode: FakeNode | null;
  id?: string;
};

function makeDocument() {
  const text: FakeNode = { nodeType: 3, nodeValue: 'Hello world', childNodes: [], parentNode: null };
  const paragraph: FakeNode = {
    nodeType: 1,
    childNodes: [text],
    parentNode: null,
    id: 'para05',
  };
  text.parentNode = paragraph;
  const body: FakeNode = { nodeType: 1, childNodes: [paragraph], parentNode: null };
  paragraph.parentNode = body;
  const html: FakeNode = { nodeType: 1, childNodes: [body], parentNode: null };
  body.parentNode = html;
  const doc = {
    documentElement: html,
    getElementById(id: string) {
      return id === 'para05' ? paragraph : null;
    },
  };
  return { doc: doc as unknown as Document, html, body, paragraph, text };
}

function fakeRange(
  startContainer: unknown,
  startOffset: number,
  endContainer: unknown = startContainer,
  endOffset: number = startOffset,
) {
  return { startContainer, startOffset, endContainer, endOffset };
}

interface FakeBookConfig {
  dom?: ReturnType<typeof makeDocument>;
  anchor?: (cfi: string, doc: Document) => unknown;
  resolveCFI?: (cfi: string) => unknown;
  createDocument?: (() => Promise<unknown>) | null;
  sectionCfi?: string | null;
  layout?: string;
  transformTarget?: EventTarget;
  omitResolveCFI?: boolean;
}

function makeFakeBook(config: FakeBookConfig = {}) {
  const dom = config.dom ?? makeDocument();
  const anchorCalls: { cfi: string; doc: Document }[] = [];
  let activeCfi = '';
  const anchor = vi.fn((doc: Document) => {
    anchorCalls.push({ cfi: activeCfi, doc });
    return config.anchor ? config.anchor(activeCfi, doc) : fakeRange(dom.paragraph, 0);
  });
  const resolveCFI = vi.fn((cfi: string) => {
    if (config.resolveCFI) return config.resolveCFI(cfi);
    activeCfi = cfi;
    return { index: 0, anchor };
  });
  const createDocument = vi.fn(config.createDocument ?? (async () => dom.doc));
  const unload = vi.fn();
  const destroy = vi.fn();
  const goTo = vi.fn(async () => true);
  const section: Record<string, unknown> = { id: 'chapter1.xhtml', unload, goTo };
  if (config.createDocument !== null) section.createDocument = createDocument;
  const sectionCfi =
    config.sectionCfi === undefined ? 'epubcfi(/6/4[chap01])' : config.sectionCfi;
  if (sectionCfi !== null) section.cfi = sectionCfi;
  const book: Record<string, unknown> = { sections: [section], destroy, goTo };
  if (!config.omitResolveCFI) book.resolveCFI = resolveCFI;
  if (config.layout) book.rendition = { layout: config.layout };
  if (config.transformTarget) book.transformTarget = config.transformTarget;
  return {
    book,
    dom,
    anchor,
    anchorCalls,
    resolveCFI,
    createDocument,
    unload,
    destroy,
    goTo,
  };
}

const bytes = epubBytes();

beforeEach(() => {
  mocks.makeBook.mockReset();
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FoliateLocatorValidator', () => {
  it('resolves valid point and range CFIs against the exact spine document target', async () => {
    const point = 'epubcfi(/6/4[chap01]!/4/2/1:3)';
    const range = 'epubcfi(/6/4[chap01]!/4/2,/1:0,/1:5)';
    const dom = makeDocument();
    const pointBook = makeFakeBook({
      dom,
      anchor: (cfi, doc) => {
        expect(cfi).toBe(point);
        expect(doc).toBe(dom.doc);
        return fakeRange(dom.text, 3, dom.text, 3);
      },
    });
    mocks.makeBook.mockResolvedValueOnce(pointBook.book);
    const validator = new FoliateLocatorValidator();

    expect(await validator.resolveLocator(bytes, point)).toEqual({ kind: 'resolved', cfi: point });
    expect(pointBook.resolveCFI).toHaveBeenCalledWith(point);
    expect(pointBook.anchor).toHaveBeenCalledWith(dom.doc);
    expect(pointBook.anchorCalls).toEqual([{ cfi: point, doc: dom.doc }]);
    expect(pointBook.createDocument).toHaveBeenCalledTimes(1);
    expect(pointBook.goTo).not.toHaveBeenCalled();
    expect(pointBook.destroy).toHaveBeenCalledTimes(1);

    const rangeBook = makeFakeBook({
      dom,
      anchor: (cfi, doc) => {
        expect(cfi).toBe(range);
        expect(doc).toBe(dom.doc);
        return fakeRange(dom.text, 0, dom.text, 5);
      },
    });
    mocks.makeBook.mockResolvedValueOnce(rangeBook.book);

    expect(await validator.resolveLocator(bytes, range)).toEqual({ kind: 'resolved', cfi: range });
    expect(rangeBook.resolveCFI).toHaveBeenCalledWith(range);
    expect(rangeBook.anchorCalls).toEqual([{ cfi: range, doc: dom.doc }]);
    expect(rangeBook.goTo).not.toHaveBeenCalled();
    expect(rangeBook.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([
    'epubcfi(/6/4[chap01]!/4,,/2/1:5)',
    'epubcfi(/6/4[chap01]!/4/2,,/1:5)',
    'epubcfi(/6/4[chap01]!/4/2,/1:0,)',
  ])('resolves the engine range shape with an empty side %s', async cfi => {
    const dom = makeDocument();
    const book = makeFakeBook({ dom, anchor: () => fakeRange(dom.text, 0, dom.text, 5) });
    mocks.makeBook.mockResolvedValueOnce(book.book);
    const validator = new FoliateLocatorValidator();

    expect(await validator.resolveLocator(bytes, cfi)).toEqual({ kind: 'resolved', cfi });
    expect(book.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([
    'not-a-cfi',
    'epubcfi()',
    'epubcfi(/6/4!/4/2,,)',
    'epubcfi(/6/4!/4/2/1:0,/6/4!/4/2/1:5)',
    'epubcfi(/6)',
    'epubcfi(/6/4:0)',
    'epubcfi(/6!/4/2/1:0)',
    'epubcfi(/6/4!/4/2/1:abc)',
    'epubcfi(/6/4!/4/2/1:0[unclosed)',
    'epubcfi(/6/4!/4/2,/1:0)',
    'epubcfi(/6/4!/4/2/1:0[;s=z])',
  ])('returns invalid for malformed CFI syntax %s without loading the engine', async cfi => {
    const validator = new FoliateLocatorValidator();
    expect(await validator.resolveLocator(bytes, cfi)).toEqual({ kind: 'invalid' });
    expect(mocks.makeBook).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // The fixed-layout renderer relocates without a range, so view.getCFI emits a bare spine step.
  it('resolves a bare spine locator of a pre-paginated publication without a content anchor', async () => {
    const cfi = 'epubcfi(/6/4[chap01])';
    const fake = makeFakeBook({ layout: 'pre-paginated' });
    mocks.makeBook.mockResolvedValueOnce(fake.book);

    expect(await new FoliateLocatorValidator().resolveLocator(bytes, cfi)).toEqual({ kind: 'resolved', cfi });
    expect(fake.resolveCFI).toHaveBeenCalledWith(cfi);
    expect(fake.anchor).not.toHaveBeenCalled();
    expect(fake.createDocument).not.toHaveBeenCalled();
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([
    // The paginator needs a content path to restore a position.
    { name: 'a reflowable publication', cfi: 'epubcfi(/6/4[chap01])', config: {} },
    { name: 'a false assertion', cfi: 'epubcfi(/6/4[wrong])', config: { layout: 'pre-paginated' } },
    {
      name: 'a missing spine item',
      cfi: 'epubcfi(/6/40)',
      config: { layout: 'pre-paginated', resolveCFI: () => ({ index: -1, anchor: vi.fn() }) },
    },
  ])('refuses a bare spine locator with $name', async ({ cfi, config }) => {
    const fake = makeFakeBook(config);
    mocks.makeBook.mockResolvedValueOnce(fake.book);

    expect(await new FoliateLocatorValidator().resolveLocator(bytes, cfi)).toEqual({ kind: 'invalid' });
    expect(fake.anchor).not.toHaveBeenCalled();
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it('returns invalid for unresolved package, DOM, offset or assertion targets and releases the book', async () => {
    const cases: {
      name: string;
      cfi?: string;
      config: (dom: ReturnType<typeof makeDocument>) => FakeBookConfig;
    }[] = [
      {
        name: 'unresolved package/spine index',
        config: dom => ({ dom, resolveCFI: () => ({ index: -1, anchor: vi.fn() }) }),
      },
      {
        name: 'spine index outside sections',
        config: dom => ({ dom, resolveCFI: () => ({ index: 3, anchor: vi.fn() }) }),
      },
      {
        name: 'mismatched package assertion',
        cfi: 'epubcfi(/6/4[wrong]!/4/2/1:0)',
        config: dom => ({ dom, sectionCfi: 'epubcfi(/6/4[chap01])' }),
      },
      {
        name: 'missing DOM target',
        config: dom => ({ dom, anchor: () => null }),
      },
      {
        name: 'section-start fallback number',
        config: dom => ({ dom, anchor: () => 0 }),
      },
      {
        name: 'thrown DOM target error',
        config: dom => ({
          dom,
          anchor: () => {
            throw new Error('unsupported DOM target');
          },
        }),
      },
      {
        name: 'text offset beyond node length',
        config: dom => ({ dom, anchor: () => fakeRange(dom.text, 12) }),
      },
      {
        name: 'negative offset',
        config: dom => ({ dom, anchor: () => fakeRange(dom.text, -1) }),
      },
      {
        name: 'element offset beyond child count',
        config: dom => ({ dom, anchor: () => fakeRange(dom.paragraph, 2) }),
      },
      {
        name: 'missing content assertion target',
        cfi: 'epubcfi(/6/4[chap01]!/4/2[missing]/1:0)',
        config: dom => ({ dom }),
      },
    ];
    for (const item of cases) {
      const dom = makeDocument();
      const fake = makeFakeBook({ ...item.config(dom), dom });
      mocks.makeBook.mockResolvedValueOnce(fake.book);
      const validator = new FoliateLocatorValidator();
      expect(await validator.resolveLocator(bytes, item.cfi ?? VALID_CFI), item.name).toEqual({
        kind: 'invalid',
      });
      expect(fake.destroy, item.name).toHaveBeenCalledTimes(1);
      expect(fake.goTo, item.name).not.toHaveBeenCalled();
      expect(fetchSpy, item.name).not.toHaveBeenCalled();
    }
  });

  it('returns invalid for empty or non-EPUB bytes without loading an engine', async () => {
    const validator = new FoliateLocatorValidator();
    expect(await validator.resolveLocator(new ArrayBuffer(0), VALID_CFI)).toEqual({
      kind: 'invalid',
    });
    expect(mocks.makeBook).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns unavailable when the engine or spine document is unavailable and releases loaded books', async () => {
    const validator = new FoliateLocatorValidator();

    mocks.makeBook.mockRejectedValueOnce(new Error('engine unavailable'));
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });

    const noResolver = makeFakeBook({ omitResolveCFI: true });
    mocks.makeBook.mockResolvedValueOnce(noResolver.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(noResolver.destroy).toHaveBeenCalledTimes(1);

    const noDocumentFactory = makeFakeBook({ createDocument: null });
    mocks.makeBook.mockResolvedValueOnce(noDocumentFactory.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(noDocumentFactory.destroy).toHaveBeenCalledTimes(1);

    const nullDocument = makeFakeBook({ createDocument: async () => null });
    mocks.makeBook.mockResolvedValueOnce(nullDocument.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(nullDocument.destroy).toHaveBeenCalledTimes(1);

    const failedDocument = makeFakeBook({
      createDocument: async () => {
        throw new Error('document unavailable');
      },
    });
    mocks.makeBook.mockResolvedValueOnce(failedDocument.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(failedDocument.destroy).toHaveBeenCalledTimes(1);

    const noAnchor = makeFakeBook({
      resolveCFI: () => ({ index: 0, anchor: null }),
    });
    mocks.makeBook.mockResolvedValueOnce(noAnchor.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(noAnchor.destroy).toHaveBeenCalledTimes(1);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('loads exact bytes offline, denies external loads and makes zero fetch calls', async () => {
    const target = new EventTarget();
    let observedAllow = true;
    const dom = makeDocument();
    const fake = makeFakeBook({
      dom,
      transformTarget: target,
      createDocument: async () => {
        const event = new CustomEvent('load', { detail: { isScript: true, allow: true } });
        target.dispatchEvent(event);
        observedAllow = event.detail.allow;
        return dom.doc;
      },
    });
    mocks.makeBook.mockResolvedValueOnce(fake.book);
    const validator = new FoliateLocatorValidator();

    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({
      kind: 'resolved',
      cfi: VALID_CFI,
    });
    expect(observedAllow).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mocks.makeBook).toHaveBeenCalledTimes(1);
    const candidate = mocks.makeBook.mock.calls[0]?.[0];
    expect(candidate).toBeInstanceOf(File);
    expect(typeof candidate).not.toBe('string');
    const file = candidate as File;
    expect(file.name).toMatch(/\.epub$/i);
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(
      Array.from(new Uint8Array(bytes)),
    );

    const after = new CustomEvent('load', { detail: { isScript: true, allow: true } });
    target.dispatchEvent(after);
    expect(after.detail.allow).toBe(true);
  });

  it('releases listeners and document resources before returning even when teardown throws', async () => {
    const target = new EventTarget();
    const fake = makeFakeBook({ transformTarget: target });
    fake.destroy.mockImplementation(() => {
      throw new Error('teardown failed');
    });
    mocks.makeBook.mockResolvedValueOnce(fake.book);
    const validator = new FoliateLocatorValidator();

    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({
      kind: 'resolved',
      cfi: VALID_CFI,
    });
    expect(fake.unload).toHaveBeenCalledTimes(1);
    expect(fake.destroy).toHaveBeenCalledTimes(1);

    const event = new CustomEvent('load', { detail: { isScript: true, allow: true } });
    target.dispatchEvent(event);
    expect(event.detail.allow).toBe(true);

    validator.destroy();
    validator.destroy();
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(mocks.makeBook).toHaveBeenCalledTimes(1);
  });

  it('never treats goTo success as proof of locator resolution', async () => {
    const validator = new FoliateLocatorValidator();

    const noResolver = makeFakeBook({ omitResolveCFI: true });
    noResolver.goTo.mockResolvedValue(true);
    mocks.makeBook.mockResolvedValueOnce(noResolver.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'unavailable' });
    expect(noResolver.goTo).not.toHaveBeenCalled();

    const invalidTarget = makeFakeBook({ anchor: () => null });
    invalidTarget.goTo.mockResolvedValue(true);
    mocks.makeBook.mockResolvedValueOnce(invalidTarget.book);
    expect(await validator.resolveLocator(bytes, VALID_CFI)).toEqual({ kind: 'invalid' });
    expect(invalidTarget.goTo).not.toHaveBeenCalled();
  });

  it('matches the §5.1 LocatorValidator contract without a cancellation method', async () => {
    const validator = new FoliateLocatorValidator();
    const methods = Object.getOwnPropertyNames(FoliateLocatorValidator.prototype)
      .filter(name => name !== 'constructor')
      .sort();
    expect(methods).toEqual(['destroy', 'resolveLocator']);
    expect('cancel' in validator).toBe(false);
    validator.destroy();
  });
});

describe('ReaderEngine navigated flag', () => {
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer = { setAttribute: vi.fn(), setStyles: vi.fn() };
    relocateOn: { goRight?: boolean; goTo?: boolean; init?: boolean } = {};
    open = vi.fn(async () => undefined);
    init = vi.fn(async () => { this.relocate(); });
    close = vi.fn();
    goTo = vi.fn(async () => { this.relocate(); });
    goLeft = vi.fn(async () => { this.relocate(); });
    goRight = vi.fn(async () => { this.relocate(); });
    relocate() { this.dispatchEvent(new CustomEvent('relocate', { detail: { cfi: 'epubcfi(/6/2)' } })); }
  }

  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const seen: boolean[] = [];
    const engine = new ReaderEngine(host, { sections: [] } as Publication, [], {
      relocate: location => seen.push(location.navigated),
      select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    return { view, engine, seen };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('is false for init and appearance relocates', async () => {
    const { view, engine, seen } = setup();
    await engine.start(null);
    engine.setAppearance('night', { margin: 10 } as never);
    view.relocate();
    expect(seen).toEqual([false, false]);
  });

  it('is true for the relocate of navigate() only', async () => {
    const { view, engine, seen } = setup();
    await engine.navigate(1);
    await engine.navigate(-1);
    view.relocate();
    expect(seen).toEqual([true, true, false]);
  });

  it('is true for the relocate of goTo() only', async () => {
    const { view, engine, seen } = setup();
    await engine.goTo('epubcfi(/6/4)');
    view.relocate();
    expect(seen).toEqual([true, false]);
  });

  it('does not leak into a later relocate when navigation produced none', async () => {
    const { view, engine, seen } = setup();
    view.goRight.mockImplementationOnce(async () => undefined);
    await engine.navigate(1);
    view.relocate();
    expect(seen).toEqual([false]);
  });
});

describe('ReaderEngine selection never turns a page (FR-38)', () => {
  class FakeView extends EventTarget {
    style = { cssText: '' };
    next = vi.fn(async () => undefined);
    prev = vi.fn(async () => undefined);
    renderer = { setAttribute: vi.fn(), setStyles: vi.fn(), next: this.next, prev: this.prev };
    open = vi.fn(async () => undefined);
    init = vi.fn(async () => undefined);
    close = vi.fn();
    // Like foliate's view: a turn the reader asks for goes to the paginator's own next() and prev().
    goLeft = vi.fn(async () => { await this.renderer.prev(); });
    goRight = vi.fn(async () => { await this.renderer.next(); });
  }
  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const engine = new ReaderEngine(host, { sections: [] } as Publication, [], {
      relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    return { view, engine };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('drops a turn the paginator makes to follow a dragged selection, forward and back', async () => {
    const { view, engine } = setup();
    await engine.start(null);
    await view.renderer.next();
    await view.renderer.prev();
    expect(view.next).not.toHaveBeenCalled();
    expect(view.prev).not.toHaveBeenCalled();
  });

  it('still turns for navigate() in both directions', async () => {
    const { view, engine } = setup();
    await engine.start(null);
    await engine.navigate(1);
    await engine.navigate(-1);
    expect(view.next).toHaveBeenCalledTimes(1);
    expect(view.prev).toHaveBeenCalledTimes(1);
  });

  it('drops a selection turn again once a navigation has finished', async () => {
    const { view, engine } = setup();
    await engine.start(null);
    await engine.navigate(1);
    await view.renderer.next();
    expect(view.next).toHaveBeenCalledTimes(1);
  });

  it('leaves a renderer without next and prev alone', async () => {
    const { view, engine } = setup();
    view.renderer = { setAttribute: vi.fn(), setStyles: vi.fn() } as never;
    await expect(engine.start(null)).resolves.toBeUndefined();
  });
});

describe('locator validator source boundaries', () => {
  function runtimeSpecifiers(source: string): string[] {
    const statements = source.match(/^(?:import|export)\s[^;\n]*;$/gm) ?? [];
    const result: string[] = [];
    for (const statement of statements) {
      if (/^(?:import|export)\s+type\b/.test(statement)) continue;
      const from = statement.match(/\bfrom\s+['"]([^'"]+)['"]/);
      if (from) {
        result.push(from[1] as string);
        continue;
      }
      const sideEffect = statement.match(/^import\s+['"]([^'"]+)['"]\s*;$/);
      if (sideEffect) result.push(sideEffect[1] as string);
    }
    return result;
  }

  it('imports only the pinned engine and local modules, with type-only contract types', () => {
    const source = readFileSync(new URL('./engine.ts', import.meta.url), 'utf8');
    const runtime = runtimeSpecifiers(source);
    for (const specifier of runtime) {
      expect(specifier).toMatch(/^\.\/|^@foliate\/(?:view|overlayer)\.js$/);
    }
    expect(runtime).not.toContain('@foliate/epubcfi.js');
    expect(runtime).not.toContain('./sync/materialization-contract');
    expect(source).not.toMatch(/@tauri-apps|from ['"]svelte|provider-sdk|node:http/i);
    expect(source).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/);
    expect(source).toMatch(
      /^import type \{ LocatorResolution, LocatorValidator \} from '\.\/sync\/materialization-contract';$/m,
    );
  });
});

describe('ReaderEngine highlight marks', () => {
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer = { setAttribute: vi.fn(), setStyles: vi.fn() };
    open = vi.fn(async () => undefined);
    init = vi.fn(async () => undefined);
    close = vi.fn();
    addAnnotation = vi.fn(async () => undefined);
  }
  const highlight = { id: 'h1', cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:4)', section: 0 } as never;

  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const engine = new ReaderEngine(host, { sections: [] } as Publication, [highlight], {
      relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    const drawn = () => {
      const draw = vi.fn();
      view.dispatchEvent(new CustomEvent('draw-annotation', { detail: { draw } }));
      const [drawer] = draw.mock.calls[0] as [(rects: unknown[]) => unknown];
      return drawer([]);
    };
    return { view, engine, drawn };
  }

  beforeEach(() => { overlay.highlight.mockClear(); overlay.underline.mockClear(); });
  afterEach(() => vi.unstubAllGlobals());

  it('draws the tint plus a 1 px underline in Paper', async () => {
    const { engine, drawn } = setup();
    await engine.start(null, 'paper');
    const mark = drawn() as { append: ReturnType<typeof vi.fn> };
    expect(overlay.highlight).toHaveBeenCalledWith([], { color: '#EEDDC4' });
    expect(overlay.underline).toHaveBeenCalledWith([], { color: '#8A5A1B', width: 1 });
    expect(mark.append).toHaveBeenCalledWith({ underline: true });
  });

  it('draws a 2 px black underline alone in E-ink', async () => {
    const { engine, drawn } = setup();
    await engine.start(null, 'eink');
    expect(drawn()).toEqual({ underline: true });
    expect(overlay.highlight).not.toHaveBeenCalled();
    expect(overlay.underline).toHaveBeenCalledWith([], { color: '#000000', width: 2 });
  });

  it('gives the book the raised ink of more contrast, also after the fonts load (bible §4.1)', async () => {
    const { view, engine } = setup();
    const renderer = view.renderer;
    await engine.start(null, 'paper', undefined, true);
    expect(renderer.setStyles).toHaveBeenLastCalledWith(expect.stringContaining('color: #000000'));
    engine.setFontFaces('');
    expect(renderer.setStyles).toHaveBeenLastCalledWith(expect.stringContaining('color: #000000'));
    engine.setAppearance('paper', { margin: 10 } as never, false);
    expect(renderer.setStyles).toHaveBeenLastCalledWith(expect.stringContaining('color: #23211D'));
  });

  it('redraws the highlights when the appearance changes, and only then', async () => {
    const { view, engine } = setup();
    await engine.start(null, 'paper');
    engine.setAppearance('paper', { margin: 10 } as never);
    expect(view.addAnnotation).not.toHaveBeenCalled();
    engine.setAppearance('night', { margin: 10 } as never);
    expect(view.addAnnotation).toHaveBeenCalledWith({ value: (highlight as { cfi: string }).cfi });
  });
});

describe('ReaderEngine pages left in the section', () => {
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer = { setAttribute: vi.fn(), setStyles: vi.fn(), page: 3, pages: 12 } as Record<string, unknown>;
    open = vi.fn(async () => undefined);
    init = vi.fn(async () => undefined);
    close = vi.fn();
    relocate() { this.dispatchEvent(new CustomEvent('relocate', { detail: { cfi: 'epubcfi(/6/2)' } })); }
  }
  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const seen: (number | null | undefined)[] = [];
    new ReaderEngine(host, { sections: [] } as Publication, [], {
      relocate: location => seen.push(location.pagesLeft),
      select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    return { view, seen };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('counts the content pages after the visible one, leaving out the two edge pages', () => {
    const { view, seen } = setup();
    view.relocate();
    view.renderer.page = 10;
    view.relocate();
    expect(seen).toEqual([7, 0]);
  });

  it('is null where the renderer has no pages', () => {
    const { view, seen } = setup();
    view.renderer.pages = 0;
    view.relocate();
    expect(seen).toEqual([null]);
  });
});

describe('ReaderEngine end of book', () => {
  type Frame = { doc: unknown; index?: number };
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer: Record<string, unknown> = { setAttribute: vi.fn(), setStyles: vi.fn(), atEnd: false, getContents: () => this.contents };
    contents: Frame[] = [];
    order: string[] = [];
    close = vi.fn();
    goTo = vi.fn(async () => undefined);
    goLeft = vi.fn(async () => { this.order.push('left'); });
    goRight = vi.fn(async () => { this.order.push('right'); });
  }

  function setup(book: Partial<Publication> = {}) {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const pastEnd = vi.fn(() => { view.order.push('pastEnd'); });
    const engine = new ReaderEngine(host, { sections: [{}, {}], ...book } as Publication, [], {
      relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(), pastEnd,
    });
    const show = (index: number, atEnd: boolean) => {
      view.contents = [{ doc: {}, index }];
      view.renderer.atEnd = atEnd;
    };
    return { view, engine, pastEnd, show };
  }

  /** A loaded page document; `hidden` is the fixed-layout renderer's unshown half of a portrait spread. */
  function page(selection = '') {
    const doc = Object.assign(new EventTarget(), {
      selection,
      wrapper: { style: { display: 'block' } },
      getSelection: () => ({ isCollapsed: !doc.selection, toString: () => doc.selection }),
      defaultView: null as unknown,
    });
    doc.defaultView = { frameElement: { parentElement: doc.wrapper } };
    return doc;
  }

  beforeEach(() => vi.stubGlobal('window', { innerWidth: 400, screenX: 0, visualViewport: { scale: 1 } }));
  afterEach(() => vi.unstubAllGlobals());

  describe('atBookEnd', () => {
    it('is true only where the renderer ends in a linear section', () => {
      const { engine, show } = setup({ sections: [{}, {}, { linear: 'no' }] });
      show(1, true);
      expect(engine.atBookEnd()).toBe(true);
      show(0, false); // a middle chapter end: the renderer still has a linear successor
      expect(engine.atBookEnd()).toBe(false);
      show(2, true); // a non-linear last section
      expect(engine.atBookEnd()).toBe(false);
    });

    it('needs the bottom of a scrolled section, not the paginator page estimate', () => {
      const { view, engine, show } = setup();
      show(1, true);
      Object.assign(view.renderer, { scrolled: true, viewSize: 3000, end: 2000 });
      expect(engine.atBookEnd()).toBe(false);
      view.renderer.end = 2999;
      expect(engine.atBookEnd()).toBe(true);
    });

    it('is true in fixed layout only while the last section is on screen', () => {
      const { view, engine } = setup({ rendition: { layout: 'pre-paginated' } });
      const left = page();
      const right = page();
      view.dispatchEvent(new CustomEvent('load', { detail: { doc: left, index: 0 } }));
      expect(engine.atBookEnd()).toBe(false);
      view.dispatchEvent(new CustomEvent('load', { detail: { doc: right, index: 1 } }));
      view.contents = [{ doc: left }, { doc: right }];
      expect(engine.atBookEnd()).toBe(true);
      right.wrapper.style.display = 'none'; // portrait, still on the first half of the spread
      expect(engine.atBookEnd()).toBe(false);
      right.wrapper.style.display = 'block';
      view.contents = [{ doc: page() }]; // the last section was loaded once but is no longer shown
      expect(engine.atBookEnd()).toBe(false);
    });
  });

  describe('forward turn past the end', () => {
    it('emits pastEnd once, before the turn', async () => {
      const { view, engine, pastEnd, show } = setup();
      show(1, true);
      await engine.navigate(1);
      expect(pastEnd).toHaveBeenCalledTimes(1);
      expect(view.order).toEqual(['pastEnd', 'right']);
    });

    it('stays silent away from the end, turning backward and on goTo', async () => {
      const { engine, pastEnd, show } = setup();
      show(0, false);
      await engine.navigate(1);
      show(1, true);
      await engine.navigate(-1);
      await engine.goTo('epubcfi(/6/4)');
      expect(pastEnd).not.toHaveBeenCalled();
    });

    it('takes the left turn as forward in a right-to-left book', async () => {
      const { view, engine, pastEnd, show } = setup({ dir: 'rtl' });
      show(1, true);
      await engine.navigate(1);
      expect(pastEnd).not.toHaveBeenCalled();
      await engine.navigate(-1);
      expect(view.order).toEqual(['right', 'pastEnd', 'left']);
    });
  });

  describe('swipe', () => {
    type Point = [number, number];
    interface Gesture {
      from?: Point; to?: Point; fingers?: number; selection?: string;
      rtl?: boolean; atEnd?: boolean; scrolled?: boolean; zoom?: number; cancel?: boolean;
    }
    function swipe(g: Gesture) {
      const { view, pastEnd, show } = setup(g.rtl ? { dir: 'rtl' } : {});
      const doc = page(g.selection);
      view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 1 } }));
      show(1, g.atEnd ?? true);
      if (g.scrolled) Object.assign(view.renderer, { scrolled: true, viewSize: 900, end: 900 });
      vi.stubGlobal('window', { innerWidth: 400, screenX: 0, visualViewport: { scale: g.zoom ?? 1 } });
      const send = (type: string, [screenX, screenY]: Point, down: number) => {
        const touch = { screenX, screenY };
        doc.dispatchEvent(Object.assign(new Event(type), { touches: Array(down).fill(touch), changedTouches: [touch] }));
      };
      const from = g.from ?? [300, 500];
      const to = g.to ?? [200, 510];
      const fingers = g.fingers ?? 1;
      send('touchstart', from, fingers);
      send('touchmove', to, fingers);
      // The pinned paginator scrolls during the gesture, so the end is judged where it started.
      view.renderer.atEnd = false;
      send(g.cancel ? 'touchcancel' : 'touchend', to, 0);
      return pastEnd.mock.calls.length;
    }

    it('emits once for one forward finger at the end, mirrored in right-to-left books', () => {
      expect(swipe({})).toBe(1);
      expect(swipe({ rtl: true, from: [100, 500], to: [200, 500] })).toBe(1);
    });

    it.each<[string, Gesture]>([
      ['multi-touch or pinch', { fingers: 2 }],
      ['a zoomed page', { zoom: 2 }],
      ['a selection', { selection: 'words' }],
      ['a mostly vertical move', { to: [220, 700] }],
      ['a short move', { to: [270, 500] }],
      ['a backward move', { from: [100, 500], to: [200, 500] }],
      ['the unmirrored direction in a right-to-left book', { rtl: true }],
      ['a start in the right gesture inset', { from: [390, 500] }],
      ['a start in the left gesture inset', { rtl: true, from: [10, 500], to: [200, 500] }],
      ['a start away from the end', { atEnd: false }],
      ['scrolled flow', { scrolled: true }],
      ['a cancelled touch', { cancel: true }],
    ])('emits nothing for %s', (_name, gesture) => {
      expect(swipe(gesture)).toBe(0);
    });

    it('emits nothing for scroll or wheel', () => {
      const { view, pastEnd, show } = setup();
      const doc = page();
      view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 1 } }));
      show(1, true);
      doc.dispatchEvent(new Event('scroll'));
      doc.dispatchEvent(Object.assign(new Event('wheel'), { deltaX: 500 }));
      expect(pastEnd).not.toHaveBeenCalled();
    });
  });
});

describe('ReaderEngine in the Scroll layout', () => {
  const SCROLL: Typography = { ...DEFAULT_TYPOGRAPHY, layout: 'scroll' };
  class FakeRenderer extends EventTarget {
    flow = '';
    scrolled = false;
    viewSize = 3000;
    size = 800;
    start = 0;
    index = 0;
    get end() { return this.start + this.size; }
    setAttribute = vi.fn((name: string, value: string) => { if (name === 'flow') { this.flow = value; this.scrolled = value === 'scrolled'; } });
    setStyles = vi.fn();
    turned = vi.fn();
    next = async (distance?: number) => { this.turned('next', distance); };
    prev = async (distance?: number) => { this.turned('prev', distance); };
    getContents = () => [{ index: this.index, doc: { getSelection: () => null } }];
  }
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer = new FakeRenderer();
    open = vi.fn(async () => undefined);
    init = vi.fn(async () => undefined);
    close = vi.fn();
    goLeft = async () => { await this.renderer.prev(); };
    goRight = async () => { await this.renderer.next(); };
  }
  async function setup(typography = SCROLL, appearance: 'paper' | 'eink' = 'paper') {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const events = { relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(), pastEnd: vi.fn(), scrolled: vi.fn() };
    const engine = new ReaderEngine({ replaceChildren: vi.fn(), clientWidth: 400 } as unknown as HTMLElement, { sections: [{}, {}] } as Publication, [], events);
    await engine.start(null, appearance, typography);
    return { view, renderer: view.renderer, engine, events };
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('follows the choice, and keeps E-ink in pages (bible §8.2)', async () => {
    const { renderer, engine } = await setup();
    expect(renderer.flow).toBe('scrolled');
    engine.setAppearance('eink', SCROLL);
    expect(renderer.flow).toBe('paginated');
    engine.setAppearance('paper', SCROLL);
    expect(renderer.flow).toBe('scrolled');
    expect((await setup(SCROLL, 'eink')).renderer.flow).toBe('paginated');
  });

  it('turns by a screen less two lines, and by a page in the Pages layout', async () => {
    const { renderer, engine } = await setup();
    await engine.navigate(1);
    expect(renderer.turned).toHaveBeenLastCalledWith('next', Math.round(800 - 2 * 1.65 * 16));
    const pages = await setup(DEFAULT_TYPOGRAPHY);
    await pages.engine.navigate(1);
    expect(pages.renderer.turned).toHaveBeenLastCalledWith('next', undefined);
  });

  it('never asks the paginator to leave the book, which would lock it', async () => {
    const { renderer, engine } = await setup();
    await engine.navigate(-1);
    renderer.index = 1;
    renderer.start = 2200;
    await engine.navigate(1);
    await engine.scrollLines(1);
    expect(renderer.turned).not.toHaveBeenCalled();
    renderer.index = 0;
    await engine.navigate(1);
    expect(renderer.turned).toHaveBeenCalledTimes(1);
  });

  it('goes to the next chapter with an arrow at the end, but not while it is held', async () => {
    const { renderer, engine } = await setup();
    await engine.scrollLines(1);
    expect(renderer.turned).toHaveBeenLastCalledWith('next', Math.round(3 * 1.65 * 16));
    renderer.start = 2200;
    await engine.scrollLines(1, true);
    expect(renderer.turned).toHaveBeenCalledTimes(1);
    await engine.scrollLines(1);
    expect(renderer.turned).toHaveBeenCalledTimes(2);
  });

  it('counts a finger scroll as the reader’s own move and reports no pages', async () => {
    const { view, renderer, events } = await setup();
    Object.assign(renderer, { page: 1, pages: 9 });
    const report = (reason: string) => {
      renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason } }));
      view.dispatchEvent(new CustomEvent('relocate', { detail: { cfi: 'x' } }));
      return events.relocate.mock.lastCall![0];
    };
    expect(report('scroll')).toMatchObject({ navigated: true, pagesLeft: null });
    expect(report('anchor')).toMatchObject({ navigated: false });
  });

  it('asks for the place when the paginator let a scroll go unreported, and only then', async () => {
    const { renderer, events } = await setup();
    renderer.start = 500;
    renderer.dispatchEvent(new Event('scroll'));
    expect(events.scrolled).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(renderer.turned.mock.calls).toEqual([['prev', 0]]);
    renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason: 'scroll' } }));
    renderer.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(500);
    expect(renderer.turned).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['before the page hears of the scroll', false],
    ['after the page heard of the scroll', true],
  ])('stays in the chapter when one wheel event is what reached its end, told %s', async (_name, scrollFirst) => {
    const { view, renderer } = await setup();
    const doc = Object.assign(new EventTarget(), { getSelection: () => null });
    view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 0 } }));
    const wheelOf = (timeStamp: number) => {
      const event = Object.assign(new Event('wheel'), { deltaMode: 0, deltaY: 120 });
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });
      doc.dispatchEvent(event);
    };
    vi.advanceTimersByTime(1000);
    const turnedAt = performance.now();
    vi.advanceTimersByTime(16);
    renderer.start = 2200;
    if (scrollFirst) renderer.dispatchEvent(new Event('scroll'));
    wheelOf(turnedAt);
    expect(renderer.turned).not.toHaveBeenCalled();
    renderer.dispatchEvent(new Event('scroll'));
    renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason: 'scroll' } }));
    vi.advanceTimersByTime(1000);
    wheelOf(performance.now());
    expect(renderer.turned).toHaveBeenCalledTimes(1);
  });
});

describe('ReaderEngine page-turn motion (bible §7)', () => {
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer: Record<string, unknown> | undefined;
    open = vi.fn(async () => { this.renderer = { setAttribute: vi.fn(), setStyles: vi.fn(), toggleAttribute: vi.fn() }; });
    init = vi.fn(async () => undefined);
    close = vi.fn();
  }
  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const engine = new ReaderEngine(host, { sections: [] } as Publication, [], {
      relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    return { view, engine };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('turns pages instantly unless the slide is asked for', async () => {
    const { view, engine } = setup();
    await engine.start(null);
    expect(view.renderer?.setAttribute).not.toHaveBeenCalledWith('animated', expect.anything());
  });

  it('applies a slide chosen before the book opens with the first attributes', async () => {
    const { view, engine } = setup();
    expect(() => engine.setPageTurnMotion(true)).not.toThrow();
    await engine.start(null);
    expect(view.renderer?.setAttribute).toHaveBeenCalledWith('animated', '');
  });

  it('adds and removes the paginator\'s animated attribute while the book is open', async () => {
    const { view, engine } = setup();
    await engine.start(null);
    engine.setPageTurnMotion(true);
    expect(view.renderer?.toggleAttribute).toHaveBeenLastCalledWith('animated', true);
    engine.setPageTurnMotion(false);
    expect(view.renderer?.toggleAttribute).toHaveBeenLastCalledWith('animated', false);
  });
});

describe('ReaderEngine system gesture inset (bible §9.2)', () => {
  type Point = [number, number];
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer: Record<string, unknown> = { setAttribute: vi.fn(), setStyles: vi.fn(), atEnd: false, getContents: () => [] };
    close = vi.fn();
  }
  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    vi.stubGlobal('window', { innerWidth: 400, screenX: 0, visualViewport: { scale: 1 } });
    const host = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    new ReaderEngine(host, { sections: [{}] } as Publication, [], {
      relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    const doc = Object.assign(new EventTarget(), { getSelection: () => null });
    view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 0 } }));
    return { view, doc };
  }
  /** What a later listener, like the paginator's own, sees on `target`; `send` plays one finger. */
  function paginator(target: EventTarget) {
    const seen: string[] = [];
    const prevented: boolean[] = [];
    for (const type of ['touchstart', 'touchmove', 'touchend']) {
      target.addEventListener(type, event => { seen.push(type); prevented.push(event.defaultPrevented); });
    }
    const send = (type: string, [screenX, screenY]: Point, down: number) => {
      const touch = { screenX, screenY };
      const event = Object.assign(new Event(type, { cancelable: true }), { touches: Array(down).fill(touch), changedTouches: [touch] });
      target.dispatchEvent(event);
      return event;
    };
    const finger = (from: Point, to: Point) => {
      send('touchstart', from, 1);
      const move = send('touchmove', to, 1);
      send('touchend', to, 0);
      return move.defaultPrevented;
    };
    return { seen, send, finger, prevented };
  }
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, Point]>([
    ['leading', [10, 300]],
    ['trailing', [390, 300]],
  ])('keeps a touch that starts in the %s inset from the paginator', (_edge, from) => {
    const { doc } = setup();
    const page = paginator(doc);
    expect(page.finger(from, [200, 300])).toBe(true);
    expect(page.seen).toEqual([]);
  });

  it('keeps those touches from the margins beside the page frames too', () => {
    const { view } = setup();
    const margin = paginator(view);
    margin.finger([5, 300], [200, 300]);
    expect(margin.seen).toEqual([]);
  });

  it('lets a touch that starts outside the inset through untouched', () => {
    const { doc } = setup();
    const page = paginator(doc);
    expect(page.finger([300, 300], [100, 300])).toBe(false);
    expect(page.seen).toEqual(['touchstart', 'touchmove', 'touchend']);
  });

  it('judges each gesture on its own start', () => {
    const { doc } = setup();
    const page = paginator(doc);
    page.finger([10, 300], [200, 300]);
    page.finger([300, 300], [100, 300]);
    expect(page.seen).toEqual(['touchstart', 'touchmove', 'touchend']);
  });

  it('keeps a gesture that began in the inset owned when a second finger joins', () => {
    const { doc } = setup();
    const page = paginator(doc);
    page.send('touchstart', [10, 300], 1);
    page.send('touchstart', [250, 300], 2);
    page.send('touchmove', [200, 300], 2);
    page.send('touchend', [200, 300], 1);
    page.send('touchend', [200, 300], 0);
    expect(page.seen).toEqual([]);
  });
});

describe('ReaderEngine selection and annotation geometry', () => {
  type Box = { left: number; top: number; right: number; bottom: number };
  const FRAME = { left: 100, top: 50 };
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer: Record<string, unknown> = { setAttribute: vi.fn(), setStyles: vi.fn(), getContents: () => this.contents };
    contents: unknown[] = [];
    close = vi.fn();
    getCFI = vi.fn(() => 'epubcfi(/6/2!/4/2,/1:0,/1:4)');
  }

  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }) } as unknown as HTMLElement;
    const events = { relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn() };
    const engine = new ReaderEngine(host, { sections: [{}] } as Publication, [], events);
    const state = { text: 'two words', collapsed: false, rects: [] as Box[] };
    const range = {
      startContainer: null as unknown, startOffset: 0, commonAncestorContainer: {},
      getClientRects: () => state.rects,
    };
    const selection = {
      get isCollapsed() { return state.collapsed; }, rangeCount: 1,
      toString: () => state.text, getRangeAt: () => range, removeAllRanges: vi.fn(),
    };
    const hitTest = vi.fn((_event: unknown): unknown[] => []);
    const doc = Object.assign(new EventTarget(), {
      body: { contains: () => true },
      getSelection: () => selection,
      createRange: () => ({ selectNodeContents: vi.fn(), setEnd: vi.fn(), toString: () => '' }),
      defaultView: { frameElement: { getBoundingClientRect: () => FRAME } },
    });
    range.startContainer = { ownerDocument: doc };
    view.contents = [{ doc, index: 0, overlayer: { hitTest } }];
    view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 0 } }));
    return { view, engine, events, doc, state, range, hitTest };
  }
  afterEach(() => vi.unstubAllGlobals());

  const rect = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });

  it('reports the settled selection with the bounding box of all its client rects, in window coordinates', () => {
    const { doc, state, events } = setup();
    state.rects = [rect(10, 20, 60, 40), rect(5, 45, 80, 65)];
    doc.dispatchEvent(new Event('selectionchange'));
    expect(events.select).toHaveBeenCalledWith(expect.objectContaining({
      rect: { left: 105, top: 70, right: 180, bottom: 115 },
    }));
  });

  it('anchors a selection that spans two pages to its part on the page shown', () => {
    const { doc, state, events } = setup();
    state.rects = [rect(-390, 20, -99.9, 540), rect(10, 20, 60, 40)];
    doc.dispatchEvent(new Event('selectionchange'));
    expect(events.select).toHaveBeenCalledWith(expect.objectContaining({ rect: { left: 110, top: 70, right: 160, bottom: 90 } }));
  });

  it.each([['collapsed', 'two words', true], ['whitespace-only', '  \n ', false]])('reports no selection when it is %s', (_name, text, collapsed) => {
    const { doc, state, events } = setup();
    state.text = text;
    state.collapsed = collapsed;
    state.rects = [rect(1, 1, 2, 2)];
    doc.dispatchEvent(new Event('selectionchange'));
    expect(events.select).toHaveBeenCalledWith(null);
  });

  it('reports a tap on a highlight with its cfi and a finite rect', () => {
    const { view, events, doc, range, state } = setup();
    state.rects = [rect(10, 20, 60, 40)];
    view.dispatchEvent(new CustomEvent('show-annotation', { detail: { value: 'epubcfi(/6/2!/4,/1:0,/1:3)', index: 0, range: Object.assign(range, { startContainer: { ownerDocument: doc } }) } }));
    expect(events.annotation).toHaveBeenCalledTimes(1);
    const [target] = events.annotation.mock.calls[0] as [{ cfi: string; rect: Record<string, number> }];
    expect(target.cfi).toBe('epubcfi(/6/2!/4,/1:0,/1:3)');
    expect(target.rect).toEqual({ left: 110, top: 70, right: 160, bottom: 90 });
    for (const side of ['top', 'left', 'bottom', 'right']) expect(Number.isFinite(target.rect[side])).toBe(true);
  });

  it('reports a right-click on a highlight, and stops the browser menu', () => {
    const { doc, hitTest, events, range, state } = setup();
    state.rects = [rect(10, 20, 60, 40)];
    hitTest.mockReturnValue(['epubcfi(/6/2!/4,/1:0,/1:3)', range]);
    const event = Object.assign(new Event('contextmenu', { cancelable: true }), { clientX: 12, clientY: 25 });
    doc.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(hitTest).toHaveBeenCalledWith(event);
    expect(events.annotation).toHaveBeenCalledWith({ cfi: 'epubcfi(/6/2!/4,/1:0,/1:3)', rect: { left: 110, top: 70, right: 160, bottom: 90 } });
  });

  /** Two highlighted lines, from 0 to 20 and from 24 to 44, and the highlight each belongs to. */
  const twoLines = (range: unknown, first: string, second: string) => (event: unknown): unknown[] => {
    const { y } = event as { y: number };
    if (y >= 0 && y < 20) return [first, range];
    return y >= 24 && y < 44 ? [second, range] : [];
  };
  const clickAt = (y: number) => Object.assign(new Event('click'), { x: 12, y, clientX: 12, clientY: y });

  it('takes a tap between two lines of a highlight for a tap on the highlight', () => {
    const { doc, hitTest, events, range, state } = setup();
    state.text = '';
    state.rects = [rect(10, 0, 60, 44)];
    hitTest.mockImplementation(twoLines(range, 'epubcfi(/6/2!/4)', 'epubcfi(/6/2!/4)'));
    doc.dispatchEvent(clickAt(22));
    expect(events.annotation).toHaveBeenCalledWith({ cfi: 'epubcfi(/6/2!/4)', rect: { left: 110, top: 50, right: 160, bottom: 94 } });
    expect(events.toggle).not.toHaveBeenCalled();
  });

  it.each([
    ['between two different highlights', 22, 'epubcfi(/6/2!/6)'],
    ['below the last line of a highlight', 46, 'epubcfi(/6/2!/4)'],
  ])('leaves a tap %s to the page', (_name, y, second) => {
    const { doc, hitTest, events, range, state } = setup();
    state.text = '';
    hitTest.mockImplementation(twoLines(range, 'epubcfi(/6/2!/4)', second));
    doc.dispatchEvent(clickAt(y));
    expect(events.annotation).not.toHaveBeenCalled();
  });

  it.each([[[]], [undefined]])('leaves a right-click that misses every highlight alone (%j)', hit => {
    const { doc, hitTest, events } = setup();
    hitTest.mockReturnValue(hit as unknown[]);
    const event = Object.assign(new Event('contextmenu', { cancelable: true }), { clientX: 12, clientY: 25 });
    doc.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(events.annotation).not.toHaveBeenCalled();
  });

  it('reports the held selection again with a fresh rect after the page is laid out again', () => {
    const { engine, doc, state, events } = setup();
    state.rects = [rect(10, 20, 60, 40)];
    doc.dispatchEvent(new Event('selectionchange'));
    state.rects = [rect(10, 120, 60, 140)];
    engine.setAppearance('paper', { margin: 10 } as never);
    expect(events.select).toHaveBeenCalledTimes(2);
    expect(events.select).toHaveBeenLastCalledWith(expect.objectContaining({ rect: { left: 110, top: 170, right: 160, bottom: 190 } }));
  });

  it('reports no selection after a relayout once the selection is gone, and then stays quiet', () => {
    const { engine, doc, state, events } = setup();
    state.rects = [rect(10, 20, 60, 40)];
    doc.dispatchEvent(new Event('selectionchange'));
    state.collapsed = true;
    engine.setAppearance('paper', { margin: 10 } as never);
    expect(events.select).toHaveBeenLastCalledWith(null);
    engine.setAppearance('paper', { margin: 10 } as never);
    expect(events.select).toHaveBeenCalledTimes(2);
  });

  it('does not report a selection on a relayout when none was ever reported', () => {
    const { engine, events } = setup();
    engine.setAppearance('paper', { margin: 10 } as never);
    expect(events.select).not.toHaveBeenCalled();
  });
});

describe('ReaderEngine measureSpans, unionRange and replaceMarks', () => {
  const TEXT = 'The quick brown fox jumps over the lazy dog';
  /** A range over one text node, with the start and end offsets in characters of the body text. */
  class FakeRange {
    constructor(public startContainer: unknown, public startOffset: number, public endContainer: unknown, public endOffset: number) {}
    selectNodeContents() { this.startOffset = 0; this.endOffset = TEXT.length; }
    setStart(container: unknown, offset: number) { this.startContainer = container; this.startOffset = offset; }
    setEnd(container: unknown, offset: number) { this.endContainer = container; this.endOffset = offset; }
    compareBoundaryPoints(how: number, other: FakeRange) {
      return Math.sign(how === 0 ? this.startOffset - other.startOffset : this.endOffset - other.endOffset);
    }
    toString() { return TEXT.slice(this.startOffset, this.endOffset); }
  }
  const textNode = {};
  const KNOWN: Record<string, [number, number]> = {
    'cfi-quick': [4, 10], 'cfi-fox': [16, 19], 'cfi-lazy': [35, 40], 'cfi-empty-range': [7, 7], 'cfi-padded': [3, 11],
  };
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer: Record<string, unknown> = { setAttribute: vi.fn(), setStyles: vi.fn(), getContents: () => [] };
    close = vi.fn();
    getCFI = vi.fn((_section: number, range: FakeRange) => 'union(' + range.startOffset + ',' + range.endOffset + ')');
    addAnnotation = vi.fn(async (_annotation: { value: string }) => undefined);
    deleteAnnotation = vi.fn(async (_annotation: { value: string }) => undefined);
  }

  function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const host = { replaceChildren: vi.fn(), getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 }) } as unknown as HTMLElement;
    const resolveCFI = vi.fn((cfi: string) => {
      if (cfi.includes('(')) throw new Error('cannot parse ' + cfi);
      if (cfi === 'cfi-other-section') return { index: 1, anchor: () => new FakeRange(textNode, 0, textNode, 3) };
      const span = KNOWN[cfi];
      return span ? { index: 0, anchor: () => new FakeRange(textNode, span[0], textNode, span[1]) } : null;
    });
    const book = { sections: [{}, {}], resolveCFI } as unknown as Publication;
    const events = { relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn() };
    const engine = new ReaderEngine(host, book, [], events);
    const doc = Object.assign(new EventTarget(), {
      body: { contains: () => true },
      getSelection: () => null,
      createRange: () => new FakeRange(textNode, 0, textNode, 0),
      defaultView: null,
    });
    view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 0 } }));
    return { view, engine, events };
  }
  afterEach(() => vi.unstubAllGlobals());

  describe('passageRect', () => {
    it('is the last visible lines of the passage, in window coordinates', () => {
      const { engine } = setup();
      const line = (top: number, left: number, right: number) => ({ top, bottom: top + 20, left, right });
      // The frame is as wide as the section and starts one page to the left of the 400 px page.
      const doc = { defaultView: { frameElement: { getBoundingClientRect: () => ({ left: -400, top: 10 }) } } };
      Object.assign(FakeRange.prototype, { getClientRects: () => [line(500, 50, 350), line(20, 450, 750), line(50, 450, 500), line(20, 850, 1150)] });
      const loaded = (engine as unknown as { documents: Map<number, unknown> }).documents;
      loaded.set(0, doc);
      expect(engine.passageRect(0, 'cfi-quick')).toEqual({ top: 30, bottom: 80, left: 50, right: 350 });
    });

    it('is null for a CFI that does not resolve or a section that is not loaded', () => {
      const { engine } = setup();
      expect(engine.passageRect(0, 'cfi-unknown')).toBeNull();
      expect(engine.passageRect(1, 'cfi-quick')).toBeNull();
    });
  });

  describe('measureSpans', () => {
    it('measures resolvable CFIs in characters of the section body, start before end', () => {
      const { engine } = setup();
      const spans = engine.measureSpans(0, ['cfi-quick', 'cfi-lazy', 'cfi-empty-range']);
      expect(spans.get('cfi-quick')).toEqual({ start: 4, end: 10 });
      expect(spans.get('cfi-lazy')).toEqual({ start: 35, end: 40 });
      expect(spans.get('cfi-empty-range')).toEqual({ start: 7, end: 7 });
      for (const { start, end } of spans.values()) expect(start).toBeLessThanOrEqual(end);
    });

    it('keeps the end untrimmed', () => {
      const { engine } = setup();
      expect(engine.measureSpans(0, ['cfi-padded']).get('cfi-padded')).toEqual({ start: 3, end: 11 });
    });

    it.each([
      ['does not resolve', 'cfi-unknown'],
      ['belongs to another section', 'cfi-other-section'],
      ['is empty', ''],
      ['is 10000 characters long', 'x'.repeat(10000)],
      ['has unbalanced parentheses', 'epubcfi(/6/4!/4/2,/1:0'],
    ])('leaves out a CFI that %s, without throwing, and still measures the others', (_name, bad) => {
      const { engine } = setup();
      const spans = engine.measureSpans(0, [bad, 'cfi-fox']);
      expect(spans.has(bad)).toBe(false);
      expect(spans.get('cfi-fox')).toEqual({ start: 16, end: 19 });
    });

    it('returns an empty map for a section that is not loaded', () => {
      const { engine } = setup();
      expect(engine.measureSpans(1, ['cfi-quick']).size).toBe(0);
    });
  });

  describe('unionRange', () => {
    it('spans the earliest start to the latest end with its trimmed text and the characters before it', () => {
      const { engine } = setup();
      expect(engine.unionRange(0, ['cfi-padded', 'cfi-fox'])).toEqual({ cfi: 'union(3,19)', text: TEXT.slice(3, 19).trim(), offset: 3 });
    });

    it('gives the same union for CFIs in reverse order', () => {
      const { engine } = setup();
      expect(engine.unionRange(0, ['cfi-lazy', 'cfi-quick', 'cfi-fox'])).toEqual(engine.unionRange(0, ['cfi-fox', 'cfi-quick', 'cfi-lazy']));
    });

    it('rejects when the section is not loaded', () => {
      const { engine } = setup();
      expect(() => engine.unionRange(1, ['cfi-quick'])).toThrow(Error);
    });

    it('rejects when no CFI is given', () => {
      const { engine } = setup();
      expect(() => engine.unionRange(0, [])).toThrow(Error);
    });

    it.each(['cfi-unknown', 'cfi-other-section', 'epubcfi(/6/4!/4/2,/1:0'])('rejects on %s without echoing the CFI in the message', bad => {
      const { engine } = setup();
      let thrown: unknown;
      try { engine.unionRange(0, ['cfi-quick', bad]); } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).not.toContain(bad);
    });
  });

  describe('replaceMarks', () => {
    const mark = (id: string, cfi: string) => ({ id, cfi, section: 0 }) as never;
    const delayed = (view: FakeView, delay: number) => {
      view.deleteAnnotation.mockImplementation(async () => { await new Promise(r => setTimeout(r, delay)); });
    };

    it('draws the after marks only once every before deletion has resolved, even for the same cfi', async () => {
      vi.useFakeTimers();
      try {
        const { view, engine } = setup();
        delayed(view, 50);
        const done = engine.replaceMarks([mark('a', 'cfi-quick'), mark('b', 'cfi-fox')], [mark('a', 'cfi-quick')]);
        await vi.advanceTimersByTimeAsync(49);
        expect(view.deleteAnnotation).toHaveBeenCalledTimes(2);
        expect(view.addAnnotation).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await done;
        expect(view.addAnnotation).toHaveBeenCalledTimes(1);
        expect(view.addAnnotation).toHaveBeenCalledWith({ value: 'cfi-quick' });
        expect(view.deleteAnnotation.mock.invocationCallOrder.at(-1)).toBeLessThan(view.addAnnotation.mock.invocationCallOrder[0]);
      } finally { vi.useRealTimers(); }
    });

    it('rejects when a deletion rejects, after the other deletions have settled', async () => {
      const { view, engine } = setup();
      const failure = new Error('delete failed');
      view.deleteAnnotation.mockRejectedValueOnce(failure);
      await expect(engine.replaceMarks([mark('a', 'cfi-quick'), mark('b', 'cfi-fox')], [])).rejects.toBe(failure);
      expect(view.deleteAnnotation).toHaveBeenCalledTimes(2);
    });

    it('keeps the engine state authoritative for the next redraw even when a deletion rejects', async () => {
      const { view, engine } = setup();
      view.deleteAnnotation.mockRejectedValueOnce(new Error('delete failed'));
      await engine.replaceMarks([mark('a', 'cfi-quick')], [mark('c', 'cfi-fox')]).catch(() => undefined);
      view.dispatchEvent(new CustomEvent('create-overlay', { detail: { index: 0 } }));
      await Promise.resolve();
      expect(view.addAnnotation.mock.calls.map(c => c[0].value)).toContain('cfi-fox');
      expect(view.addAnnotation.mock.calls.map(c => c[0].value).filter(v => v === 'cfi-quick')).toHaveLength(0);
    });
  });
});

describe('ReaderEngine settling the page after a touch', () => {
  class FakeRenderer extends EventTarget {
    start = 400;
    dir = 'ltr';
    snapped = vi.fn();
    snap = (vx: number, vy: number) => { this.snapped(vx, vy); };
    setAttribute = vi.fn();
    getAttribute = () => this.dir;
    setStyles = vi.fn();
    getContents = () => [];
    rest(start: number) { this.start = start; this.dispatchEvent(new Event('relocate')); }
    drag(...stops: number[]) { for (const start of stops) { this.start = start; this.dispatchEvent(new Event('scroll')); } }
  }
  class FakeView extends EventTarget {
    style = { cssText: '' };
    renderer = new FakeRenderer();
    open = vi.fn(async () => undefined);
    init = vi.fn(async () => undefined);
    close = vi.fn();
    goLeft = vi.fn(async () => undefined);
    goRight = vi.fn(async () => undefined);
  }
  async function setup() {
    const view = new FakeView();
    vi.stubGlobal('document', { createElement: () => view });
    const engine = new ReaderEngine({ replaceChildren: vi.fn() } as unknown as HTMLElement, { sections: [] } as Publication, [], {
      relocate: vi.fn(), select: vi.fn(), toggle: vi.fn(), error: vi.fn(), annotation: vi.fn(),
    });
    await engine.start(null);
    view.renderer.rest(400);
    return { view, renderer: view.renderer, engine };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('drops the snap of a tap, which moved nothing, even off a whole pixel', async () => {
    const { renderer } = await setup();
    renderer.start = 400.4;
    renderer.snap(0, 0);
    expect(renderer.snapped).not.toHaveBeenCalled();
  });

  it('turns after a swipe whose last sample went one pixel back', async () => {
    const { renderer } = await setup();
    renderer.drag(500, 601, 600);
    renderer.snap(-0.06, 0);
    expect(renderer.snapped.mock.calls).toEqual([[1, 1]]);
  });

  it('follows the finger the other way in a right-to-left chapter', async () => {
    const { renderer } = await setup();
    renderer.dir = 'rtl';
    renderer.drag(601, 600);
    renderer.snap(0.06, 0);
    expect(renderer.snapped.mock.calls).toEqual([[-1, -1]]);
  });

  it('never snaps against a running turn, and settles a page dragged meanwhile once it ends', async () => {
    const { view, renderer, engine } = await setup();
    let finish = () => {};
    view.goRight.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
    const turning = engine.navigate(1);
    renderer.drag(500);
    renderer.snap(0, 0);
    expect(renderer.snapped).not.toHaveBeenCalled();
    renderer.rest(800);
    renderer.drag(820);
    finish();
    await turning;
    expect(renderer.snapped).toHaveBeenCalledTimes(1);
  });
});
