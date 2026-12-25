// SPDX-License-Identifier: MPL-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => true }));

const { exportMap } = await import('./map-export');
const { exportOutcomeMessage } = await import('./obsidian-export');
import type { MapDraft } from './map-export';

const ID = 'a'.repeat(64);
const highlight = (id: string) => ({ id, cfi: 'x', section: 0, chapter: 'One', offset: 0, text: 'Passage', note: '', createdAt: '2026-12-25' });
const draft = (...ids: string[]): MapDraft => ({
  book: { id: ID, title: 'Emma', author: 'Jane Austen', filename: 'e.epub' }, author: 'Jane Austen', highlights: ids.map(highlight),
  toc: [{ label: 'One', href: 'one' }], sections: new Map(), stem: 'Emma - Map', coverStem: 'Emma - Jane Austen',
});
const cover = async () => new Blob([new Uint8Array([1])]);
function route(handlers: Record<string, (args: any) => unknown>) {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: unknown) => {
    if (command === 'supports_obsidian_file_export') return true;
    if (!handlers[command]) throw new Error('unexpected command ' + command);
    return handlers[command](args);
  });
}
const argsOf = (command: string) => invoke.mock.calls.find(call => call[0] === command)?.[1];
const reject = (code: string) => () => { throw { code }; };
const missing = () => ({ status: 'missing' });
const found = (content: string) => () => ({ status: 'found', token: 't', filename: 'Emma - Map.canvas', content });

async function exported(...ids: string[]): Promise<string> {
  route({ find_vault_note: missing, create_vault_note: () => 'Emma - Map.canvas' });
  await exportMap(draft(...ids), null);
  return argsOf('create_vault_note').note.content;
}
beforeEach(() => { invoke.mockReset(); });

describe('exportMap', () => {
  it('creates the canvas, with the cover under the note’s name', async () => {
    route({ find_vault_note: missing, write_vault_cover: () => 'Covers/Emma - Jane Austen.jpg', create_vault_note: () => 'Emma - Map (2).canvas' });
    expect(await exportMap(draft('a'), cover)).toEqual({ kind: 'map-saved' });
    expect(argsOf('find_vault_note')).toEqual({ kind: 'canvas', bookId: ID });
    expect(argsOf('write_vault_cover').cover).toMatchObject({ kind: 'canvas', stem: 'Emma - Jane Austen' });
    expect(argsOf('create_vault_note').note).toMatchObject({ kind: 'canvas', bookId: ID, stem: 'Emma - Map' });
    expect(JSON.parse(argsOf('create_vault_note').note.content).nodes[0].text).toContain('![[Covers/Emma - Jane Austen.jpg]]');
  });

  it('updates the canvas it finds through the guarded write, and only when it changed', async () => {
    const content = await exported('a');
    route({ find_vault_note: found(content), write_obsidian_note: () => null });
    const outcome = await exportMap(draft('a', 'b'), null);
    expect(exportOutcomeMessage(outcome)).toEqual({ text: 'Map updated · 1 added', success: true });
    expect(argsOf('write_obsidian_note').token).toBe('t');
    route({ find_vault_note: found(content) });
    expect(exportOutcomeMessage(await exportMap(draft('a'), null)).text).toBe('Map already up to date');
  });

  it('writes nothing, not even a cover, when it refuses', async () => {
    for (const [lookup, reason] of [
      [found('not json'), 'invalid-map'], [() => ({ status: 'ambiguous' }), 'ambiguous-map'],
      [reject('invalid-encoding'), 'invalid-map'], [reject('too-large'), 'map-too-large'],
    ] as const) {
      route({ find_vault_note: lookup });
      expect(await exportMap(draft('a'), cover)).toEqual({ kind: 'refused', reason });
    }
  });

  it('reports a map that changed meanwhile and a vault that is gone', async () => {
    const content = await exported('a');
    route({ find_vault_note: found(content), write_obsidian_note: reject('changed') });
    expect(await exportMap(draft('b'), null)).toEqual({ kind: 'refused', reason: 'map-changed' });
    route({ find_vault_note: found(content), write_obsidian_note: reject('denied') });
    expect(await exportMap(draft('b'), null)).toEqual({ kind: 'vault-denied' });
    route({ find_vault_note: reject('denied') });
    expect(await exportMap(draft('b'), null)).toEqual({ kind: 'vault-denied' });
    route({ find_vault_note: reject('io') });
    await expect(exportMap(draft('b'), null)).rejects.toThrow('file system error');
  });
});
