// SPDX-License-Identifier: MPL-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const downloads: [string, string][] = [];
let native = true;
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args), isTauri: () => native }));
vi.mock('./export', () => ({ downloadNote: (content: string, name: string) => { downloads.push([content, name]); } }));
const { exportQuote } = await import('./quote-export');

const quote = { stem: 'Emma - 2026-01-02', content: 'Seldom\n' };
const vault = (name: string | null) => () => ({ supported: true, name, reachable: name !== null, folderPicker: false });
const reject = (code: string) => () => { throw { code, message: '/home/secret' }; };
function route(handlers: Record<string, (args: any) => unknown>) {
  invoke.mockImplementation(async (command: string, args: unknown) => {
    if (!handlers[command]) throw new Error('unexpected command ' + command);
    return handlers[command](args);
  });
}
const argsOf = (command: string) => invoke.mock.calls.find(call => call[0] === command)?.[1];
const available = () => true;

beforeEach(() => { invoke.mockReset(); downloads.length = 0; native = true; });

describe('exportQuote', () => {
  it('creates the note in the vault without a dialog', async () => {
    route({ read_vault: vault('Reading'), create_vault_quote: () => 'x.md' });
    expect(await exportQuote(quote, 'dialog')).toEqual({ kind: 'quote-saved' });
    expect(argsOf('create_vault_quote')).toEqual({ quote });
  });

  it('asks for the vault again when it is gone, and writes nowhere else', async () => {
    route({ read_vault: vault('Reading'), create_vault_quote: reject('denied') });
    expect(await exportQuote(quote, 'dialog')).toEqual({ kind: 'vault-denied' });
  });

  it('asks where to save without a vault', async () => {
    const selection = { token: 't', content: null, filename: 'Mine.md' };
    route({ read_vault: vault(null), supports_obsidian_file_export: available, choose_obsidian_note: () => selection, write_obsidian_note: () => null });
    expect(await exportQuote(quote, 'dialog')).toEqual({ kind: 'quote-saved' });
    expect(argsOf('choose_obsidian_note')).toEqual({ filename: 'Emma - 2026-01-02.md' });
    expect(argsOf('write_obsidian_note')).toEqual({ token: 't', content: quote.content });
  });

  it('never replaces a file chosen in the dialog, even an empty one', async () => {
    for (const content of ['mine', '']) {
      route({ read_vault: vault(null), supports_obsidian_file_export: available, choose_obsidian_note: () => ({ token: 't', content, filename: 'Mine.md' }) });
      expect(await exportQuote(quote, 'dialog')).toEqual({ kind: 'refused', reason: 'file-exists' });
    }
  });

  it('reports a cancelled dialog and a refused write, which keeps a copy to download', async () => {
    route({ read_vault: vault(null), supports_obsidian_file_export: available, choose_obsidian_note: () => null });
    expect(await exportQuote(quote, 'dialog')).toBeNull();
    route({ read_vault: vault(null), supports_obsidian_file_export: available, choose_obsidian_note: () => ({ token: 't', content: null, filename: 'Mine.md' }), write_obsidian_note: reject('denied') });
    expect(await exportQuote(quote, 'dialog')).toEqual({ kind: 'denied', copy: { filename: 'Mine.md', content: quote.content } });
  });

  it('downloads the note in the browser preview', async () => {
    native = false;
    expect(await exportQuote(quote, 'download')).toEqual({ kind: 'copy-made', filename: 'Emma - 2026-01-02.md' });
    expect(downloads).toEqual([[quote.content, 'Emma - 2026-01-02.md']]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('opens the share sheet on mobile, whatever vault is granted', async () => {
    route({ share_note: () => null });
    expect(await exportQuote(quote, 'share')).toBeNull();
    expect(argsOf('share_note')).toEqual({ note: quote });
    route({ share_note: reject('too-large') });
    expect(await exportQuote(quote, 'share')).toEqual({ kind: 'refused', reason: 'too-large' });
  });

  it('rejects an unexpected failure without its details', async () => {
    route({ read_vault: vault('Reading'), create_vault_quote: reject('io') });
    await expect(exportQuote(quote, 'dialog')).rejects.not.toThrow(/secret/);
  });
});
