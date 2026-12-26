/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The edges the Android system bars and the display cutout cover. The WebView can leave the bars out
 * of `env(safe-area-inset-*)`, so the shell's `ShellInsets.kt` reports them, when asked and at each
 * change. `style.css` reads them through `--inset-*`, next to the values of `env()`.
 */

/** Both names are the contract with `src-tauri/mobile/kotlin/ShellInsets.kt`. */
const BRIDGE = 'MinimaInsets';
const EVENT = 'minima-insets';
const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** CSS pixels. */
type Insets = Record<typeof SIDES[number], number>;

function isInsets(value: unknown): value is Insets {
  if (!value || typeof value !== 'object') return false;
  return SIDES.every(side => {
    const length: unknown = (value as Partial<Insets>)[side];
    return typeof length === 'number' && Number.isFinite(length) && length >= 0;
  });
}

/** Keeps the custom properties of `root` up to date. Does nothing where the shell reports no insets. */
export function followShellInsets(target: EventTarget, root: { style: Pick<CSSStyleDeclaration, 'setProperty'> }): void {
  const bridge = (target as { [BRIDGE]?: { request(): void } })[BRIDGE];
  if (!bridge) return;
  target.addEventListener(EVENT, event => {
    const insets: unknown = (event as CustomEvent).detail;
    if (!isInsets(insets)) return;
    for (const side of SIDES) root.style.setProperty('--shell-inset-' + side, insets[side] + 'px');
  });
  // Called on the bridge: an Android interface method refuses any other receiver.
  bridge.request();
}
