// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { canOpenExport, sectionToSetUp } from './export-setup';
import type { VaultState } from './vault';

const vault: VaultState = { supported: true, name: 'Reading', reachable: true, folderPicker: true };

describe('what an export still needs', () => {
  it('lets the note go to the vault whatever the canvas folder is', () => {
    expect(sectionToSetUp('vault', vault, '')).toBeNull();
    expect(sectionToSetUp('vault', vault, 'Maps')).toBeNull();
  });

  it('asks for the canvas folder of a map only', () => {
    expect(sectionToSetUp('map', vault, '')).toBe('map');
    expect(sectionToSetUp('map', vault, 'Maps')).toBeNull();
  });

  it.each(['vault', 'map'] as const)('asks for the vault first when %s has none, or one that is gone', destination => {
    for (const canvasFolder of ['', 'Maps']) {
      expect(sectionToSetUp(destination, { ...vault, name: null, reachable: false }, canvasFolder)).toBe('vault');
      expect(sectionToSetUp(destination, { ...vault, reachable: false }, canvasFolder)).toBe('vault');
    }
  });
});

describe('which export menus open', () => {
  const none: VaultState = { supported: true, name: null, reachable: false, folderPicker: false };
  const kinds = ['note', 'map', 'quote'] as const;

  it('keeps every menu that writes to the vault closed until one is chosen', () => {
    for (const kind of kinds) {
      expect(canOpenExport(kind, none, false)).toBe(false);
      expect(canOpenExport(kind, vault, false)).toBe(true);
    }
  });

  it('opens the quotes without a vault where they are shared, and only them', () => {
    expect(kinds.filter(kind => canOpenExport(kind, none, true))).toEqual(['quote']);
  });

  it('keeps the menus of a vault that is gone: it was chosen, and is chosen again above them', () => {
    expect(kinds.every(kind => canOpenExport(kind, { ...vault, reachable: false }, false))).toBe(true);
  });

  it('opens every menu where no vault can be granted, because the templates still apply', () => {
    expect(kinds.every(kind => canOpenExport(kind, { ...none, supported: false }, false))).toBe(true);
  });
});
