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
