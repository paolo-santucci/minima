// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { followInputModality, noteKey } from './input-modality';

function page() {
  const ownerDocument = new EventTarget();
  const root = { dataset: {}, ownerDocument } as unknown as HTMLElement;
  followInputModality(root);
  const press = (key: string) => ownerDocument.dispatchEvent(Object.assign(new Event('keydown'), { key }));
  return { root, press, point: () => ownerDocument.dispatchEvent(new Event('pointerdown')) };
}

describe('input modality', () => {
  it('claims nothing before the first input, so an early focus keeps its ring', () => {
    expect(page().root.dataset.input).toBeUndefined();
  });

  it('follows the last pointer or key', () => {
    const { root, press, point } = page();
    point();
    expect(root.dataset.input).toBe('pointer');
    press('Tab');
    expect(root.dataset.input).toBe('keyboard');
    point();
    expect(root.dataset.input).toBe('pointer');
  });

  it('ignores a modifier held for a click', () => {
    const { root, press, point } = page();
    point();
    for (const key of ['Shift', 'Control', 'Alt', 'Meta']) press(key);
    expect(root.dataset.input).toBe('pointer');
  });

  it('takes the keys of the publication frame', () => {
    const { root, point } = page();
    point();
    noteKey(root, 'Tab');
    expect(root.dataset.input).toBe('keyboard');
  });
});
