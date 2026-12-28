// SPDX-License-Identifier: MPL-2.0
/** What every string catalog keeps, whatever its area. A new catalog is added to `CATALOGS`. */
import { describe, expect, it } from 'vitest';
import { EXPORT_CATALOG } from './export-strings';
import { READER_CATALOG } from './reader-strings';
import { ANNOTATION_CATALOG, CATALOG, SETTINGS_CATALOG } from './strings';
import { SYNC_CATALOG } from './sync/sync-strings';

const CATALOGS = {
  library: CATALOG, settings: SETTINGS_CATALOG, annotation: ANNOTATION_CATALOG,
  reader: READER_CATALOG, sync: SYNC_CATALOG, export: EXPORT_CATALOG,
};

/** Names and technical terms Italian keeps as they are. */
const SAME_IN_BOTH = new Set(['Obsidian', 'E-ink', 'Serif', 'Sans', 'Password', 'Token']);

/** Every entry of a catalog by its path, such as `mapFilter.chapters`; formatters stay functions. */
function entries(value: object, path = ''): Map<string, unknown> {
  const found = new Map<string, unknown>();
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'object' && entry !== null) {
      for (const [inner, leaf] of entries(entry, `${path}${key}.`)) found.set(inner, leaf);
    } else found.set(path + key, entry);
  }
  return found;
}

describe.each(Object.entries(CATALOGS))('the %s catalog', (_, catalog) => {
  const english = entries(catalog.en);
  const italian = entries(catalog.it);

  it('has the same entries in both languages', () => {
    expect([...italian.keys()].sort()).toEqual([...english.keys()].sort());
    for (const [path, entry] of english) expect(typeof italian.get(path), path).toBe(typeof entry);
  });

  it('translates every sentence', () => {
    for (const [path, entry] of english) {
      if (typeof entry !== 'string' || SAME_IN_BOTH.has(entry)) continue;
      expect(italian.get(path), path).not.toBe(entry);
    }
  });

  it('is written with care: nothing empty, minima in lower case, typographic apostrophes', () => {
    for (const [path, entry] of [...english, ...italian]) {
      if (typeof entry !== 'string') continue;
      expect(entry.trim(), path).not.toBe('');
      expect(entry, path).not.toMatch(/Minima|TODO|\w'\w/);
    }
  });

  it('speaks Italian plainly (bible §10): no bureaucratic please', () => {
    for (const [path, entry] of italian) {
      if (typeof entry === 'string') expect(entry, path).not.toMatch(/si prega|per favore/i);
    }
  });
});

describe('Italian counts and times', () => {
  const { it: reader } = READER_CATALOG;
  const { it: sync } = SYNC_CATALOG;
  const { it: exported } = EXPORT_CATALOG;

  it.each([
    [reader.pagesLeftInChapter(1), '1 pagina alla fine del capitolo'],
    [reader.pagesLeftInChapter(8), '8 pagine alla fine del capitolo'],
    [reader.pagesLeft(2), '2 pagine alla fine'],
    [reader.timeLeftInChapter('1 h 20 min'), '1 h 20 min alla fine del capitolo'],
    [reader.highlightCount(0), 'Nessuna evidenziazione'],
    [reader.highlightCount(1), '1 evidenziazione'],
    [reader.highlightCount(3), '3 evidenziazioni'],
    [reader.lineSpacing(1.65), 'Interlinea (1,65)'],
    [reader.paragraphSpacing(null), 'Spazio tra i paragrafi (come nel libro)'],
    [reader.paragraphSpacing(0), 'Spazio tra i paragrafi (nessuno)'],
    [reader.paragraphSpacing(0.5), 'Spazio tra i paragrafi (0,50)'],
    [sync.syncedWith('Dropbox', sync.minutesAgo(2)), 'Sincronizzato con Dropbox 2 min fa'],
    [sync.daysAgo(1), '1 giorno fa'],
    [sync.daysAgo(3), '3 giorni fa'],
    [sync.choices.line(1), 'Una scelta in attesa'],
    [sync.overview.choices(3), '3 scelte per te'],
    [sync.newReferencesVerified(2), 'Verificati solo i nuovi riferimenti (2 oggetti)'],
    [exported.cardsAdded(1), '1 aggiunta'],
    [exported.cardsKept(2), '2 lasciate come le hai modificate'],
  ])('reads %s', (text, expected) => expect(text).toBe(expected));
});
