/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';

const verification = vi.hoisted(() => ({ override: undefined as undefined | (() => Promise<void>) }));
vi.mock('./publications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./publications')>();
  return {
    ...actual,
    verifyPublication: (id: string, bytes: ArrayBuffer) =>
      verification.override ? verification.override() : actual.verifyPublication(id, bytes),
  };
});
import { strToU8, zipSync } from 'fflate';
import type { BookMetadata } from '../model';
import {
  downloadDiscovered,
  OFFLINE_MESSAGE,
  type DiscoveredBookReview,
  type DiscoveredDownloadPorts,
} from './discovered-download';
import { ReaderSessionGate } from './inactive-highlights';
import type { BookValue } from './journal';
import type { InstallRequest, Outcome } from './materialization-contract';
import type { SyncErrorCode } from './provider-session';
import type { DownloadedFile, LinkStatus, Recording, RemoteFileKey, RemoteReply } from './remote-library';
import {
  SelectedBookMaterializer,
  type SelectedBookTransferConfirmation,
  type SelectedTransferResult,
  type TransferFlowControl,
} from './selected-book';
import type { UnknownBook, UnknownBookResult } from './unknown-book';

const file: RemoteFileKey = { path: 'Sub/book.epub', revision: '"e1"' };
const LEASE = '11111111-1111-4111-8111-111111111111';
const HEAD = '00000000-0000-4000-8000-000000000123';
const HEADS = [HEAD, '00000000-0000-4000-8000-000000000456'];

const epub = new Uint8Array(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container/>'),
}));

async function sha256Of(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const ok = <T,>(value: T): RemoteReply<T> => ({ ok: true, value });
const refused = (code: SyncErrorCode): RemoteReply<never> => ({ ok: false, code });

const bookValue: BookValue = { title: 'Book', author: 'Author', filename: 'book.epub', sources: [] };
const metadata = (id: string): BookMetadata => ({ id, title: 'Book', author: 'Author', filename: 'book.epub' });

interface Fixture {
  id: string;
  ports: DiscoveredDownloadPorts;
  download: ReturnType<typeof vi.fn>;
  link: ReturnType<typeof vi.fn>;
  review: ReturnType<typeof vi.fn>;
  installed: ReturnType<typeof vi.fn>;
  leases: { acquireBookLease: ReturnType<typeof vi.fn>; releaseBookLease: ReturnType<typeof vi.fn> };
  install: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  record: ReturnType<typeof vi.fn>;
  cancel(): void;
}

/** Real SelectedBookMaterializer over fake lease and transfer ports: the same guarded path the composition uses. */
async function fixture(options: {
  downloadReply?: RemoteReply<DownloadedFile>;
  review?: (id: string) => DiscoveredBookReview;
  createResult?: UnknownBookResult;
  linkReply?: RemoteReply<LinkStatus>;
  lease?: { kind: 'acquired'; leaseId: string } | { kind: 'deferred'; reason: 'reader-busy' | 'contention' };
  installOutcome?: Outcome | Error;
  releaseFails?: boolean;
  installResult?: SelectedTransferResult;
} = {}): Promise<Fixture> {
  let current = true;
  const flow: TransferFlowControl = { generation: () => 1, isCurrent: () => current };
  const id = await sha256Of(epub);
  const download = vi.fn(async (_file: RemoteFileKey, _max: number) =>
    options.downloadReply ?? ok<DownloadedFile>({ size: epub.length, sha256: id, bytes: epub }));
  const link = vi.fn(async (_file: RemoteFileKey, _sha: string) => options.linkReply ?? ok<LinkStatus>('linked'));
  const confirmation: SelectedBookTransferConfirmation = {
    selection: { bookId: id, revision: 7, operationId: HEAD, kind: 'download' },
    expected: { metadata: null, state: null, content: null, removed: false },
    flow: { generation: () => 1, isCurrent: () => true },
  };
  const record = vi.fn(async (_file: RemoteFileKey, _recording: Recording): Promise<RemoteReply<null>> => ok(null));
  const review = vi.fn(async (sha: string): Promise<DiscoveredBookReview> =>
    options.review?.(sha) ?? { kind: 'known', value: bookValue, heads: HEADS, install: confirmation });
  const leases = {
    acquireBookLease: vi.fn(async (_input: unknown) => options.lease ?? { kind: 'acquired' as const, leaseId: LEASE }),
    releaseBookLease: vi.fn(async (_input: unknown) => {
      if (options.releaseFails) throw new Error('release failed');
      return { released: true };
    }),
  };
  const installed = vi.fn(async (_input: InstallRequest): Promise<Outcome> => {
    if (options.installOutcome instanceof Error) throw options.installOutcome;
    return options.installOutcome ?? { kind: 'applied', revision: 9 };
  });
  const install = vi.fn(async (bytes: ArrayBuffer, request: SelectedBookTransferConfirmation) =>
    options.installResult ?? new SelectedBookMaterializer(
      new ReaderSessionGate(),
      { getMetadata: async () => undefined },
      { downloadBook: async () => null },
      async () => bytes,
      {
        leases,
        transfer: { installSyncContent: installed, redownloadSyncContent: installed },
        retained: { getMetadata: async () => metadata(id) },
      },
    ).transfer(request));
  const create = vi.fn(async (_book: UnknownBook): Promise<UnknownBookResult> =>
    options.createResult ?? { kind: 'created' });
  return {
    create,
    id, ports: { remote: { download, link, record }, flow, review, install, create }, record, download, link, review, installed, leases, install,
    cancel: () => { current = false; },
  };
}

describe('discovered download: the first open', () => {
  it('downloads, verifies, installs under the lease, links and builds the source change', async () => {
    const f = await fixture();
    const result = await downloadDiscovered(f.ports, file);
    expect(result).toEqual({
      kind: 'opened',
      bookId: f.id,
      parents: HEADS,
      change: { kind: 'book', bookId: f.id, value: { ...bookValue, sources: [{ path: file.path, revision: file.revision, size: epub.length }] } },
    });
    expect(f.download).toHaveBeenCalledWith(file, 50 * 1024 * 1024);
    expect(f.link).toHaveBeenCalledWith(file, f.id);
    expect(f.leases.acquireBookLease).toHaveBeenCalledWith({ bookId: f.id, mode: 'mutation' });
    expect(f.installed).toHaveBeenCalledTimes(1);
    expect(f.leases.releaseBookLease).toHaveBeenCalledWith({ bookId: f.id, leaseId: LEASE });
  });

  it('links after the install, never before', async () => {
    const f = await fixture();
    const order: string[] = [];
    f.installed.mockImplementation(async () => { order.push('install'); return { kind: 'applied', revision: 9 }; });
    f.link.mockImplementation(async () => { order.push('link'); return ok<LinkStatus>('linked'); });
    await downloadDiscovered(f.ports, file);
    expect(order).toEqual(['install', 'link']);
  });

  it('opens an already linked, already local file again without a new change or install', async () => {
    const source = { path: file.path, revision: file.revision, size: epub.length };
    const f = await fixture({
      review: () => ({ kind: 'known', value: { ...bookValue, sources: [source] }, heads: HEADS, install: null }),
      linkReply: ok('already-linked'),
    });
    const result = await downloadDiscovered(f.ports, file);
    expect(result).toEqual({ kind: 'opened', bookId: f.id, change: null, parents: HEADS });
    expect(f.install).not.toHaveBeenCalled();
    expect(f.leases.acquireBookLease).not.toHaveBeenCalled();
    expect(await downloadDiscovered(f.ports, file)).toEqual(result);
  });
});

describe('discovered download: modelled outcomes', () => {
  it('reports offline as the fixed sentence and does nothing else', async () => {
    const f = await fixture({ downloadReply: refused('offline') });
    const result = await downloadDiscovered(f.ports, file);
    expect(result).toEqual({ kind: 'offline', message: "This book isn't on this device yet. Connect to download it." });
    expect(OFFLINE_MESSAGE).toBe("This book isn't on this device yet. Connect to download it.");
    expect(f.review).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });

  it.each([
    ['revision-changed', { kind: 'revision-changed' }],
    ['remote-file-gone', { kind: 'remote-file-gone' }],
  ] as const)('reports %s from the download as an outcome', async (code, expected) => {
    const f = await fixture({ downloadReply: refused(code) });
    expect(await downloadDiscovered(f.ports, file)).toEqual(expected);
    expect(f.install).not.toHaveBeenCalled();
  });

  it('reports a file that vanished between the install and the link, keeping the installed book', async () => {
    const f = await fixture({ linkReply: refused('remote-file-gone') });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'remote-file-gone' });
    expect(f.installed).toHaveBeenCalledTimes(1);
  });

  it('reports a revision that changed before the link', async () => {
    const f = await fixture({ linkReply: refused('revision-changed') });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'revision-changed' });
  });

  it('defers while another download runs natively', async () => {
    const f = await fixture({ downloadReply: refused('contention') });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'deferred', reason: 'download-busy' });
  });

  it.each(['no-catalog-book', 'not-downloaded', 'hash-mismatch'] as const)('reports a native link refusal %s', async (status) => {
    const f = await fixture({ linkReply: ok(status) });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'link-refused', reason: status });
  });

  it('creates a book the journal does not know, then links it with nothing left to append', async () => {
    const f = await fixture({ review: () => ({ kind: 'unknown' }) });
    expect(await downloadDiscovered(f.ports, file))
      .toEqual({ kind: 'opened', bookId: f.id, change: null, parents: [] });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining(
      { bookId: f.id, source: { path: file.path, revision: file.revision, size: epub.length } }));
    expect(f.install).not.toHaveBeenCalled();
    expect(f.link).toHaveBeenCalledWith(file, f.id);
  });

  it('does not link a book that could not be created', async () => {
    const createResult = { kind: 'deferred', reason: 'contention' } as const;
    const f = await fixture({ review: () => ({ kind: 'unknown' }), createResult });
    expect(await downloadDiscovered(f.ports, file)).toEqual(createResult);
    expect(f.link).not.toHaveBeenCalled();
  });

  it('refuses bytes whose hash is not the one native attested, before any install', async () => {
    const f = await fixture();
    const other = { size: epub.length, sha256: 'b'.repeat(64), bytes: epub };
    f.download.mockResolvedValue(ok(other));
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'verification-failed' });
    expect(f.review).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });

  it('refuses a download whose size is not the attested size', async () => {
    const f = await fixture();
    f.download.mockResolvedValue(ok({ size: epub.length + 1, sha256: f.id, bytes: epub }));
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'verification-failed' });
    expect(f.install).not.toHaveBeenCalled();
  });

  it('refuses non-EPUB bytes even when the hash matches', async () => {
    const f = await fixture();
    const text = strToU8('not an epub');
    f.download.mockResolvedValue(ok({ size: text.length, sha256: await sha256Of(text), bytes: text }));
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'verification-failed' });
  });

  it('reports a source that cannot be recorded instead of swallowing it', async () => {
    const full = Array.from({ length: 16 }, (_, index) => ({ path: 'a' + index + '.epub', revision: 'r', size: 1 }));
    const f = await fixture({ review: () => ({ kind: 'known', value: { ...bookValue, sources: full }, heads: HEADS, install: null }) });
    // The 16-source cap records nothing more but never blocks the open.
    expect(await downloadDiscovered(f.ports, file))
      .toEqual({ kind: 'opened', bookId: f.id, change: null, parents: HEADS });
    const unsafe = await fixture();
    expect(await downloadDiscovered(unsafe.ports, { path: '../escape.epub', revision: 'r' }))
      .toEqual({ kind: 'source-refused', reason: 'invalid-link' });
  });
});

describe('discovered download: the book lease', () => {
  it.each(['reader-busy', 'contention'] as const)('defers on %s and links nothing', async (reason) => {
    const f = await fixture({ lease: { kind: 'deferred', reason } });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'deferred', reason });
    expect(f.installed).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
    expect(f.leases.releaseBookLease).not.toHaveBeenCalled();
  });

  it('releases the lease in finally when the install rejects, and propagates the failure', async () => {
    const failure = new Error('install failed');
    const f = await fixture({ installOutcome: failure });
    await expect(downloadDiscovered(f.ports, file)).rejects.toBe(failure);
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
    expect(f.link).not.toHaveBeenCalled();
  });

  it('reports a refused install and does not link', async () => {
    const f = await fixture({ installOutcome: { kind: 'refused', reason: 'stale-review' } });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'refused', reason: 'stale-review' });
    expect(f.leases.releaseBookLease).toHaveBeenCalledTimes(1);
    expect(f.link).not.toHaveBeenCalled();
  });
});

describe('discovered download: failures propagate', () => {
  it.each(['cancelled', 'storage-error', 'reauthorization-required', 'provider-request-failed'] as const)(
    'rejects with %s from the download', async (code) => {
      const f = await fixture({ downloadReply: refused(code) });
      await expect(downloadDiscovered(f.ports, file)).rejects.toMatchObject({ code });
    });

  it('rejects with the code of an unmodelled link failure after the install', async () => {
    const f = await fixture({ linkReply: refused('reauthorization-required') });
    await expect(downloadDiscovered(f.ports, file)).rejects.toMatchObject({ code: 'reauthorization-required' });
  });

  it('rejects with a native cancellation from the link', async () => {
    const f = await fixture({ linkReply: refused('cancelled') });
    await expect(downloadDiscovered(f.ports, file)).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('rejects an unexpected verification error instead of calling the file bad', async () => {
    const f = await fixture();
    verification.override = async () => { throw new TypeError('crypto unavailable'); };
    try {
      await expect(downloadDiscovered(f.ports, file)).rejects.toBeInstanceOf(TypeError);
    } finally {
      verification.override = undefined;
    }
    expect(f.install).not.toHaveBeenCalled();
  });

  it('propagates a rejected port call', async () => {
    const f = await fixture();
    const failure = new Error('boundary broke');
    f.download.mockRejectedValue(failure);
    await expect(downloadDiscovered(f.ports, file)).rejects.toBe(failure);
    f.download.mockResolvedValue(ok({ size: epub.length, sha256: f.id, bytes: epub }));
    f.review.mockRejectedValue(failure);
    await expect(downloadDiscovered(f.ports, file)).rejects.toBe(failure);
  });
});

describe('discovered download: cancellation of the application flow', () => {
  it('installs and links nothing when the flow is cancelled during the download', async () => {
    const f = await fixture();
    f.download.mockImplementation(async () => {
      f.cancel();
      return ok({ size: epub.length, sha256: f.id, bytes: epub });
    });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'refused', reason: 'cancelled' });
    expect(f.review).not.toHaveBeenCalled();
    expect(f.install).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });

  it('installs and links nothing when the flow is cancelled during the review', async () => {
    const f = await fixture();
    f.review.mockImplementation(async () => {
      f.cancel();
      return { kind: 'known', value: bookValue, heads: HEADS, install: null };
    });
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'refused', reason: 'cancelled' });
    expect(f.install).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });

  it('checks the generation captured before the download', async () => {
    const f = await fixture();
    const seen: number[] = [];
    f.ports.flow = { generation: () => 7, isCurrent: (value) => { seen.push(value); return true; } };
    await downloadDiscovered(f.ports, file);
    expect(seen).toEqual([7, 7]);
  });
});

describe('discovered download: a committed install is never plain success', () => {
  it('carries a failed lease release in the opened result', async () => {
    const f = await fixture({ releaseFails: true });
    const result = await downloadDiscovered(f.ports, file);
    expect(result).toMatchObject({ kind: 'opened', bookId: f.id, leaseReleaseFailed: true });
  });

  it('omits the flag when the release succeeded', async () => {
    const f = await fixture();
    expect(await downloadDiscovered(f.ports, file)).not.toHaveProperty('leaseReleaseFailed');
  });

  it.each(['invalid-request', 'invalid-remote-path', 'storage-error'] as const)(
    'reports a link that failed with %s as installed-unlinked, and a retry links', async (code) => {
      const f = await fixture({ linkReply: refused(code) });
      expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'installed-unlinked', bookId: f.id, reason: code });
      expect(f.installed).toHaveBeenCalledTimes(1);
      // The retry finds the bytes already local and links.
      f.review.mockResolvedValue({ kind: 'known', value: bookValue, heads: HEADS, install: null });
      f.link.mockResolvedValue(ok<LinkStatus>('linked'));
      expect(await downloadDiscovered(f.ports, file)).toMatchObject({ kind: 'opened', bookId: f.id });
      expect(f.installed).toHaveBeenCalledTimes(1);
    });

  it('returns the base heads as the parents of the change', async () => {
    const f = await fixture();
    const result = await downloadDiscovered(f.ports, file);
    expect(result).toMatchObject({ kind: 'opened', parents: HEADS });
    if (result.kind === 'opened') expect(result.parents).not.toBe(HEADS);
  });
});

describe('discovered download: install outcomes', () => {
  it('continues to the link after an unchanged outcome', async () => {
    const f = await fixture({ installOutcome: { kind: 'unchanged', revision: 7 } });
    expect(await downloadDiscovered(f.ports, file)).toMatchObject({ kind: 'opened' });
    expect(f.link).toHaveBeenCalledTimes(1);
  });

  it('continues to the link after an already-local result', async () => {
    const f = await fixture({ installResult: { status: 'already-local', book: metadata('x') } });
    expect(await downloadDiscovered(f.ports, file)).toMatchObject({ kind: 'opened' });
    expect(f.link).toHaveBeenCalledTimes(1);
  });

  it('refuses a reviewed transfer for another book before installing', async () => {
    const f = await fixture();
    f.review.mockImplementation(async () => ({
      kind: 'known', value: bookValue, heads: HEADS,
      install: {
        selection: { bookId: 'c'.repeat(64), revision: 7, operationId: HEAD, kind: 'download' },
        expected: { metadata: null, state: null, content: null, removed: false },
        flow: { generation: () => 1, isCurrent: () => true },
      },
    }));
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'refused', reason: 'invalid-selection' });
    expect(f.install).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });
});

describe('discovered download: the expected book identity', () => {
  it('refuses other bytes before the review and records nothing', async () => {
    const f = await fixture();
    expect(await downloadDiscovered(f.ports, file, 'a'.repeat(64))).toEqual({ kind: 'verification-failed' });
    expect(f.review).not.toHaveBeenCalled();
    expect(f.record).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });

  it('opens when the bytes are the expected book, with one remote read', async () => {
    const f = await fixture();
    expect(await downloadDiscovered(f.ports, file, f.id)).toMatchObject({ kind: 'opened', bookId: f.id });
    expect(f.download).toHaveBeenCalledTimes(1);
  });
});

describe('discovered download: review refusals', () => {
  it.each([
    ['removed', { kind: 'refused', reason: 'removed' }],
    ['conflicted', { kind: 'refused', reason: 'conflicted' }],
    ['capture-pending', { kind: 'deferred', reason: 'capture-pending' }],
  ] as const)('writes nothing when the review answers %s', async (kind, expected) => {
    const f = await fixture({ review: () => ({ kind }) });
    expect(await downloadDiscovered(f.ports, file)).toEqual(expected);
    expect(f.install).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
    expect(f.record).not.toHaveBeenCalled();
  });
});

describe('discovered download: a file that fails the preflight', () => {
  const drm = new Uint8Array(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container/>'),
    'META-INF/encryption.xml': strToU8('<encryption/>'),
  }));

  async function protectedFixture(): Promise<Fixture> {
    const sha256 = await sha256Of(drm);
    return fixture({ downloadReply: ok({ size: drm.length, sha256, bytes: drm }) });
  }

  it('installs nothing and records the row unsupported', async () => {
    const f = await protectedFixture();
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'verification-failed' });
    expect(f.record).toHaveBeenCalledWith(file, { status: 'unsupported' });
    expect(f.review).not.toHaveBeenCalled();
    expect(f.install).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.link).not.toHaveBeenCalled();
  });

  it('reports a revision that changed before the recording', async () => {
    const f = await protectedFixture();
    f.record.mockResolvedValue(refused('revision-changed'));
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'revision-changed' });
  });

  it('rejects when the recording fails for an unmodelled reason', async () => {
    const f = await protectedFixture();
    f.record.mockResolvedValue(refused('storage-error'));
    await expect(downloadDiscovered(f.ports, file)).rejects.toMatchObject({ code: 'storage-error' });
  });

  it('records nothing when the bytes are not the attested ones', async () => {
    const f = await fixture();
    f.download.mockResolvedValue(ok({ size: drm.length, sha256: f.id, bytes: drm }));
    expect(await downloadDiscovered(f.ports, file)).toEqual({ kind: 'verification-failed' });
    expect(f.record).not.toHaveBeenCalled();
  });
});
