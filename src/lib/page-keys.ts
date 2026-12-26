/* SPDX-License-Identifier: MPL-2.0 */
/**
 * What a key does on the page (bible §9.3). The result is a physical side, as in tap-zones,
 * because the paginator's goLeft and goRight already follow the reading direction. Escape is
 * not here: it closes the topmost layer, which only the application knows.
 */
export type KeyAction = 'left' | 'right' | 'up' | 'down' | 'controls';

export function keyAction(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
  rtl: boolean,
  /** In the Scroll layout ↑ and ↓ move the text by a few lines; in pages they do nothing. */
  scrolled = false,
): KeyAction | null {
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  const forward = rtl ? 'left' : 'right';
  const back = rtl ? 'right' : 'left';
  switch (event.key) {
    case 'ArrowLeft': return 'left';
    case 'ArrowRight': return 'right';
    case 'ArrowUp': return scrolled ? 'up' : null;
    case 'ArrowDown': return scrolled ? 'down' : null;
    case 'PageDown': return forward;
    case 'PageUp': return back;
    case ' ': return event.shiftKey ? back : forward;
    case 'Enter': return 'controls';
    default: return null;
  }
}
