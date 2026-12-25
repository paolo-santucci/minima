// SPDX-License-Identifier: MPL-2.0
/**
 * The gestures that ask for the actions of an item whose tap does something else (bible §6.3,
 * §6.6): a long press, the context menu, the menu key and Shift+F10. Spread `handlers` on the
 * item's button and ask `click()` whether a click is a tap.
 */

/** How long a press must hold. */
const LONG_PRESS_MS = 500;
/** Movement, in CSS px, past which a press is a scroll or a drag and no longer a long press. */
const MOVE_SLOP = 10;

type Gesture<E extends Event> = E & { currentTarget: HTMLElement };

export class PressActions {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private start = { x: 0, y: 0 };
  /** A primary press is down; a context-menu event during it comes from that press, not from the keyboard. */
  private pressed = false;
  /** Set when the press asked for the actions, so its release does not also act as a tap. */
  private longPressed = false;

  /** `ask` may be called more than once for one request, so its answer must be idempotent. */
  constructor(private readonly ask: (trigger: HTMLElement) => void) {}

  readonly handlers = {
    onpointerdown: (event: Gesture<PointerEvent>) => {
      if (event.button !== 0) return;
      // A release swallowed by the sheet must not carry over to this gesture.
      this.longPressed = false;
      this.pressed = true;
      this.start = { x: event.clientX, y: event.clientY };
      const trigger = event.currentTarget;
      this.cancel();
      this.timer = setTimeout(() => { this.longPressed = true; this.ask(trigger); }, LONG_PRESS_MS);
    },
    onpointermove: (event: PointerEvent) => {
      if (Math.hypot(event.clientX - this.start.x, event.clientY - this.start.y) > MOVE_SLOP) this.cancel();
    },
    onpointerup: () => this.end(),
    onpointerleave: () => this.end(),
    onpointercancel: () => this.end(),
    oncontextmenu: (event: Gesture<MouseEvent>) => {
      event.preventDefault();
      this.cancel();
      // On touch the long press raises this event too; its release must still do nothing.
      this.longPressed = this.pressed;
      this.ask(event.currentTarget);
    },
    /** The menu key and Shift+F10, which not every platform turns into a context-menu event. */
    onkeydown: (event: Gesture<KeyboardEvent>) => {
      this.longPressed = false;
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      this.ask(event.currentTarget);
    },
  };

  /** Whether this click is a tap; false once for the release of a long press. */
  click(): boolean {
    const tapped = !this.longPressed;
    this.longPressed = false;
    return tapped;
  }

  /** Drops a press that is still waiting; the owner calls it on teardown. */
  cancel(): void { clearTimeout(this.timer); }

  private end(): void { this.pressed = false; this.cancel(); }
}
