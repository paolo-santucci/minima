// SPDX-License-Identifier: MPL-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookMetadata, Highlight } from './model';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

const { exportToVault } = await import('./vault-export');
const { mergeNote } = await import('./obsidian-note');
const { draftNote, entryDetails } = await import('./new-note');
const { DEFAULT_SETTINGS } = await import('./settings');

const book: BookMetadata = { id: 'a'.repeat(64), title: 'Book', author: 'Author', filename: 'book.epub' };
const h: Highlight = { id: 'one', cfi: 'epubcfi(/6/2)', section: 0, chapter: 'Chapter 1', offset: 1, text: 'Quote', note: '', createdAt: '2026-01-01' };
const draft = (highlights = [h]) => draftNote(book, highlights, DEFAULT_SETTINGS, entryDetails(book), new Date(2026, 0, 2));
const cover = async () => new Blob([new Uint8Array([1, 2, 3])]);

function route(handlers: Record<string, (args: any) => unknown>) {
  invoke.mockImplementation(async (command: string, args: unknown) => {
    const handler = handlers[command];
    if (!handler) throw new Error('unexpected command ' + command);
    return handler(args);
  });
}
const commands = () => invoke.mock.calls.map(call => call[0]);
const argsOf = (command: string) => invoke.mock.calls.find(call => call[0] === command)?.[1];
const reject = (code: string) => () => { throw { code }; };
const missing = () => ({ status: 'missing' });

async function existing(): Promise<string> {
  return (await mergeNote(draft(), null)).content;
}

beforeEach(() => { invoke.mockReset(); });

describe('exportToVault', () => {
  it('creates a note that points to its cover', async () => {
    route({ find_vault_note: missing, write_vault_cover: () => 'Covers/Book - Author.jpg', create_vault_note: () => 'Book - Author (2).md' });
    expect(await exportToVault(draft(), cover)).toEqual({ kind: 'saved', filename: 'Book - Author (2).md' });
    expect(argsOf('find_vault_note')).toEqual({ kind: 'note', bookId: book.id });
    expect(argsOf('write_vault_cover')).toEqual({ cover: { kind: 'note', stem: 'Book - Author', encoded: 'AQID' } });
    const { note } = argsOf('create_vault_note');
    expect(note).toMatchObject({ kind: 'note', bookId: book.id, stem: 'Book - Author' });
    expect(note.content).toContain('cover: "Covers/Book - Author.jpg"');
    expect(note.content).toContain('> Quote');
  });

  it('writes no cover when none is wanted, declared, small enough or of a known format', async () => {
    const big = async () => new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]);
    for (const source of [null, async () => null, big, async () => { throw new Error('broken'); }]) {
      invoke.mockClear();
      route({ find_vault_note: missing, create_vault_note: () => 'n.md' });
      expect((await exportToVault(draft(), source)).kind).toBe('saved');
      expect(argsOf('create_vault_note').note.content).toContain('cover: ""');
    }
    route({ find_vault_note: missing, write_vault_cover: reject('invalid-selection'), create_vault_note: () => 'n.md' });
    expect((await exportToVault(draft(), cover)).kind).toBe('saved');
  });

  it('updates the note it finds through the guarded write', async () => {
    const content = await existing();
    route({ find_vault_note: () => ({ status: 'found', token: 't', content, filename: 'Mine.md' }), write_obsidian_note: () => null });
    expect(await exportToVault(draft([h, { ...h, id: 'two', text: 'Second' }]), null)).toEqual({ kind: 'saved', filename: 'Mine.md' });
    expect(argsOf('write_obsidian_note')).toMatchObject({ token: 't' });
    expect(argsOf('write_obsidian_note').content).toContain('Second');
  });

  it('leaves an unchanged note alone', async () => {
    const content = await existing();
    route({ find_vault_note: () => ({ status: 'found', token: 't', content, filename: 'Mine.md' }) });
    expect(await exportToVault(draft(), null)).toEqual({ kind: 'unchanged', filename: 'Mine.md' });
  });

  it('refuses two notes, or an edited one, before anything is written', async () => {
    route({ find_vault_note: () => ({ status: 'ambiguous' }) });
    expect(await exportToVault(draft(), cover)).toEqual({ kind: 'refused', reason: 'ambiguous-note' });
    const content = (await existing()).replace('Quote', 'Edited');
    route({ find_vault_note: () => ({ status: 'found', token: 't', content, filename: 'Mine.md' }) });
    expect(await exportToVault(draft(), cover)).toEqual({ kind: 'refused', reason: 'managed-region-edited' });
    expect(commands()).toEqual(['find_vault_note', 'find_vault_note']);
  });

  it('asks for the vault again when it is denied, and never writes elsewhere', async () => {
    const found = { status: 'found', token: 't', content: await existing(), filename: 'Mine.md' };
    route({ find_vault_note: () => found, write_obsidian_note: reject('denied') });
    expect(await exportToVault(draft([h, { ...h, id: 'two', text: 'Second' }]), null)).toEqual({ kind: 'vault-denied' });
    const denials: Parameters<typeof route>[0][] = [
      { find_vault_note: reject('denied') },
      { find_vault_note: missing, write_vault_cover: reject('denied') },
      { find_vault_note: missing, write_vault_cover: () => 'c.jpg', create_vault_note: reject('denied') },
    ];
    for (const handlers of denials) {
      route(handlers);
      expect(await exportToVault(draft(), cover)).toEqual({ kind: 'vault-denied' });
    }
    expect(commands()).not.toContain('choose_obsidian_note');
  });

  it('rejects an unexpected failure without its text', async () => {
    route({ find_vault_note: () => { throw { code: 'io', message: '/home/secret' }; } });
    const failure = await exportToVault(draft(), null).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain('secret');
  });
});
