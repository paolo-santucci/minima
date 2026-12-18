/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TYPOGRAPHY, normalizeTypography, readerCSS } from './typography';
describe('typography preferences', () => {
  it('defaults missing values and bounds invalid values', () => {
    expect(normalizeTypography(null)).toEqual(DEFAULT_TYPOGRAPHY);
    expect(normalizeTypography({font:'unknown',size:900,lineHeight:0,margin:NaN}))
      .toEqual({font:'serif',size:180,lineHeight:1.2,margin:24});
  });
  it('generates only whitelisted font and numeric CSS', () => {
    const css = readerCSS('night', {font:'sans',size:130,lineHeight:1.8,margin:32});
    expect(css).toContain('font-size: 130%');
    expect(css).toContain('system-ui, sans-serif');
    expect(css).toContain('line-height: 1.8');
    expect(css).toContain('#DDD5C4');
  });
  it('takes the ink of the chosen appearance', () => {
    expect(readerCSS('paper', DEFAULT_TYPOGRAPHY)).toContain('color: #23211D');
    expect(readerCSS('eink', DEFAULT_TYPOGRAPHY)).toContain('color: #000000');
  });
});
