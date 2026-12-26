// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { sectionToSetUp } from './export-setup';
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
      expect(sectionToSetUp(destination, { ...vault, name: null, reachable: false }, canvasFolder)).toBe('obsidian');
      expect(sectionToSetUp(destination, { ...vault, reachable: false }, canvasFolder)).toBe('obsidian');
    }
  });
});
