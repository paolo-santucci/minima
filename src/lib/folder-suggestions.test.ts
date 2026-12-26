// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { rememberFolders, suggestFolders } from './folder-suggestions';

const TREE: Record<string, string[]> = {
  '': ['Reading', 'Attachments', 'My reading'],
  Reading: ['Notes', 'Covers'],
  'Reading/Notes': [],
};
const list = async (folder: string) => TREE[folder] ?? [];

describe('suggestFolders', () => {
  it('offers the top level of the vault for an empty field, in order', async () => {
    expect(await suggestFolders('', list)).toEqual(['Attachments', 'My reading', 'Reading']);
  });

  it('puts the names that begin with the text first, whatever the case', async () => {
    expect(await suggestFolders('read', list)).toEqual(['Reading', 'My reading']);
  });

  it('continues inside a folder, after a slash or once it is typed in full', async () => {
    const inside = ['Reading/Covers', 'Reading/Notes'];
    expect(await suggestFolders('Reading/', list)).toEqual(inside);
    expect(await suggestFolders('reading', list)).toEqual(inside);
    expect(await suggestFolders('Reading/n', list)).toEqual(['Reading/Notes']);
  });

  it('offers nothing for a new folder or one with no folders inside', async () => {
    expect(await suggestFolders('New', list)).toEqual([]);
    expect(await suggestFolders('Reading/Notes', list)).toEqual([]);
  });
});

describe('rememberFolders', () => {
  it('asks once for each folder', async () => {
    const asked = vi.fn(list);
    const remembered = rememberFolders(asked);
    await remembered('Reading');
    expect(await remembered('Reading')).toEqual(['Notes', 'Covers']);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('offers nothing when the vault cannot be read', async () => {
    expect(await rememberFolders(() => Promise.reject({ code: 'denied' }))('')).toEqual([]);
  });
});
