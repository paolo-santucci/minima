/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect } from '@playwright/test';

/**
 * A form field shows one line around it (bible §5): the focus ring covers the field's own edge, and the
 * platform's native frame is not painted behind a combo box, as WebKitGTK does.
 */
test('a focused form field shows one line, and a combo box has no native frame', async ({ page }) => {
  await page.goto('/');
  const styles = await page.evaluate(() => {
    const host = document.querySelector('main')!;
    return ['textarea', 'select', 'input'].map(tag => {
      const field = host.appendChild(document.createElement(tag));
      field.focus();
      const { outlineStyle, outlineWidth, outlineOffset, borderTopWidth, appearance } = getComputedStyle(field);
      field.remove();
      return { tag, outlineStyle, outlineWidth, outlineOffset, borderTopWidth, native: tag === 'select' && appearance !== 'none' };
    });
  });
  // A 2 px ring drawn 1 px inwards starts at the inner side of the 1 px edge: together they are one line.
  for (const tag of ['textarea', 'select', 'input']) {
    expect(styles).toContainEqual({ tag, outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '-1px', borderTopWidth: '1px', native: false });
  }
});
