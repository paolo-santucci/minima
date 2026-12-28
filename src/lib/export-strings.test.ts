// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { EXPORT_CATALOG, exportStrings } from './export-strings';
import { placeholdersFor } from './export-template';

describe('export strings', () => {
  it('shows English on an English device', () => expect(exportStrings).toBe(EXPORT_CATALOG.en));

  it.each(['en', 'it'] as const)('describes exactly the note, highlight and quote placeholders in %s', (language) => {
    expect(Object.keys(EXPORT_CATALOG[language].placeholder).sort()).toEqual([...new Set([...placeholdersFor('note'), ...placeholdersFor('highlight'), ...placeholdersFor('quote')])].sort());
  });

  it.each(['en', 'it'] as const)('fills its sentences and keeps the brand lowercase in %s', (language) => {
    const { vaultFooter, chooseFor, canvasIn } = EXPORT_CATALOG[language];
    for (const text of [vaultFooter('Reading'), chooseFor('Field'), canvasIn('Maps')]) {
      expect(text).not.toBe('');
      expect(text).not.toMatch(/Minima/);
    }
  });

  it('starts the accessible name of a Choose button with its visible word (WCAG 2.5.3)', () => {
    for (const strings of Object.values(EXPORT_CATALOG)) expect(strings.chooseFor('x').startsWith(strings.choose)).toBe(true);
  });
});
