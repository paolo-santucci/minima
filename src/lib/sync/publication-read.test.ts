/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { readCancellablePublication, type PublicationReadPorts } from './publication-read';

const BOOK = 'a'.repeat(64);
const bytes = new Uint8Array([1, 2, 3]).buffer;

function fixture(read: () => Promise<ArrayBuffer | null> = async () => bytes) {
  const session = {kind: 'webdav' as const, session: 1, destination: 'https://dav.example.test/books'};
  const foreground = {
    acquire: vi.fn(async (requestId: string) => ({
      requestId, runId: 'run-1', provider: session,
      scope: {configurationId: 'c', kind: 'webdav' as const, destination: session.destination},
      lastSuccess: null,
    })),
    cancel: vi.fn(async () => ({cancelRequested: true})),
    finish: vi.fn(async () => ({terminal: 'deferred' as const})),
  };
  const ports: PublicationReadPorts = {
    foreground,
    nextRequestId: () => '7',
    open: () => ({read}),
  };
  return {foreground, ports};
}

describe('cancellable publication read', () => {
  it('reads under one ticket and finalizes it without a journal success', async () => {
    const f = fixture();
    await expect(readCancellablePublication(f.ports, BOOK)).resolves.toBe(bytes);
    expect(f.foreground.cancel).not.toHaveBeenCalled();
    expect(f.foreground.finish).toHaveBeenCalledWith({runId: 'run-1', terminal: 'deferred'});
  });

  it('settles on abort while the provider read is still pending', async () => {
    let fail: (error: Error) => void = () => {};
    const f = fixture(() => new Promise((_resolve, reject) => { fail = reject; }));
    const controller = new AbortController();
    const pending = readCancellablePublication(f.ports, BOOK, controller.signal);
    const refused = expect(pending).rejects.toMatchObject({code: 'cancelled'});
    await vi.waitFor(() => expect(f.foreground.acquire).toHaveBeenCalled());
    controller.abort();
    await refused;
    expect(f.foreground.cancel).toHaveBeenCalledWith({runId: 'run-1'});
    expect(f.foreground.finish).toHaveBeenCalledWith({runId: 'run-1', terminal: 'cancelled'});
    fail(new Error('late provider failure'));
  });

  it('starts no read for an already aborted flow', async () => {
    const read = vi.fn(async () => bytes);
    const f = fixture(read);
    const controller = new AbortController();
    controller.abort();
    await expect(readCancellablePublication(f.ports, BOOK, controller.signal))
      .rejects.toMatchObject({code: 'cancelled'});
    expect(read).not.toHaveBeenCalled();
  });

  it('retires the reservation by its correlation when the acquisition reply is lost', async () => {
    const f = fixture();
    f.foreground.acquire.mockRejectedValueOnce(new Error('lost reply'));
    await expect(readCancellablePublication(f.ports, BOOK)).rejects.toThrow('lost reply');
    expect(f.foreground.cancel).toHaveBeenCalledWith({requestId: '7'});
    expect(f.foreground.finish).toHaveBeenCalledWith({requestId: '7', terminal: 'failed'});
  });

  it('still finishes the correlation and keeps the acquisition error when retirement fails', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fixture();
    f.foreground.acquire.mockRejectedValueOnce(new Error('lost reply'));
    f.foreground.cancel.mockRejectedValueOnce(new Error('https://private.example.test'));
    await expect(readCancellablePublication(f.ports, BOOK)).rejects.toThrow('lost reply');
    expect(f.foreground.finish).toHaveBeenCalledWith({requestId: '7', terminal: 'failed'});
    expect(report.mock.calls).toEqual([['Minima: publication read ticket was not released']]);
    report.mockRestore();
  });

  it('keeps a successful read when finalization rejects, reporting no error text', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fixture();
    f.foreground.finish.mockRejectedValueOnce(new Error('https://private.example.test'));
    await expect(readCancellablePublication(f.ports, BOOK)).resolves.toBe(bytes);
    expect(report.mock.calls).toEqual([['Minima: publication read ticket was not released']]);
    report.mockRestore();
  });

  it('propagates a read failure and still finalizes the ticket', async () => {
    const f = fixture(async () => { throw new Error('offline'); });
    await expect(readCancellablePublication(f.ports, BOOK)).rejects.toThrow('offline');
    expect(f.foreground.finish).toHaveBeenCalledWith({runId: 'run-1', terminal: 'deferred'});
  });
});
