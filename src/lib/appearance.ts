/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The reading appearances of the UI design bible (§4.1, §5): Paper, Night and
 * E-ink. The chrome takes its colours from the active appearance, so this module
 * is the one source of colour for both the reader CSS and the app's custom
 * properties. The preference is device-local (DAT-004) and never synchronized.
 */
export const APPEARANCES = ['paper', 'night', 'eink'] as const;
export type AppearanceName = typeof APPEARANCES[number];

/** Colours of one appearance. Every value is `#RRGGBB`, so ratios can be computed. */
export interface PageTokens {
  sheet: string;
  ink: string;
  inkMuted: string;
  accent: string;
  /** Tint behind highlighted text; equal to `sheet` where the appearance has no tint. */
  highlight: string;
  highlightMark: string;
  /** Underline width of a highlight, in CSS px. */
  highlightWidth: number;
  rule: string;
  card: string;
  danger: string;
}

export const PAGE_TOKENS: Record<AppearanceName, PageTokens> = {
  paper: {
    sheet: '#FCFAF6', ink: '#23211D', inkMuted: '#5F5A50', accent: '#244A65', highlight: '#EEDDC4',
    highlightMark: '#8A5A1B', highlightWidth: 1, rule: '#E4DDCF', card: '#F3EFE6', danger: '#9E2F22',
  },
  night: {
    sheet: '#121821', ink: '#DDD5C4', inkMuted: '#A39B8B', accent: '#E1BC75', highlight: '#403C33',
    highlightMark: '#E1BC75', highlightWidth: 1, rule: '#2A323D', card: '#1B2330', danger: '#F0A08F',
  },
  eink: {
    sheet: '#FFFFFF', ink: '#000000', inkMuted: '#000000', accent: '#000000', highlight: '#FFFFFF',
    highlightMark: '#000000', highlightWidth: 2, rule: '#000000', card: '#FFFFFF', danger: '#000000',
  },
};

/** WCAG 2.x relative luminance of an sRGB `#RRGGBB` colour. */
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG 2.x contrast ratio of two `#RRGGBB` colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The fill of foliate's highlight overlay, which is drawn over the text: blended
 * with `darken` (Paper) or `lighten` (Night) at full opacity, it shows exactly
 * `page.highlight` on the sheet and leaves the ink as it is (bible §4.2). `null`
 * where the appearance has no tint (E-ink draws the underline alone).
 */
export function highlightFill(name: AppearanceName): string | null {
  const t = PAGE_TOKENS[name];
  return t.highlight === t.sheet ? null : t.highlight;
}

/**
 * The ink of the page and the chrome. With `moreContrast` (`prefers-contrast: more`,
 * bible §4.1) Paper's ink becomes pure black; Night and E-ink keep theirs.
 */
export function pageInk(name: AppearanceName, moreContrast = false): string {
  return moreContrast && name === 'paper' ? '#000000' : PAGE_TOKENS[name].ink;
}

/**
 * The custom properties the app's stylesheet reads (`var(--page-…)`). With
 * `moreContrast` (`prefers-contrast: more`, bible §4.1) muted ink becomes full
 * ink and Paper's ink becomes pure black.
 *
 * `--page-edge` is the border of a card or sheet: E-ink has no second paper tone,
 * so it draws a 1.5 px black edge (§5, §8.2); the other appearances draw none.
 * `--page-rule-width` is the width of separators, and `--icon-stroke` the line
 * icons' stroke (§5).
 */
export function cssVariables(name: AppearanceName, moreContrast = false): Record<string, string> {
  const t = PAGE_TOKENS[name];
  const ink = pageInk(name, moreContrast);
  const eink = name === 'eink';
  return {
    '--page-sheet': t.sheet, '--page-ink': ink, '--page-ink-muted': moreContrast ? ink : t.inkMuted, '--page-accent': t.accent,
    '--page-highlight': t.highlight, '--page-highlight-mark': t.highlightMark, '--page-rule': t.rule,
    '--page-card': t.card, '--page-danger': t.danger,
    '--page-edge': eink ? '1.5px solid ' + t.ink : 'none', '--page-rule-width': eink ? '1.5px' : '1px',
    '--icon-stroke': eink ? '1.9' : '1.5',
    // Native controls and scrollbars follow the appearance rather than the OS.
    'color-scheme': name === 'night' ? 'dark' : 'light',
    // Read by foliate's overlayer; see highlightFill.
    '--overlayer-highlight-opacity': '1', '--overlayer-highlight-blend-mode': name === 'night' ? 'lighten' : 'darken',
  };
}

/**
 * The reader's choice. With `followSystem` the OS scheme picks between Paper and
 * Night; E-ink is never followed, because no OS reports an e-paper panel.
 */
export interface AppearancePreference {
  appearance: AppearanceName;
  followSystem: boolean;
}

export const DEFAULT_APPEARANCE: AppearancePreference = { appearance: 'paper', followSystem: true };

export function normalizeAppearance(value: unknown): AppearancePreference {
  const v = value && typeof value === 'object' ? value as Partial<AppearancePreference> : {};
  const appearance = APPEARANCES.includes(v.appearance as AppearanceName)
    ? v.appearance as AppearanceName : DEFAULT_APPEARANCE.appearance;
  const followSystem = typeof v.followSystem === 'boolean' ? v.followSystem : DEFAULT_APPEARANCE.followSystem;
  return { appearance, followSystem: appearance === 'eink' ? false : followSystem };
}

/** The appearance to draw, given the OS's dark-scheme preference. */
export function resolveAppearance(preference: AppearancePreference, systemDark: boolean): AppearanceName {
  if (!preference.followSystem) return preference.appearance;
  return systemDark ? 'night' : 'paper';
}

/** Choosing an appearance by hand turns following the system off (bible §4.1). */
export function chooseAppearance(appearance: AppearanceName): AppearancePreference {
  return { appearance, followSystem: false };
}

export function setFollowSystem(preference: AppearancePreference, on: boolean): AppearancePreference {
  return { appearance: preference.appearance === 'eink' && on ? 'paper' : preference.appearance, followSystem: on };
}

const KEY = 'minima.appearance.v1';
export function loadAppearance(): AppearancePreference {
  try { return normalizeAppearance(JSON.parse(localStorage.getItem(KEY) ?? 'null')); }
  catch { return { ...DEFAULT_APPEARANCE }; }
}
export function saveAppearance(value: AppearancePreference): void {
  localStorage.setItem(KEY, JSON.stringify(normalizeAppearance(value)));
}
