// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { importSummary } from './import-summary';
import type { ImportFailure, ImportReport } from './publication-import';
import { CATALOG } from './strings';

const report = (value: Partial<ImportReport>): ImportReport => ({ added: 0, duplicates: 0, failures: [], ...value });
const refused: ImportFailure = { filename: 'locked.epub', cause: { kind: 'refused', reason: 'protected' } };
const unavailable: ImportFailure = { filename: 'gone.epub', cause: { kind: 'unavailable', reason: 'file-unreadable' } };
const failed: ImportFailure = { filename: 'last.epub', cause: { kind: 'failed', error: new Error('Local storage is unavailable.') } };
const { en, it: italian } = CATALOG;

describe('importSummary', () => {
  it('says nothing about an empty selection', () => {
    expect(importSummary(report({}), en)).toBeNull();
  });

  it.each([
    [report({ added: 1 }), '1 book added to the library.', '1 libro aggiunto alla libreria.'],
    [report({ added: 3 }), '3 books added to the library.', '3 libri aggiunti alla libreria.'],
    [report({ duplicates: 1 }), '1 book was already in the library.', '1 libro era già nella libreria.'],
    [report({ added: 2, duplicates: 2 }), '2 books added to the library. 2 books were already in the library.',
      '2 libri aggiunti alla libreria. 2 libri erano già nella libreria.'],
  ])('is a success when no file failed (%#)', (value, english, translated) => {
    expect(importSummary(value, en)).toEqual({ tone: 'success', text: english });
    expect(importSummary(value, italian)).toEqual({ tone: 'success', text: translated });
  });

  it('explains the failure of a single file without its name', () => {
    expect(importSummary(report({ failures: [refused] }), en)).toEqual({
      tone: 'error', text: 'This EPUB is protected and cannot be imported. Nothing was added to the library.',
    });
    expect(importSummary(report({ failures: [unavailable] }), en)).toEqual({
      tone: 'error', text: 'The selected file could not be read. Nothing was added to the library.',
    });
    expect(importSummary(report({ failures: [failed] }), en)).toEqual({ tone: 'error', text: 'Local storage is unavailable.' });
  });

  it('lists each failed file of a larger selection with its reason, after what was added', () => {
    expect(importSummary(report({ added: 2, failures: [refused, failed] }), en)).toEqual({
      tone: 'error',
      text: '2 books added to the library.\n2 files were not imported:\n'
        + 'locked.epub: This EPUB is protected and cannot be imported.\nlast.epub: Local storage is unavailable.',
    });
    expect(importSummary(report({ added: 1, failures: [unavailable] }), italian)?.text).toBe(
      '1 libro aggiunto alla libreria.\n1 file non è stato importato:\ngone.epub: Non è stato possibile leggere il file scelto.');
  });

  it('starts from the failures when nothing was added', () => {
    expect(importSummary(report({ failures: [refused, unavailable] }), en)?.text.split('\n')[0]).toBe('2 files were not imported:');
  });
});
