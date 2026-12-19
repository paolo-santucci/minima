// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { countPageList, parseContainer, parsePackage } from './epub-package';

const CALIBRE = '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0">' +
  '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">' +
  '<dc:title>Il nome della rosa</dc:title>' +
  '<dc:creator opf:file-as="Eco, Umberto" opf:role="aut">Umberto Eco</dc:creator>' +
  '<dc:creator>Second Writer</dc:creator>' +
  '<dc:date opf:event="modification">2020-01-01T00:00:00+00:00</dc:date><dc:date opf:event="publication">1980-10-03T10:00:00</dc:date>' +
  '<dc:publisher>Bompiani &amp; Co</dc:publisher><dc:language>it</dc:language>' +
  '<dc:identifier opf:scheme="uuid">urn:uuid:1234</dc:identifier><dc:identifier opf:scheme="ISBN">978-0-306-40615-7</dc:identifier>' +
  '<dc:subject>Giallo</dc:subject><dc:subject>Storia</dc:subject><dc:subject>Giallo</dc:subject>' +
  '<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="1.5"/>' +
  '<meta name="calibre:title_sort" content="Nome della rosa, Il"/><meta name="cover" content="cover-img"/>' +
  '</metadata><manifest><item id="cover-img" href="../Images/cover%201.jpg" media-type="image/jpeg"/>' +
  '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest></package>';

const EPUB3 = '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
  '<dc:title id="t1">Main &#x41;</dc:title><dc:title id="t2">The subtitle</dc:title>' +
  '<meta refines="#t2" property="title-type">subtitle</meta><meta refines="#t1" property="file-as">Main A, The</meta>' +
  '<dc:creator id="c1">Italo Calvino</dc:creator><meta refines="#c1" property="file-as">Calvino, I.</meta>' +
  '<dc:creator>Cher</dc:creator><dc:date>2001-05</dc:date>' +
  '<meta id="s" property="belongs-to-collection">Cosmicomics</meta><meta refines="#s" property="collection-type">series</meta>' +
  '<meta refines="#s" property="group-position">3</meta><meta property="schema:numberOfPages">256</meta>' +
  '</metadata><manifest><item id="c" href="img/c.png" properties="cover-image" media-type="image/png"/>' +
  '<item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest></package>';

describe('container', () => {
  it('returns the package path and rejects missing or escaping paths', () => {
    expect(parseContainer('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')).toBe('OEBPS/content.opf');
    expect(() => parseContainer('<container/>')).toThrow();
    expect(() => parseContainer('<container><rootfile full-path="../x.opf"/></container>')).toThrow();
  });
});

describe('package metadata', () => {
  it('reads a Calibre-style EPUB 2 package', () => {
    const m = parsePackage(CALIBRE, 'OEBPS/content.opf');
    expect(m).toMatchObject({
      title: 'Il nome della rosa', subtitle: null, titleSort: 'Nome della rosa, Il', published: '1980-10-03',
      series: 'Saga', seriesIndex: 1.5, publisher: 'Bompiani & Co', language: 'it',
      isbn10: '0306406152', isbn13: '9780306406157', subjects: ['Giallo', 'Storia'], pages: null,
      coverPath: 'Images/cover 1.jpg', navPath: 'OEBPS/toc.ncx',
    });
    expect(m.authors).toEqual([{ name: 'Umberto Eco', sort: 'Eco, Umberto' }, { name: 'Second Writer', sort: 'Writer, Second' }]);
  });
  it('reads an EPUB 3 package with refinements, series collection and declared pages', () => {
    const m = parsePackage(EPUB3, 'content.opf');
    expect(m).toMatchObject({ title: 'Main A', subtitle: 'The subtitle', titleSort: 'Main A, The', published: '2001-05',
      series: 'Cosmicomics', seriesIndex: 3, pages: 256, coverPath: 'img/c.png', navPath: 'nav.xhtml' });
    expect(m.authors).toEqual([{ name: 'Italo Calvino', sort: 'Calvino, I.' }, { name: 'Cher', sort: 'Cher' }]);
  });
  it('keeps missing fields null and the title as its own sort key', () => {
    const m = parsePackage('<package><metadata><dc:title>Solo</dc:title></metadata></package>', 'a.opf');
    expect(m).toMatchObject({ title: 'Solo', titleSort: 'Solo', authors: [], published: null, series: null, isbn13: null, coverPath: null });
  });
  it('refuses DTDs and entity declarations, and a cover that leaves the ZIP root', () => {
    expect(() => parsePackage('<!DOCTYPE package [<!ENTITY x "y">]><package/>', 'a.opf')).toThrow('not allowed');
    expect(() => parsePackage('<package><metadata/></package', 'a.opf')).toThrow();
    const escaping = '<package><manifest><item id="c" href="../../x.png" properties="cover-image"/></manifest></package>';
    expect(parsePackage(escaping, 'a/b.opf').coverPath).toBeNull();
  });
  it('drops a date the calendar does not have', () => {
    const published = (date: string) =>
      parsePackage(`<package><metadata><dc:date>${date}</dc:date></metadata></package>`, 'a.opf').published;
    for (const date of ['2019-00-00', '2019-13', '2019-13-01', '2019-02-29', '2019-04-00']) expect(published(date)).toBeNull();
    expect(published('2020-02-29')).toBe('2020-02-29');
  });

  it('leaves unknown entities undecoded and bounds field length', () => {
    const m = parsePackage('<package><metadata><dc:title>A &foo; ' + 'x'.repeat(3000) + '</dc:title></metadata></package>', 'a.opf');
    expect(m.title.startsWith('A &foo; ')).toBe(true);
    expect(new TextEncoder().encode(m.title).length).toBeLessThanOrEqual(1024);
  });
});

describe('page list', () => {
  it('counts EPUB 3 page-list entries and EPUB 2 pageTargets, else null', () => {
    const nav3 = '<html><body><nav epub:type="toc"><ol><li><a href="a">A</a></li></ol></nav><nav epub:type="page-list"><ol><li><a>1</a></li><li><a>2</a></li></ol></nav></body></html>';
    expect(countPageList(nav3)).toBe(2);
    expect(countPageList('<ncx><pageList><pageTarget/><pageTarget/><pageTarget/></pageList></ncx>')).toBe(3);
    expect(countPageList('<ncx><navMap/></ncx>')).toBeNull();
  });
});

describe('hostile package XML', () => {
  const PKG = (body: string) => '<package xmlns="http://www.idpf.org/2007/opf" version="3.0">' + body + '</package>';

  it('refuses a start tag longer than 8 KiB quickly instead of scanning it quadratically', () => {
    const started = performance.now();
    expect(() => parsePackage(PKG('<metadata ' + 'x'.repeat(64 * 1024) + '>'), 'a.opf')).toThrow('Malformed XML');
    expect(() => parsePackage(PKG('<metadata a="1" ' + 'x'.repeat(64 * 1024) + '="'), 'a.opf')).toThrow('Malformed XML');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reads attributes of a tag just under the cap in linear time', () => {
    const attrs = Array.from({ length: 400 }, (_, i) => 'a' + i + '="v' + i + '"').join(' ');
    const started = performance.now();
    const m = parsePackage(PKG('<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title ' + attrs + '>T</dc:title></metadata>'), 'a.opf');
    expect(m.title).toBe('T');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('keeps the attribute forms of the old reader: single quotes, spaces around =, entities, junk skipped', () => {
    const m = parsePackage(
      PKG("<metadata xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:title id = 't1' junk lone= bare=x>Main</dc:title>" +
        '<meta refines = "#t1" property="file-as">Sort &amp; Key</meta></metadata>'),
      'a.opf',
    );
    expect(m).toMatchObject({ title: 'Main', titleSort: 'Sort & Key' });
  });

  it('resolves thousands of creators and refinements in bounded time and caps the authors', () => {
    const count = 8000;
    const creators = Array.from({ length: count }, (_, i) => '<dc:creator id="c' + i + '">Name ' + i + '</dc:creator>').join('');
    const refines = Array.from({ length: count }, (_, i) => '<meta refines="#c' + i + '" property="file-as">Sort ' + i + '</meta>').join('');
    const started = performance.now();
    const m = parsePackage(PKG('<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title>' + creators + refines + '</metadata>'), 'a.opf');
    expect(performance.now() - started).toBeLessThan(2000);
    expect(m.authors).toHaveLength(32);
    expect(m.authors[3]).toEqual({ name: 'Name 3', sort: 'Sort 3' });
  });
});
