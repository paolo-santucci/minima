/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The Android volume keys as page keys (bible §6.5 item 9, §9.3). The WebView never hands them to the
 * page, so the shell's `VolumeKeys.kt` takes them from the activity while it is asked to and
 * reports each press as a window event. Taking them stops them from changing the volume, so the
 * application holds them only while a press can turn something.
 */
export type VolumeKey = 'up' | 'down';

export interface VolumeKeyPort {
  /** Whether presses come here instead of changing the volume. */
  capture(on: boolean): void;
  /** Calls `handler` for each press until the returned function is called. */
  listen(handler: (key: VolumeKey) => void): () => void;
}

/** Both names are the contract with `src-tauri/mobile/VolumeKeys.kt`. */
const BRIDGE = 'MinimaVolumeKeys';
const EVENT = 'minima-volume-key';

/** The shell's volume keys, or null where it has none to give (Linux, iOS and the browser preview). */
export function shellVolumeKeys(target: EventTarget): VolumeKeyPort | null {
  const bridge = (target as { [BRIDGE]?: { capture(on: boolean): void } })[BRIDGE];
  if (!bridge) return null;
  return {
    // Called on the bridge: an Android interface method refuses any other receiver.
    capture: on => bridge.capture(on),
    listen(handler) {
      const listener = (event: Event) => {
        const key: unknown = (event as CustomEvent).detail;
        if (key === 'up' || key === 'down') handler(key);
      };
      target.addEventListener(EVENT, listener);
      return () => target.removeEventListener(EVENT, listener);
    },
  };
}

/** Holds the keys until the returned function gives them back to the volume. */
export function followVolumeKeys(port: VolumeKeyPort, handler: (key: VolumeKey) => void): () => void {
  const stop = port.listen(handler);
  port.capture(true);
  return () => { port.capture(false); stop(); };
}
