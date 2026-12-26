/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { counter, preferredUiLanguage } from './ui-language';

describe('preferredUiLanguage', () => {
  it.each([
    [['it-IT', 'en-US'], 'it'],
    [['it'], 'it'],
    [['IT-ch'], 'it'],
    [['en-GB', 'it-IT'], 'en'],
    [['de-DE', 'it-IT', 'en-US'], 'it'],
    [['de-DE', 'fr'], 'en'],
    [['ita'], 'en'],
    [[], 'en'],
  ] as const)('reads %j as %s', (preferred, expected) => {
    expect(preferredUiLanguage(preferred)).toBe(expected);
  });
});

describe('the language of the running interface', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it.each([
    [{ language: 'it-IT', languages: ['it-IT', 'en'] }, 'it', 'Vista'],
    [{ language: 'en-US', languages: ['en-US', 'it'] }, 'en', 'View'],
    [{ language: 'it-IT' }, 'it', 'Vista'],
  ])('follows the device: %j', async (navigator, language, view) => {
    vi.stubGlobal('navigator', navigator);
    vi.resetModules();
    const [{ UI_LANGUAGE }, { strings }] = [await import('./ui-language'), await import('./strings')];
    expect(UI_LANGUAGE).toBe(language);
    expect(strings.view).toBe(view);
  });
});

it('counts with the plural rules of the language', () => {
  const pages = counter('it', 'pagina', 'pagine');
  expect([pages(0), pages(1), pages(2)]).toEqual(['0 pagine', '1 pagina', '2 pagine']);
});
