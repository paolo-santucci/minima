/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import { describe, expect, it } from 'vitest';
import { remainingMinutes } from './reading-time';
describe('remainingMinutes', () => {
  it('uses the default speed', () => expect(remainingMinutes(1800)).toBe(8));
  it('supports a custom speed', () => expect(remainingMinutes(1800, 300)).toBe(6));
  it('rounds up', () => expect(remainingMinutes(1)).toBe(1));
  it('handles completion', () => expect(remainingMinutes(0)).toBe(0));
  it('rejects invalid input', () => {
    expect(() => remainingMinutes(-1)).toThrow(RangeError);
    expect(() => remainingMinutes(100, 0)).toThrow(RangeError);
  });
});
