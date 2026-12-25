// SPDX-License-Identifier: MPL-2.0
/**
 * Whether the reader last used a pointer or the keyboard, kept as `data-input` on the root.
 * minima moves the focus itself when a layer opens or closes, and WebKit then matches
 * `:focus-visible` even after a tap, so the stylesheet needs this to keep the focus ring for
 * keyboard users (bible §9.3). The focus itself is never changed.
 */
type InputModality = 'pointer' | 'keyboard';

/** Held on the way to a click or a shortcut; alone they do not move the focus. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

function setModality(root: HTMLElement, modality: InputModality): void {
  root.dataset.input = modality;
}

/** A key pressed where the root's listeners do not hear it: inside the publication frame. */
export function noteKey(root: HTMLElement, key: string): void {
  if (!MODIFIERS.has(key)) setModality(root, 'keyboard');
}

/** Follows the document of `root` for as long as it lives; capturing, so no handler can hide an event. */
export function followInputModality(root: HTMLElement): void {
  const { ownerDocument } = root;
  ownerDocument.addEventListener('pointerdown', () => setModality(root, 'pointer'), true);
  ownerDocument.addEventListener('keydown', event => noteKey(root, event.key), true);
}
