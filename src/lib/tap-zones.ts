// SPDX-License-Identifier: MPL-2.0
/**
 * Where a tap on the page goes (bible §9.1, UX-011, UX-012). Zones are
 * fractions of the visible page. The result is a physical side, because the
 * paginator's goLeft and goRight already follow the reading direction.
 */
export type TapPreset = 'edges' | 'forward';
export type TapAction = 'left' | 'right' | 'controls';

/** The leading and trailing edge bands; a baseline to tune on physical devices (UX-012). */
const EDGE = 0.18;
/** With Forward anywhere, the controls open from a band across the top. */
const TOP_BAND = 0.15;

/**
 * @param x horizontal position on the visible page, 0 at the left edge, 1 at the right
 * @param y vertical position, 0 at the top, 1 at the bottom
 * @param rtl whether the publication reads right to left, which mirrors leading and trailing
 */
export function tapAction(x: number, y: number, preset: TapPreset, rtl: boolean): TapAction {
  const back: TapAction = rtl ? 'right' : 'left';
  const forward: TapAction = rtl ? 'left' : 'right';
  const leading = rtl ? x > 1 - EDGE : x < EDGE;
  if (preset === 'forward') {
    if (y < TOP_BAND) return 'controls';
    return leading ? back : forward;
  }
  if (leading) return back;
  const trailing = rtl ? x < EDGE : x > 1 - EDGE;
  return trailing ? forward : 'controls';
}

export const normalizeTapPreset = (value: unknown): TapPreset => value === 'forward' ? 'forward' : 'edges';
