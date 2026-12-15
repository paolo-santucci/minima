/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { LocatorResolution, LocatorValidator } from './sync/materialization-contract';
import { planResume, ResumeLocator, startLocator, type ResumePlan } from './reader-resume';

const BYTES = new ArrayBuffer(4);

function validatorReturning(resolution: LocatorResolution) {
  const resolveLocator = vi.fn(async () => resolution);
  const validator: LocatorValidator = { resolveLocator, destroy: vi.fn() };
  return { validator, resolveLocator };
}

describe('planResume', () => {
  it('plans the beginning without calling the validator when nothing is saved', async () => {
    const { validator, resolveLocator } = validatorReturning({ kind: 'resolved', cfi: 'x' });
    await expect(planResume(validator, BYTES, null)).resolves.toEqual({ kind: 'beginning' });
    expect(resolveLocator).not.toHaveBeenCalled();
  });

  it('plans the saved locator when the validator resolves it', async () => {
    const { validator, resolveLocator } = validatorReturning({ kind: 'resolved', cfi: 'epubcfi(/6/2)' });
    await expect(planResume(validator, BYTES, 'epubcfi(/6/2)')).resolves.toEqual({ kind: 'saved', cfi: 'epubcfi(/6/2)' });
    expect(resolveLocator).toHaveBeenCalledWith(BYTES, 'epubcfi(/6/2)');
  });

  it('keeps the original as unresolvable when the validator rejects it', async () => {
    const { validator } = validatorReturning({ kind: 'invalid' });
    await expect(planResume(validator, BYTES, 'old')).resolves.toEqual({ kind: 'fallback', original: 'old', reason: 'unresolvable' });
  });

  it('keeps the original as unverifiable when the validator is unavailable', async () => {
    const { validator } = validatorReturning({ kind: 'unavailable' });
    await expect(planResume(validator, BYTES, 'old')).resolves.toEqual({ kind: 'fallback', original: 'old', reason: 'unverifiable' });
  });

  it('rejects when the validator throws instead of converting it to a fallback', async () => {
    const failure = new Error('boom');
    const validator: LocatorValidator = { resolveLocator: vi.fn(async () => { throw failure; }), destroy: vi.fn() };
    await expect(planResume(validator, BYTES, 'old')).rejects.toBe(failure);
  });
});

describe('startLocator', () => {
  it('returns the cfi of a saved plan and null for every other plan', () => {
    expect(startLocator({ kind: 'saved', cfi: 'c' })).toBe('c');
    expect(startLocator({ kind: 'beginning' })).toBeNull();
    expect(startLocator({ kind: 'fallback', original: 'o', reason: 'unresolvable' })).toBeNull();
    expect(startLocator({ kind: 'fallback', original: 'o', reason: 'unverifiable' })).toBeNull();
  });
});

describe('ResumeLocator', () => {
  const fallback: ResumePlan = { kind: 'fallback', original: 'orig', reason: 'unresolvable' };

  it('stores the original until the first navigated relocate, then live values', () => {
    const locator = new ResumeLocator(fallback);
    expect(locator.fallbackActive).toBe(true);
    expect(locator.storedLocator({ cfi: 'new', navigated: false })).toBe('orig');
    expect(locator.storedLocator({ cfi: 'new2', navigated: false })).toBe('orig');
    expect(locator.storedLocator({ cfi: 'new3', navigated: true })).toBe('new3');
    expect(locator.fallbackActive).toBe(false);
    expect(locator.storedLocator({ cfi: 'new4', navigated: false })).toBe('new4');
  });

  it.each<ResumePlan>([{ kind: 'beginning' }, { kind: 'saved', cfi: 's' }])('always returns the relocate cfi for a %j plan', plan => {
    const locator = new ResumeLocator(plan);
    expect(locator.fallbackActive).toBe(false);
    expect(locator.storedLocator({ cfi: 'a', navigated: false })).toBe('a');
    expect(locator.storedLocator({ cfi: 'b', navigated: true })).toBe('b');
  });
});

describe('reader-resume source boundary', () => {
  it('imports no Svelte, Tauri or foliate module', () => {
    const source = readFileSync(new URL('./reader-resume.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/svelte|@tauri-apps|foliate|\.\/engine/i);
  });
});
