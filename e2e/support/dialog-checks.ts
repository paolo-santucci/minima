/* SPDX-License-Identifier: MPL-2.0 */
import type { Locator } from '@playwright/test';

/** One named finding, so a failure says which element broke which rule. */
export type Finding = { element: string; rule: string };

/**
 * Structural accessibility rules over the visible content of one surface, evaluated in the page (the repository
 * has no axe-core dependency): accessible names on controls and dialogs, no duplicate ids. Empty when it passes.
 */
export async function structuralViolations(surface: Locator): Promise<Finding[]> {
  return surface.evaluate(root => {
    const found: { element: string; rule: string }[] = [];
    const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
    const describe = (el: Element) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '');
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && !el.closest('[hidden]') && getComputedStyle(el).visibility !== 'hidden';
    };
    const nameOf = (el: Element) => {
      const by = el.getAttribute('aria-labelledby');
      if (by) return clean(by.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' '));
      const labels = (el as HTMLInputElement).labels;
      return clean(el.getAttribute('aria-label') ?? (labels && labels.length ? Array.from(labels).map(l => l.textContent).join(' ') : el.textContent));
    };
    const scope = [root, ...Array.from(root.querySelectorAll('*'))];
    for (const el of scope.filter(visible)) {
      if (el.matches('button, a[href], select, input:not([type=hidden]), textarea, [role=button]') && !nameOf(el)) {
        found.push({ element: describe(el), rule: 'interactive element without an accessible name' });
      }
      if (el.matches('dialog, [role=dialog]') && !nameOf(el)) found.push({ element: describe(el), rule: 'dialog without an accessible name' });
    }
    const ids = scope.map(el => el.id).filter(Boolean);
    for (const id of new Set(ids.filter((id, n) => ids.indexOf(id) !== n))) found.push({ element: '#' + id, rule: 'duplicate id' });
    return found;
  });
}

/** The controls of one surface whose touch target is smaller than `minimum` px; a radio is operated through its label. */
export async function undersizedControls(surface: Locator, minimum = 48): Promise<Finding[]> {
  return surface.evaluate((root, min) => {
    const out: { element: string; rule: string }[] = [];
    for (const el of Array.from(root.querySelectorAll('button, a[href], select, textarea, input:not([type=hidden])'))) {
      const target = el.matches('input[type=checkbox], input[type=radio]') ? el.closest('label') ?? el : el;
      const box = target.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || el.closest('[hidden]')) continue;
      if (box.width < min - 0.5 || box.height < min - 0.5) {
        out.push({ element: el.tagName.toLowerCase() + ' "' + (el.textContent ?? '').trim() + '"', rule: Math.round(box.width) + ' x ' + Math.round(box.height) });
      }
    }
    return out;
  }, minimum);
}

/** Every colour and shadow painted inside one surface, for the E-ink rule of black, white and no shadow. */
export async function paintedBy(surface: Locator): Promise<{ colours: string[]; shadows: string[] }> {
  return surface.evaluate(root => {
    const colours = new Set<string>();
    const shadows = new Set<string>();
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      const style = getComputedStyle(el);
      for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.outlineColor]) colours.add(value);
      if (style.boxShadow !== 'none') shadows.add(style.boxShadow);
    }
    return { colours: [...colours], shadows: [...shadows] };
  });
}

/** The black and white E-ink paints, with the transparent one. */
export const EINK_PAINTS = ['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'];

/** What breaks when text is doubled in one surface: clipped or overflowing lines and a sideways scroll. */
export async function textLayout(surface: Locator): Promise<{ clipped: string[]; outside: string[]; pageOverflow: boolean }> {
  return surface.evaluate(root => {
    const box = root.getBoundingClientRect();
    const items = Array.from(root.querySelectorAll('h2, p, summary, span, small, button, label, blockquote'));
    const label = (el: Element) => el.tagName.toLowerCase() + ' "' + (el.textContent ?? '').trim().slice(0, 40) + '"';
    return {
      clipped: items.filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible').map(label),
      outside: items.filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && (rect.left < box.left - 0.5 || rect.right > box.right + 0.5);
      }).map(label),
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
}
