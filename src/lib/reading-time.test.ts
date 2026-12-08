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
