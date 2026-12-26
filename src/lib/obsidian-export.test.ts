/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookMetadata, Highlight } from './model';

const invoke = vi.fn();
const isTauri = vi.fn(() => true);
const downloadNote = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => isTauri() }));
vi.mock('./export', async importOriginal => ({ ...(await importOriginal<typeof import('./export')>()), downloadNote: (...args: unknown[]) => downloadNote(...args) }));

const { exportOutcomeMessage, exportSnapshot, exportToFile, noteDelivery, readNoteFile, saveCopy, shareBookNote } = await import('./obsidian-export');
const { mergeNote } = await import('./obsidian-note');
const { draftNote, entryDetails } = await import('./new-note');
const { DEFAULT_SETTINGS } = await import('./settings');
import type { ExportOutcome, ExportRefusal } from './obsidian-export';

const book: BookMetadata = { id: 'a'.repeat(64), title: 'Book', author: 'Author', filename: 'book.epub' };
const h: Highlight = { id: 'one', cfi: 'epubcfi(/6/2)', section: 0, chapter: 'Chapter 1', offset: 1, text: 'Original quote', note: 'My note', createdAt: '2026-01-01' };
const draft = (highlights: Highlight[]) => draftNote(book, highlights, DEFAULT_SETTINGS, entryDetails(book), new Date(2026, 0, 2));
const filename = 'Book - Author.md';

async function existingNote(): Promise<string> {
  return (await mergeNote(draft([h]), null)).content;
}
function route(handlers: Record<string, (args: unknown) => unknown>) {
  invoke.mockImplementation(async (command: string, args: unknown) => {
    const handler = handlers[command];
    if (!handler) throw new Error('unexpected command ' + command);
    return handler(args);
  });
}
const calls = (command: string) => invoke.mock.calls.filter(call => call[0] === command);

beforeEach(() => { invoke.mockReset(); downloadNote.mockReset(); isTauri.mockReturnValue(true); });

describe('exportToFile', () => {
  const available = { supports_obsidian_file_export: () => true };

  it('returns cancelled when the dialog is dismissed', async () => {
    route({ ...available, choose_obsidian_note: () => null });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'cancelled' });
    expect(calls('write_obsidian_note')).toHaveLength(0);
  });

  it('returns denied without a copy when choosing is denied', async () => {
    route({ ...available, choose_obsidian_note: () => { throw { code: 'denied' }; } });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'denied', copy: null });
  });

  it('returns denied with the merged copy when the write is denied', async () => {
    const content = await existingNote();
    route({ ...available,
      choose_obsidian_note: () => ({ token: 't', content, filename: 'note.md' }),
      write_obsidian_note: () => { throw { code: 'denied' }; } });
    const outcome = await exportToFile(draft([h, { ...h, id: 'two', text: 'Second' }]));
    expect(outcome.kind).toBe('denied');
    if (outcome.kind !== 'denied' || !outcome.copy) throw new Error('copy expected');
    expect(outcome.copy.filename).toBe('note.md');
    expect(outcome.copy.content).toContain('Second');
  });

  it('returns unavailable with a copy and never reaches desktop commands', async () => {
    route({ supports_obsidian_file_export: () => false });
    const outcome = await exportToFile(draft([h]));
    expect(outcome).toMatchObject({ kind: 'unavailable', copy: { filename } });
    expect(calls('choose_obsidian_note')).toHaveLength(0);
    expect(calls('write_obsidian_note')).toHaveLength(0);
  });

  it('returns unavailable without probing when not running in Tauri', async () => {
    isTauri.mockReturnValue(false);
    expect(await exportToFile(draft([h]))).toMatchObject({ kind: 'unavailable', copy: { filename } });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('returns unavailable with the merged copy when the native code is unavailable', async () => {
    route({ ...available, choose_obsidian_note: () => { throw { code: 'unavailable' }; } });
    expect(await exportToFile(draft([h]))).toMatchObject({ kind: 'unavailable', copy: { filename } });
  });

  it('reports saved with the filename for a new note, never an empty string', async () => {
    route({ ...available,
      choose_obsidian_note: () => ({ token: 't', content: null, filename: 'new.md' }),
      write_obsidian_note: () => null });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'saved', filename: 'new.md' });
  });

  it.each([
    ['changed', 'changed-since-selection'], ['expired', 'changed-since-selection'], ['invalid-selection', 'invalid-selection'],
    ['too-large', 'too-large'], ['invalid-encoding', 'invalid-encoding'],
  ] as [string, ExportRefusal][])('maps write rejection %s to refusal %s', async (code, reason) => {
    route({ ...available,
      choose_obsidian_note: () => ({ token: 't', content: null, filename: 'n.md' }),
      write_obsidian_note: () => { throw { code }; } });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'refused', reason });
  });

  it('maps refusals raised by the choose command', async () => {
    route({ ...available, choose_obsidian_note: () => { throw { code: 'invalid-encoding' }; } });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'refused', reason: 'invalid-encoding' });
  });

  it('rejects with a sanitized error for io and unknown shapes', async () => {
    const secret = '/home/someone/secret.md: boom';
    for (const raised of [{ code: 'io', message: secret }, secret, { code: 'mystery', detail: secret }, null]) {
      route({ ...available, choose_obsidian_note: () => { throw raised; } });
      const failure = await exportToFile(draft([h])).then(() => null, (error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).not.toContain('secret');
      expect((failure as Error).message).not.toContain('/');
    }
  });

  it('returns unchanged and never writes when the merge is a no-op', async () => {
    const content = await existingNote();
    route({ ...available, choose_obsidian_note: () => ({ token: 't', content, filename: 'same.md' }) });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'unchanged', filename: 'same.md' });
    expect(calls('write_obsidian_note')).toHaveLength(0);
  });

  it('saves when highlights change by one item', async () => {
    const content = await existingNote();
    route({ ...available,
      choose_obsidian_note: () => ({ token: 't', content, filename: 'same.md' }),
      write_obsidian_note: () => null });
    expect(await exportToFile(draft([h, { ...h, id: 'two', offset: 2, text: 'Second' }]))).toEqual({ kind: 'saved', filename: 'same.md' });
    expect(calls('write_obsidian_note')).toHaveLength(1);
  });

  it('refuses a conflicting merge without writing', async () => {
    const content = (await existingNote()).replace('Original quote', 'Edited quote');
    route({ ...available, choose_obsidian_note: () => ({ token: 't', content, filename: 'x.md' }) });
    expect(await exportToFile(draft([h]))).toEqual({ kind: 'refused', reason: 'managed-region-edited' });
    expect(calls('write_obsidian_note')).toHaveLength(0);
  });
});

describe('noteDelivery', () => {
  it('is a dialog on desktop, the share sheet on mobile and a download in a browser', async () => {
    route({ supports_obsidian_file_export: () => true });
    expect(await noteDelivery()).toBe('dialog');
    route({ supports_obsidian_file_export: () => false });
    expect(await noteDelivery()).toBe('share');
    isTauri.mockReturnValue(false);
    expect(await noteDelivery()).toBe('download');
  });
});

describe('shareBookNote', () => {
  it('shares the whole note under its name and says nothing', async () => {
    route({ share_note: () => null });
    expect(await shareBookNote(draft([h]))).toBeNull();
    expect(calls('share_note')).toEqual([['share_note', { note: { stem: 'Book - Author', content: await existingNote() } }]]);
  });

  it('reports a sheet that cannot open, without the details of an unexpected failure', async () => {
    route({ share_note: () => { throw { code: 'unavailable' }; } });
    expect(await shareBookNote(draft([h]))).toEqual({ kind: 'unavailable', copy: null });
    route({ share_note: () => { throw { code: 'io', message: '/home/secret' }; } });
    await expect(shareBookNote(draft([h]))).rejects.not.toThrow(/secret/);
  });
});

describe('exportSnapshot and saveCopy', () => {
  it('downloads a merged copy and reports copy-made', async () => {
    expect(await exportSnapshot(draft([h]))).toEqual({ kind: 'copy-made', filename });
    expect(downloadNote).toHaveBeenCalledTimes(1);
  });

  it('uses the supplied filename', async () => {
    expect(await exportSnapshot(draft([h]), null, 'mine.md')).toEqual({ kind: 'copy-made', filename: 'mine.md' });
  });

  it('refuses a conflict with the matching reason and downloads nothing', async () => {
    const edited = (await existingNote()).replace('Original quote', 'Edited quote');
    expect(await exportSnapshot(draft([h]), edited)).toEqual({ kind: 'refused', reason: 'managed-region-edited' });
    expect(await exportSnapshot(draft([h]), '# Legacy')).toEqual({ kind: 'refused', reason: 'invalid-markers' });
    expect(downloadNote).not.toHaveBeenCalled();
  });

  it('saveCopy downloads the copy only and never invokes native commands', () => {
    expect(saveCopy({ filename: 'c.md', content: 'body' })).toEqual({ kind: 'copy-made', filename: 'c.md' });
    expect(downloadNote).toHaveBeenCalledWith('body', 'c.md');
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('readNoteFile', () => {
  const eightMiB = 8 * 1024 * 1024;
  it('accepts exactly 8 MiB', async () => {
    const text = await readNoteFile(new File([new Uint8Array(eightMiB).fill(97)], 'n.md'));
    expect(typeof text).toBe('string');
    expect((text as string).length).toBe(eightMiB);
  });
  it('refuses 8 MiB plus one byte', async () => {
    expect(await readNoteFile(new File([new Uint8Array(eightMiB + 1)], 'n.md'))).toEqual({ kind: 'refused', reason: 'too-large' });
  });
  it('refuses a lone 0xC3 byte', async () => {
    expect(await readNoteFile(new File([new Uint8Array([0xc3])], 'n.md'))).toEqual({ kind: 'refused', reason: 'invalid-encoding' });
  });
  it('keeps a byte order mark', async () => {
    expect(await readNoteFile(new File([new Uint8Array([0xef, 0xbb, 0xbf, 0x61])], 'n.md'))).toBe(String.fromCharCode(0xfeff) + 'a');
  });
});

describe('exportOutcomeMessage', () => {
  const reasons: ExportRefusal[] = ['managed-region-edited', 'foreign-publication', 'invalid-markers', 'invalid-encoding', 'too-large', 'changed-since-selection', 'invalid-selection', 'ambiguous-note',
    'ambiguous-map', 'invalid-map', 'map-changed', 'map-too-large'];
  const copy = { filename: 'n.md', content: '<!-- minima-begin:v1 --> secret text' };
  const outcomes: ExportOutcome[] = [
    { kind: 'saved', filename: 'n.md' }, { kind: 'unchanged', filename: 'n.md' }, { kind: 'cancelled' },
    { kind: 'denied', copy: null }, { kind: 'denied', copy }, { kind: 'unavailable', copy: null }, { kind: 'unavailable', copy },
    { kind: 'copy-made', filename: 'n.md' }, { kind: 'vault-denied' }, ...reasons.map((reason): ExportOutcome => ({ kind: 'refused', reason })),
  ];
  it.each(outcomes.map(outcome => [JSON.stringify(outcome).slice(0, 60), outcome] as const))('is safe for %s', (_label, outcome) => {
    const { text, success } = exportOutcomeMessage(outcome);
    expect(text.length).toBeGreaterThan(0);
    expect(success).toBe(['saved', 'unchanged', 'copy-made'].includes(outcome.kind));
    if (!success) expect(text).not.toContain('Saved');
    expect(text).not.toMatch(/[\\/]/);
    expect(text).not.toContain('minima-');
    expect(text).not.toContain('secret text');
    // The brand is lowercase, also at the start of a sentence (bible §3).
    expect(text).not.toMatch(/Minima/);
  });
  it('names the brand in lowercase when it is not allowed to write', () => {
    expect(exportOutcomeMessage({ kind: 'denied', copy: null }).text).toBe('minima is not allowed to access that file.');
  });
  it('counts what an updated map changed, leaving out the zeros', () => {
    const text = (changes: object) => exportOutcomeMessage({ kind: 'map-updated', changes: { added: 0, updated: 0, kept: 0, removed: 0, ...changes } }).text;
    expect(text({ added: 3, kept: 1 })).toBe('Map updated · 3 added · 1 kept as you edited it');
    expect(text({ updated: 2, removed: 1 })).toBe('Map updated · 2 updated · 1 removed');
    expect(text({ kept: 1 })).toBe('Map already up to date · 1 kept as you edited it');
  });
  it('gives distinct text for each refusal reason', () => {
    const texts = reasons.map(reason => exportOutcomeMessage({ kind: 'refused', reason }).text);
    expect(new Set(texts).size).toBe(reasons.length);
  });
});
