/* SPDX-License-Identifier: MPL-2.0 */
// Cross-cutting NFR-03/NFR-10 guard: whatever a native or provider failure carries
// (a path, note text, an Authorization header), nothing of it may reach a string the
// user can see or a console channel. Each case injects a raw failure at a boundary and
// inspects every value that boundary surfaces.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookMetadata, BookRecord, Highlight } from './model';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import { exportOutcomeMessage, exportToFile, type ExportOutcome } from './obsidian-export';
import { draftNote, entryDetails } from './new-note';
import { DEFAULT_SETTINGS } from './settings';
import { nativeLibrary } from './native-library';
import { importSelection, type ImportPorts } from './publication-import';
import { ReaderSaveFailedError, ReaderSession, type SaveStatus } from './reader-session';
import { ReaderSessionGate } from './sync/inactive-highlights';
import { emptyState } from './model';

const SECRET_PATH = '/home/user/secret.md';
const NOTE_TEXT = 'my private note about the quote';
const AUTH_HEADER = 'Authorization: Bearer x';
const RAW = `failed ${SECRET_PATH} ${NOTE_TEXT} ${AUTH_HEADER}`;
const FORBIDDEN = [SECRET_PATH, NOTE_TEXT, 'Bearer', 'Authorization'] as const;

const BOOK: BookMetadata = { id: 'a'.repeat(64), title: 'Book', author: 'Author', filename: 'book.epub' };
const HIGHLIGHT: Highlight = {
  id: 'one', cfi: 'epubcfi(/6/2)', section: 0, chapter: 'Chapter 1', offset: 1,
  text: 'Quote', note: NOTE_TEXT, createdAt: '2026-01-01',
};
const DRAFT = draftNote(BOOK, [HIGHLIGHT], DEFAULT_SETTINGS, entryDetails(BOOK), new Date(2026, 0, 2));
const RECORD: BookRecord = { ...BOOK, data: new Uint8Array([1, 2, 3]).buffer };
const LEASE_ID = '11111111-1111-4111-8111-111111111111';

const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(method => vi.spyOn(console, method));

function surfaced(value: unknown): string {
  if (value instanceof Error) return `${value.name}|${value.message}|${JSON.stringify({ ...value })}`;
  return JSON.stringify(value) ?? String(value);
}

function expectRedacted(values: unknown[]): void {
  const text = values.map(surfaced).join('\n');
  for (const needle of FORBIDDEN) expect(text).not.toContain(needle);
  const output = consoleSpies.flatMap(spy => spy.mock.calls).map(args => args.map(surfaced).join(' ')).join('\n');
  for (const needle of FORBIDDEN) expect(output).not.toContain(needle);
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

function failNative(command: string, failure: unknown): void {
  host.invoke.mockImplementation(async (name: string) => {
    if (name === 'supports_obsidian_file_export') return true;
    if (name === command) throw failure;
    if (name === 'choose_obsidian_note') return { token: 't', content: null, filename: 'note.md' };
    throw new Error('unexpected command ' + name);
  });
}

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset().mockReturnValue(true);
  consoleSpies.forEach(spy => spy.mockClear().mockImplementation(() => {}));
});
afterEach(() => vi.unstubAllGlobals());

describe('redaction guard', () => {
  it('fails when a surfaced value carries a forbidden marker', () => {
    expect(() => expectRedacted([new Error(RAW)])).toThrow();
  });

  it('fails when a console channel carries a forbidden marker', () => {
    console.error(AUTH_HEADER);
    expect(() => expectRedacted([])).toThrow();
  });
});

describe('export failures', () => {
  it('redacts an io code whose payload carries a path and an OS message', async () => {
    failNative('choose_obsidian_note', { code: 'io', message: RAW, path: SECRET_PATH });
    const error = await rejectionOf(exportToFile(DRAFT));
    expectRedacted([error]);
  });

  it('redacts an unrecognised write failure thrown as an Error', async () => {
    failNative('write_obsidian_note', new Error(RAW));
    const error = await rejectionOf(exportToFile(DRAFT));
    expectRedacted([error]);
  });

  it('redacts the text shown for a denied write that also carries a raw message', async () => {
    failNative('write_obsidian_note', { code: 'denied', message: RAW });
    const outcome: ExportOutcome = await exportToFile(DRAFT);
    expectRedacted([exportOutcomeMessage(outcome)]);
  });
});

describe('import failures', () => {
  function nativeStore(failure: unknown): ImportPorts['store'] {
    host.invoke.mockRejectedValue(failure);
    const library = nativeLibrary();
    if (!library) throw new Error('native library unavailable');
    return book => library.importLocal(book);
  }

  function portsStoring(store: ImportPorts['store']): ImportPorts {
    return {
      open: async () => ({ title: 'Title', author: 'Author', cover: async () => null, destroy: () => {} }),
      read: async () => new ArrayBuffer(1),
      fingerprint: async () => BOOK.id,
      store,
      keepCover: async () => {},
    };
  }

  const file = new File([new Uint8Array([1])], 'book.epub');

  it('redacts a storage-error code with a raw message', async () => {
    const store = nativeStore({ code: 'storage-error', message: RAW });
    expectRedacted([await rejectionOf(importSelection(file, portsStoring(store)))]);
  });

  it('redacts an unknown code with a raw message', async () => {
    const store = nativeStore({ code: 'surprise', message: RAW });
    expectRedacted([await rejectionOf(importSelection(file, portsStoring(store)))]);
  });

  it('redacts a bare string rejection and a refusal code that carries a raw message', async () => {
    const stringStore = nativeStore(RAW);
    const stringFailure = await rejectionOf(importSelection(file, portsStoring(stringStore)));
    const refusalStore = nativeStore({ code: 'malformed', message: RAW });
    const refusal = await importSelection(file, portsStoring(refusalStore));
    expectRedacted([stringFailure, refusal]);
  });
});

describe('reader save failures', () => {
  async function failingSession(failure: unknown) {
    const ports = {
      leases: {
        acquireBookLease: vi.fn(async () => ({ kind: 'acquired' as const, leaseId: LEASE_ID })),
        releaseBookLease: vi.fn(async () => ({ released: true })),
      },
      readState: vi.fn(async () => emptyState(BOOK.id)),
      readBook: vi.fn(async () => new ArrayBuffer(1)),
      saveState: vi.fn(async () => { throw failure; }),
    };
    const session = await ReaderSession.open(new ReaderSessionGate(), BOOK.id, ports);
    if (!session) throw new Error('session expected');
    return session;
  }

  async function surfaceOf(failure: unknown): Promise<unknown[]> {
    const session = await failingSession(failure);
    const statuses: SaveStatus[] = [];
    session.onSaveStatus(status => statuses.push(status));
    session.enqueueState(emptyState(BOOK.id), () => {});
    const closeError = await rejectionOf(session.close());
    expect(closeError).toBeInstanceOf(ReaderSaveFailedError);
    return [statuses, session.saveStatus, closeError];
  }

  it('redacts a storage failure whose message carries a path and a header', async () => {
    expectRedacted(await surfaceOf(new Error(RAW)));
  });

  it('redacts a lease rejection whose message carries note text', async () => {
    expectRedacted(await surfaceOf({ code: 'stale-session', message: RAW }));
  });
});
