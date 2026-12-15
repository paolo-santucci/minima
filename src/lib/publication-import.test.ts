/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import type { BookRecord } from './model';
import {
  importSelection,
  PublicationImportFailure,
  type ImportPorts,
  type ImportRefusal,
} from './publication-import';

const ID = 'c'.repeat(64);
const BYTES = new Uint8Array([1, 2, 3]).buffer;
const FILE = new File([BYTES], 'sample.epub');

function ports(overrides: Partial<ImportPorts> = {}) {
  const destroy = vi.fn();
  const value = {
    open: vi.fn(async () => ({ title: 'Title', author: 'Author', destroy })),
    read: vi.fn(async () => BYTES),
    fingerprint: vi.fn(async () => ID),
    store: vi.fn(async (_record: BookRecord): Promise<'imported' | 'duplicate'> => 'imported'),
    ...overrides,
  } satisfies ImportPorts;
  return { ports: value, destroy };
}

function domError(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

describe('importSelection', () => {
  it('treats a null selection as cancellation without touching any port', async () => {
    const { ports: p } = ports();
    await expect(importSelection(null, p)).resolves.toEqual({ kind: 'cancelled' });
    for (const port of Object.values(p)) expect(port).not.toHaveBeenCalled();
  });

  it('stores a valid file once and releases the parse handle', async () => {
    const { ports: p, destroy } = ports();
    const book = { id: ID, title: 'Title', author: 'Author', filename: 'sample.epub' };
    await expect(importSelection(FILE, p)).resolves.toEqual({ kind: 'imported', book });
    expect(p.store).toHaveBeenCalledTimes(1);
    expect(p.store).toHaveBeenCalledWith({ ...book, data: BYTES });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('reports a duplicate without a second record', async () => {
    const { ports: p, destroy } = ports({ store: vi.fn(async () => 'duplicate' as const) });
    const outcome = await importSelection(FILE, p);
    expect(outcome.kind).toBe('duplicate');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('refuses an unparsable file and never reads or stores it', async () => {
    const { ports: p } = ports({ open: vi.fn(async () => { throw new Error('parse'); }) });
    await expect(importSelection(FILE, p)).resolves.toEqual({
      kind: 'refused',
      reason: 'unreadable-epub',
    });
    expect(p.read).not.toHaveBeenCalled();
    expect(p.store).not.toHaveBeenCalled();
  });

  it.each(['NotReadableError', 'NotFoundError'])(
    'reports %s while reading as unavailable and destroys the handle',
    async name => {
      const { ports: p, destroy } = ports({ read: vi.fn(async () => { throw domError(name); }) });
      await expect(importSelection(FILE, p)).resolves.toEqual({
        kind: 'unavailable',
        reason: 'file-unreadable',
      });
      expect(p.store).not.toHaveBeenCalled();
      expect(destroy).toHaveBeenCalledTimes(1);
    },
  );

  it('propagates an unexpected read failure after destroying the handle', async () => {
    const { ports: p, destroy } = ports({ read: vi.fn(async () => { throw domError('Boom'); }) });
    await expect(importSelection(FILE, p)).rejects.toThrow('Boom');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it.each<Exclude<ImportRefusal, 'unreadable-epub'>>([
    'too-large', 'invalid-encoding', 'invalid-metadata', 'identity-mismatch',
    'malformed', 'protected', 'unsafe-path', 'limits', 'not-epub', 'removed',
  ])('maps a native %s failure to a refusal', async code => {
    const { ports: p, destroy } = ports({
      store: vi.fn(async () => { throw new PublicationImportFailure(code); }),
    });
    await expect(importSelection(FILE, p)).resolves.toEqual({ kind: 'refused', reason: code });
    expect(p.store).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects with the sanitized storage error and does not retry', async () => {
    const failure = new Error('Local storage is unavailable.');
    const { ports: p, destroy } = ports({ store: vi.fn(async () => { throw failure; }) });
    await expect(importSelection(FILE, p)).rejects.toBe(failure);
    expect(p.store).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('exposes the failure code on a typed Error subclass', () => {
    const failure = new PublicationImportFailure('malformed');
    expect(failure).toBeInstanceOf(Error);
    expect(failure.code).toBe('malformed');
  });
});
