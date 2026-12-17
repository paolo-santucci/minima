# WCAG 2.2

**Kind:** W3C Recommendation (W3C Document License), notes only · **Supports:** UX-013, UX-014, UX-016, bible §4 and §9

> W3C. *Web Content Accessibility Guidelines (WCAG) 2.2*. W3C Recommendation.
> [w3.org/TR/WCAG22](https://www.w3.org/TR/WCAG22/) ·
> [Understanding SC 1.4.8 Visual Presentation](https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation)

Verified 2026-12-17 against the Understanding page for 1.4.8. The other
criterion numbers below are the standard's own; their texts are not copied.

## Criteria that shape minima

| SC | Level | In our words | minima rule |
|---|---|---|---|
| 1.4.3 Contrast (Minimum) | AA | Text at least 4.5:1, large text 3:1. | All page and chrome text ≥ 4.5:1; body ink ≥ 7:1 (bible §4.1). |
| 1.4.6 Contrast (Enhanced) | AAA | 7:1 for text. | Met by body ink in all three appearances. |
| 1.4.11 Non-text Contrast | AA | Control boundaries and meaningful graphics 3:1. | Control borders use `ink-muted`; highlights add an underline. |
| 1.4.1 Use of Color | A | Colour is never the only signal. | Highlights: tint plus underline; e-ink underline only. |
| 1.4.8 Visual Presentation | AAA | A mechanism lets the reader choose colours, keep lines ≤ 80 characters, avoid justified text, use 1.5 spacing, resize to 200%. | Each is a setting: appearance, measure cap, ragged-right switch, line spacing, text scale. Justified default is allowed because the switch exists. |
| 1.4.12 Text Spacing | AA | Content survives larger line, paragraph, letter and word spacing. | Typography bounds never clip text or controls. |
| 2.3.3 Animation from Interactions | AAA | Motion triggered by interaction can be turned off. | `prefers-reduced-motion` and E-ink remove all motion. |
| 2.4.7 / 2.4.13 Focus Visible / Appearance | AA / AAA | Keyboard focus is visible and strong enough. | 2 px focus ring, ≥ 3:1 against its background. |
| 2.5.8 Target Size (Minimum) | AA | Targets at least 24 × 24 CSS px. | We adopted 48 × 48 (UX-014). |

## Notes on 1.4.8

The Understanding page explains the justified-text rule: uneven spaces and
"rivers" make text hard or impossible to read for some people with cognitive
disabilities. A mechanism to change it is enough to conform, and it may come
from the user agent. minima provides it in the appearance panel; keep it on
the first level of "More", never deeper.
