/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { SYNC_ERROR_CODES } from './provider-session';
import {
  APPLIED_MESSAGE,
  DEFERRED_REASONS,
  REASON_MESSAGES,
  REFUSED_REASONS,
  UNCHANGED_MESSAGE,
  type MaterializationReport,
} from './materialization-contract';
import {
  FOREGROUND_STATE_LABELS,
  LOCAL_RETENTION_COPY,
  MATERIALIZATION_ERROR_MESSAGE,
  MATERIALIZATION_NOT_EVALUATED,
  STATUS_REASONS,
  SYNC_DISPLAY_STATES,
  currentJournalSuccess,
  foregroundDetailMessage,
  foregroundReasonMessage,
  formatForegroundResult,
  formatLastSuccess,
  formatMaterialization,
  formatOutcome,
  mapForegroundStatus as mapStatusAt,
  type ForegroundOutcomeView,
  type ForegroundProviderView,
  type ForegroundStatusSnapshot,
  type JournalScope,
  type JournalSuccessView,
  type StatusReason,
  type SyncDisplayState,
} from './foreground-status';
import { strings } from '../strings';

const SCOPE: JournalScope = {
  configurationId: 'config-opaque-7f3a',
  kind: 'webdav',
  destination: 'https://dav.example.test/books',
};

const NOW = new Date(2026, 11, 23, 18, 0);

/** The status mapper takes the clock as input; these tests fix it. */
const mapForegroundStatus = (snapshot: ForegroundStatusSnapshot) => mapStatusAt(snapshot, NOW);

const SUCCESS: JournalSuccessView = {
  scope: SCOPE,
  completedAt: '2026-12-12T10:00:00Z',
};

const PROVIDER: ForegroundProviderView = {
  kind: 'webdav',
  destination: SCOPE.destination,
  active: true,
  verification: 'verified',
  credentialPresent: true,
};

const ELIGIBLE: ForegroundStatusSnapshot = {
  runtime: 'supported',
  secureStorage: 'available',
  provider: PROVIDER,
  consent: 'recorded',
  preparation: 'composed',
};

function snapshot(overrides: Partial<ForegroundStatusSnapshot> = {}): ForegroundStatusSnapshot {
  return { ...ELIGIBLE, ...overrides };
}

function outcome(overrides: Partial<ForegroundOutcomeView> = {}): ForegroundOutcomeView {
  return {
    terminal: 'reconciled',
    journal: 'converged',
    content: { status: 'not-checked' },
    application: 'not-applied',
    reason: null,
    ...overrides,
  };
}

describe('mapForegroundStatus eligibility', () => {
  const cases: ReadonlyArray<
    readonly [
      label: string,
      input: ForegroundStatusSnapshot,
      state: SyncDisplayState,
      reason: StatusReason | null,
    ]
  > = [
    ['unsupported runtime', snapshot({ runtime: 'unsupported', provider: null }), 'disabled', 'runtime-unavailable'],
    [
      'unavailable secure storage',
      snapshot({ secureStorage: 'unavailable', provider: null }),
      'disabled',
      'secure-storage-unavailable',
    ],
    ['absent setup', snapshot({ provider: null }), 'disabled', 'setup-absent'],
    [
      'retained inactive row',
      snapshot({ provider: { ...PROVIDER, active: false, verification: 'verified' } }),
      'disabled',
      'inactive',
    ],
    [
      'unverified row',
      snapshot({ provider: { ...PROVIDER, verification: 'unverified' } }),
      'disabled',
      'unverified',
    ],
    [
      'verification failed row',
      snapshot({ provider: { ...PROVIDER, active: false, verification: 'failed' } }),
      'disabled',
      'verification-failed',
    ],
    [
      'missing credential',
      snapshot({ provider: { ...PROVIDER, credentialPresent: false } }),
      'needs authorization',
      'credential-absent',
    ],
    ['missing consent', snapshot({ consent: 'missing' }), 'disabled', 'consent-missing'],
    ['missing preparation', snapshot({ preparation: 'missing' }), 'disabled', 'preparation-missing'],
    ['eligible active configuration', snapshot(), 'idle', null],
  ];

  it('maps every eligibility row to exactly one of the nine states', () => {
    for (const [label, input, state, reason] of cases) {
      const view = mapForegroundStatus(input);
      expect(view.state, label).toBe(state);
      expect(view.reason, label).toBe(reason);
      expect(SYNC_DISPLAY_STATES, label).toContain(view.state);
      expect(view.detail, label).toBeNull();
    }
  });

  it('keeps every disabled reason distinct', () => {
    const reasons = cases.filter(([, , state]) => state === 'disabled').map(([, , , reason]) => reason);
    expect(new Set(reasons).size).toBe(reasons.length);
  });

  it('reports an authorization underway before provider eligibility', () => {
    expect(mapForegroundStatus(snapshot({ provider: null, authorizing: true })).state).toBe('authorizing');
  });
});

describe('mapForegroundStatus activity and outcomes', () => {
  it('reports admitted and cancelling runs as synchronizing with cancel detail', () => {
    const admitted = mapForegroundStatus(
      snapshot({ run: { phase: 'admitted', cancelRequested: false } }),
    );
    expect(admitted).toMatchObject({ state: 'synchronizing', detail: null, reason: null });

    const cancelling = mapForegroundStatus(
      snapshot({ run: { phase: 'admitted', cancelRequested: true } }),
    );
    expect(cancelling).toMatchObject({
      state: 'synchronizing',
      detail: 'cancel-pending',
      reason: null,
    });
  });

  it('reports deferred and known pending work as pending without provider success', () => {
    const deferred = mapForegroundStatus(
      snapshot({
        run: {
          phase: 'finished',
          outcome: outcome({ terminal: 'deferred', journal: 'not-attempted', reason: 'capture-budget' }),
        },
      }),
    );
    expect(deferred).toMatchObject({ state: 'pending', reason: 'capture-budget', detail: null });

    expect(mapForegroundStatus(snapshot({ pending: true }))).toMatchObject({
      state: 'pending',
      reason: null,
    });
  });

  it('keeps a converged reconcile pending when later edits arrived, preserving journal success', () => {
    const settled = mapForegroundStatus(
      snapshot({ run: { phase: 'finished', outcome: outcome() } }),
    );
    expect(settled).toMatchObject({ state: 'idle', reason: null, detail: null });

    const laterEdits = mapForegroundStatus(
      snapshot({
        pending: true,
        currentScope: SCOPE,
        lastSuccess: SUCCESS,
        run: { phase: 'finished', outcome: outcome() },
      }),
    );
    expect(laterEdits).toMatchObject({ state: 'pending', reason: null, detail: null });
    expect(laterEdits.lastSuccess).toContain('dav.example.test/books');
    expect(laterEdits.lastSuccess).toContain(
      'Journal synchronized; book files and reading state not verified',
    );
  });

  it('maps classified failures to offline, conflict or error without guessing', () => {
    const failed = (reason: string) =>
      mapForegroundStatus(
        snapshot({
          run: {
            phase: 'finished',
            outcome: {
              ...outcome({ terminal: 'failed', journal: 'incomplete' }),
              reason,
            } as unknown as ForegroundOutcomeView,
          },
        }),
      );

    expect(failed('offline')).toMatchObject({ state: 'offline', reason: 'offline' });
    expect(failed('journal-contention')).toMatchObject({
      state: 'conflict',
      reason: 'journal-contention',
    });
    expect(failed('storage-error')).toMatchObject({ state: 'error', reason: 'storage-error' });
    expect(failed('settings-contention')).toMatchObject({
      state: 'error',
      reason: 'provider-request-failed',
    });
  });

  it('shows needs authorization for a missing or unusable stored credential', () => {
    // The eligibility snapshot still reports a stored credential; the run is the
    // authority that the credential was rejected, malformed or removed mid-run.
    const failed = (reason: string) =>
      mapForegroundStatus(
        snapshot({
          run: {
            phase: 'finished',
            outcome: {
              ...outcome({ terminal: 'failed', journal: 'incomplete' }),
              reason,
            } as unknown as ForegroundOutcomeView,
          },
        }),
      );

    for (const reason of ['reauthorization-required', 'invalid-credential', 'credential-absent']) {
      expect(failed(reason), reason).toMatchObject({ state: 'needs authorization', reason });
    }
    // Unavailable secure storage is the explicit disabled reason; other secure
    // storage failures remain unknown errors rather than authorization prompts.
    expect(failed('secure-storage-unavailable')).toMatchObject({
      state: 'disabled',
      reason: 'secure-storage-unavailable',
    });
    expect(failed('secure-storage-error')).toMatchObject({
      state: 'error',
      reason: 'secure-storage-error',
    });
  });

  it('rejects unknown outcomes and inconsistent reconciliation into error', () => {
    const unknown = mapForegroundStatus(
      snapshot({
        run: {
          phase: 'finished',
          outcome: { ...outcome(), terminal: 'made-up' } as unknown as ForegroundOutcomeView,
        },
      }),
    );
    expect(unknown).toMatchObject({ state: 'error', reason: 'provider-request-failed' });

    const inconsistent = mapForegroundStatus(
      snapshot({ run: { phase: 'finished', outcome: outcome({ journal: 'not-attempted' }) } }),
    );
    expect(inconsistent).toMatchObject({ state: 'error', reason: 'provider-request-failed' });
  });

  it('keeps cancellation as a detail on pending or idle, never a tenth state', () => {
    const cancelled = (pending: boolean) =>
      mapForegroundStatus(
        snapshot({
          pending,
          run: {
            phase: 'finished',
            outcome: outcome({ terminal: 'cancelled', journal: 'incomplete', reason: null }),
          },
        }),
      );

    expect(cancelled(true)).toMatchObject({
      state: 'pending',
      detail: 'cancelled',
      reason: 'foreground-cancelled',
    });
    expect(cancelled(false)).toMatchObject({
      state: 'idle',
      detail: 'cancelled',
      reason: 'foreground-cancelled',
    });
    for (const state of [cancelled(true).state, cancelled(false).state]) {
      expect(SYNC_DISPLAY_STATES).toContain(state);
    }
  });

  it('reports a stale completion as a fixed error and never as success', () => {
    const stale = mapForegroundStatus(
      snapshot({
        currentScope: SCOPE,
        lastSuccess: SUCCESS,
        run: { phase: 'finished', outcome: outcome({ terminal: 'stale' }) },
      }),
    );
    expect(stale).toMatchObject({ state: 'error', reason: 'stale-session' });
    // A stale terminal cannot manufacture completion: the only label is the
    // previously persisted, current-scope historical value.
    expect(stale.lastSuccess).toContain('dav.example.test/books');
  });
});

describe('formatOutcome', () => {
  it('returns three separately labelled rows with reading state not applied', () => {
    const rows = formatOutcome(
      outcome({ terminal: 'reconciled', journal: 'converged', content: { status: 'not-checked' } }),
    );
    expect(rows.map(row => row.outcome)).toEqual(['journal', 'content', 'application']);
    expect(new Set(rows.map(row => row.label)).size).toBe(3);
    expect(rows[0]?.value).toMatch(/journal/i);
    expect(rows[1]?.value).toBe('Not checked');
    expect(rows[2]?.value).toBe('Not applied');
  });

  it('scopes verified content to new references and never to the whole library', () => {
    const rows = formatOutcome(
      outcome({ content: { status: 'prepared', verifiedObjects: 2, scope: 'new-references-only' } }),
    );
    expect(rows[1]?.value).toContain('2');
    expect(rows[1]?.value).toMatch(/new reference/i);
    expect(rows[1]?.value).not.toMatch(/all/i);
  });

  it('keeps reader state not applied even if a malformed outcome claims otherwise', () => {
    const malformed = { ...outcome(), application: 'applied' } as unknown as ForegroundOutcomeView;
    expect(formatOutcome(malformed)[2]?.value).toBe('Not applied');
  });
});

describe('materialization results', () => {
  const BOOK_A = 'a'.repeat(64);
  const BOOK_C = 'c'.repeat(64);
  const HIGHLIGHT_ID = '22222222-2222-4222-8222-222222222222';

  const MIXED_REPORT: MaterializationReport = {
    reviewedRevision: 7,
    publications: [
      {
        bookId: BOOK_A,
        outcome: { kind: 'applied', revision: 8 },
        entities: [
          { entityKey: `${BOOK_A}/book`, outcome: { kind: 'applied', revision: 8 } },
          {
            entityKey: `${BOOK_A}/highlight/${HIGHLIGHT_ID}`,
            outcome: { kind: 'applied', revision: 8 },
          },
        ],
      },
      {
        bookId: BOOK_C,
        outcome: { kind: 'deferred', reason: 'annotation-conflict' },
        entities: [
          {
            entityKey: `${BOOK_C}/highlight/${HIGHLIGHT_ID}`,
            outcome: { kind: 'deferred', reason: 'annotation-conflict' },
          },
        ],
      },
    ],
  };

  it('formats per-publication and entity rows from outcomes without changing M3 fields', () => {
    const rows = formatMaterialization(MIXED_REPORT);
    const publicationA = rows.find(row => row.row === 'publication' && row.bookId === BOOK_A);
    expect(publicationA).toMatchObject({
      row: 'publication',
      status: 'applied',
      label: 'Publication',
      value: APPLIED_MESSAGE,
      revision: 8,
      reason: null,
    });
    const publicationC = rows.find(row => row.row === 'publication' && row.bookId === BOOK_C);
    expect(publicationC).toMatchObject({
      row: 'publication',
      status: 'deferred',
      value: REASON_MESSAGES['annotation-conflict'],
      reason: 'annotation-conflict',
      revision: null,
    });
    expect(rows.filter(row => row.row === 'entity' && row.bookId === BOOK_A)).toHaveLength(2);
    const entityC = rows.find(row => row.row === 'entity' && row.bookId === BOOK_C);
    expect(entityC).toMatchObject({
      status: 'deferred',
      value: REASON_MESSAGES['annotation-conflict'],
      reason: 'annotation-conflict',
    });

    const composed = formatForegroundResult(
      outcome({
        journal: 'converged',
        content: { status: 'prepared', verifiedObjects: 2, scope: 'new-references-only' },
        materialization: MIXED_REPORT,
      }),
    );
    expect(composed.outcomes.map(row => row.outcome)).toEqual([
      'journal',
      'content',
      'application',
    ]);
    expect(composed.outcomes[0]?.value).toBe('Synchronized (journal only)');
    expect(composed.outcomes[2]?.value).toBe('Not applied');
    expect(composed.materialization).toEqual(rows);
    expect(outcome({ materialization: MIXED_REPORT }).application).toBe('not-applied');
  });

  it('lists every deferred entity with its named reason and zero applied rows', () => {
    const allDeferred: MaterializationReport = {
      reviewedRevision: 10,
      publications: [
        {
          bookId: BOOK_A,
          outcome: { kind: 'deferred', reason: 'reader-busy' },
          entities: [
            { entityKey: `${BOOK_A}/book`, outcome: { kind: 'deferred', reason: 'contention' } },
            {
              entityKey: `${BOOK_A}/highlight/${HIGHLIGHT_ID}`,
              outcome: { kind: 'deferred', reason: 'annotation-conflict' },
            },
          ],
        },
        {
          bookId: BOOK_C,
          outcome: { kind: 'deferred', reason: 'local-divergence' },
          entities: [
            {
              entityKey: `${BOOK_C}/highlight/${HIGHLIGHT_ID}`,
              outcome: { kind: 'deferred', reason: 'pending-capture' },
            },
          ],
        },
      ],
    };
    const rows = formatMaterialization(allDeferred);
    expect(rows.filter(row => row.status === 'applied')).toHaveLength(0);
    expect(
      rows
        .filter(row => row.row === 'entity')
        .map(row => [row.entityKey, row.reason, row.value]),
    ).toEqual([
      [`${BOOK_A}/book`, 'contention', REASON_MESSAGES.contention],
      [
        `${BOOK_A}/highlight/${HIGHLIGHT_ID}`,
        'annotation-conflict',
        REASON_MESSAGES['annotation-conflict'],
      ],
      [
        `${BOOK_C}/highlight/${HIGHLIGHT_ID}`,
        'pending-capture',
        REASON_MESSAGES['pending-capture'],
      ],
    ]);
    for (const row of rows) {
      expect(row.status).toBe('deferred');
      expect(row.reason).not.toBeNull();
      if (row.reason !== null) expect(row.value).toBe(REASON_MESSAGES[row.reason]);
    }
    expect(rows.filter(row => row.row === 'publication').map(row => row.reason)).toEqual([
      'reader-busy',
      'local-divergence',
    ]);

    const composed = formatForegroundResult(
      outcome({
        journal: 'converged',
        content: { status: 'prepared', verifiedObjects: 1, scope: 'new-references-only' },
        materialization: allDeferred,
      }),
    );
    expect(composed.outcomes[0]?.value).toBe('Synchronized (journal only)');
    expect(composed.outcomes[2]?.value).toBe('Not applied');
    expect(composed.materialization.filter(row => row.status === 'applied')).toHaveLength(0);
  });

  it('treats an absent materialization report as not evaluated', () => {
    const withoutMaterialization = outcome();
    const composed = formatForegroundResult(withoutMaterialization);
    expect(withoutMaterialization.application).toBe('not-applied');
    expect(composed.outcomes.map(row => row.outcome)).toEqual([
      'journal',
      'content',
      'application',
    ]);
    expect(composed.outcomes[2]?.value).toBe('Not applied');
    expect(composed.materialization).toEqual([
      {
        row: 'summary',
        status: 'not-evaluated',
        label: 'Materialization',
        value: MATERIALIZATION_NOT_EVALUATED,
        bookId: null,
        entityKey: null,
        revision: null,
        reason: null,
      },
    ]);
    expect(formatMaterialization(undefined)).toEqual(composed.materialization);
    expect(formatMaterialization(null)).toEqual(composed.materialization);
  });

  it('formats unchanged outcomes and every closed deferred/refused reason with fixed copy', () => {
    const unchanged = formatMaterialization({
      reviewedRevision: 2,
      publications: [
        { bookId: BOOK_A, outcome: { kind: 'unchanged', revision: 2 }, entities: [] },
      ],
    });
    expect(unchanged).toHaveLength(1);
    expect(unchanged[0]).toMatchObject({
      row: 'publication',
      status: 'unchanged',
      value: UNCHANGED_MESSAGE,
      revision: 2,
      reason: null,
    });

    for (const reason of DEFERRED_REASONS) {
      const rows = formatMaterialization({
        reviewedRevision: 1,
        publications: [
          {
            bookId: BOOK_A,
            outcome: { kind: 'deferred', reason },
            entities: [{ entityKey: `${BOOK_A}/book`, outcome: { kind: 'deferred', reason } }],
          },
        ],
      });
      expect(rows.map(row => row.status), reason).toEqual(['deferred', 'deferred']);
      for (const row of rows) {
        expect(row.reason, reason).toBe(reason);
        expect(row.value, reason).toBe(REASON_MESSAGES[reason]);
        expect(row.revision, reason).toBeNull();
      }
    }
    for (const reason of REFUSED_REASONS) {
      const rows = formatMaterialization({
        reviewedRevision: 1,
        publications: [
          {
            bookId: BOOK_A,
            outcome: { kind: 'refused', reason },
            entities: [{ entityKey: `${BOOK_A}/book`, outcome: { kind: 'refused', reason } }],
          },
        ],
      });
      expect(rows.map(row => row.status), reason).toEqual(['refused', 'refused']);
      for (const row of rows) {
        expect(row.reason, reason).toBe(reason);
        expect(row.value, reason).toBe(REASON_MESSAGES[reason]);
        expect(row.revision, reason).toBeNull();
      }
    }
  });

  it('maps unknown variants, reasons and malformed reports to sanitized error rows', () => {
    const sentinels = [
      "'; DROP TABLE books; --",
      '<img src=x onerror=alert(1)>',
      '/home/minima/.local/share/minima/minima.sqlite3',
      'PRIVATE-NOTE-TEXT',
      'Bearer SECRET-TOKEN',
    ];
    const withOutcome = (value: unknown) =>
      ({
        reviewedRevision: 3,
        publications: [
          {
            bookId: BOOK_A,
            outcome: value,
            entities: [{ entityKey: `${BOOK_A}/book`, outcome: value }],
          },
        ],
      }) as unknown as MaterializationReport;

    for (const sentinel of sentinels) {
      for (const suspicious of [
        { kind: sentinel },
        { kind: 'deferred', reason: sentinel },
        { kind: 'refused', reason: sentinel },
        { kind: 'applied', revision: sentinel },
      ]) {
        const rows = formatMaterialization(withOutcome(suspicious));
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          expect(row.status).toBe('error');
          expect(row.value).toBe(MATERIALIZATION_ERROR_MESSAGE);
          expect(row.reason).toBeNull();
          expect(row.revision).toBeNull();
        }
        expect(JSON.stringify(rows)).not.toContain(sentinel);
      }

      const badBook = formatMaterialization({
        reviewedRevision: 1,
        publications: [
          { bookId: sentinel, outcome: { kind: 'applied', revision: 1 }, entities: [] },
        ],
      } as unknown as MaterializationReport);
      expect(badBook).toHaveLength(1);
      expect(badBook[0]).toMatchObject({
        row: 'publication',
        status: 'error',
        bookId: null,
        entityKey: null,
        value: MATERIALIZATION_ERROR_MESSAGE,
        reason: null,
        revision: null,
      });
      expect(JSON.stringify(badBook)).not.toContain(sentinel);

      const badEntityKey = formatMaterialization({
        reviewedRevision: 1,
        publications: [
          {
            bookId: BOOK_A,
            outcome: { kind: 'applied', revision: 1 },
            entities: [{ entityKey: sentinel, outcome: { kind: 'applied', revision: 1 } }],
          },
        ],
      } as unknown as MaterializationReport);
      expect(badEntityKey).toHaveLength(2);
      const entityRow = badEntityKey.find(row => row.row === 'entity');
      expect(entityRow?.value).toBe(APPLIED_MESSAGE);
      expect(entityRow?.entityKey).toBeNull();
      expect(JSON.stringify(badEntityKey)).not.toContain(sentinel);
    }

    const malformed = formatMaterialization('not-a-report' as unknown as MaterializationReport);
    expect(malformed).toEqual([
      {
        row: 'summary',
        status: 'error',
        label: 'Materialization',
        value: MATERIALIZATION_ERROR_MESSAGE,
        bookId: null,
        entityKey: null,
        revision: null,
        reason: null,
      },
    ]);
  });
});

describe('last success scoping', () => {
  it('labels a matching historical completion with destination, scope and the journal-only phrase', () => {
    const label = formatLastSuccess(SUCCESS, SCOPE, NOW);
    expect(label).not.toBeNull();
    const text = label ?? '';
    expect(text).not.toContain(SUCCESS.completedAt);
    expect(text).toContain('WebDAV, dav.example.test/books, ');
    expect(text).not.toContain('https://');
    expect(text).toContain('current configuration');
    expect(text).toContain('Journal synchronized; book files and reading state not verified');
    expect(text).not.toContain(SCOPE.configurationId);
    expect(text).not.toContain('config-opaque');
  });

  it('suppresses a completion from a replacement configuration, destination or provider', () => {
    expect(currentJournalSuccess(SUCCESS, { ...SCOPE, configurationId: 'config-opaque-other' })).toBeNull();
    expect(
      currentJournalSuccess(SUCCESS, { ...SCOPE, destination: 'https://other.example.test/books' }),
    ).toBeNull();
    expect(currentJournalSuccess(SUCCESS, { ...SCOPE, kind: 'dropbox' })).toBeNull();
    expect(currentJournalSuccess(SUCCESS, null)).toBeNull();
    expect(currentJournalSuccess(null, SCOPE)).toBeNull();
    expect(formatLastSuccess(SUCCESS, { ...SCOPE, configurationId: '' }, NOW)).toBeNull();

    const current = mapForegroundStatus(snapshot({ currentScope: SCOPE, lastSuccess: SUCCESS }));
    expect(current.lastSuccess).toContain('dav.example.test/books');
    const replacement = mapForegroundStatus(
      snapshot({
        currentScope: { ...SCOPE, configurationId: 'config-opaque-replacement' },
        lastSuccess: SUCCESS,
      }),
    );
    expect(replacement.lastSuccess).toBeNull();
  });
});

describe('last success wording for a reader', () => {
  const DROPBOX_SCOPE: JournalScope = { configurationId: 'config-opaque-dbx', kind: 'dropbox', destination: '/' };
  const localTime = (date: Date) => new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date);

  it('names the Dropbox app folder and never the bare root', () => {
    const completed = new Date(2026, 11, 23, 16, 36);
    const text =
      formatLastSuccess({ scope: DROPBOX_SCOPE, completedAt: completed.toISOString() }, DROPBOX_SCOPE, NOW) ?? '';
    expect(text).toContain('current configuration: its own folder in Dropbox (Apps), ');
    expect(text).not.toContain('Dropbox, its own folder');
    expect(text).not.toMatch(/, \/[, .]/);
    expect(text).toContain('Journal synchronized; book files and reading state not verified');
  });

  it('reads a completion from today as the time only', () => {
    const completed = new Date(2026, 11, 23, 16, 36);
    const text = formatLastSuccess({ scope: SCOPE, completedAt: completed.toISOString() }, SCOPE, NOW) ?? '';
    expect(text).toContain(`, today at ${localTime(completed)}.`);
    expect(text).not.toContain('Today');
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('reads a completion from another day as the device date and time, never ISO', () => {
    const completed = new Date(2026, 11, 20, 9, 5);
    const text = formatLastSuccess({ scope: SCOPE, completedAt: completed.toISOString() }, SCOPE, NOW) ?? '';
    const expected = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(completed);
    expect(text).toContain(expected);
    expect(text).not.toContain('Today');
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});

describe('fixed foreground copy', () => {
  it('provides one distinct, actionable fixed sentence per known reason', () => {
    const messages = STATUS_REASONS.map(reason => foregroundReasonMessage(reason) ?? '');
    expect(messages.every(message => message.length > 0)).toBe(true);
    expect(new Set(messages).size).toBe(STATUS_REASONS.length);
    const forbidden = ['{', '}', 'http://', 'https://x.y/z', ' at ', '<', '>'];
    for (const [index, message] of messages.entries()) {
      expect(message, STATUS_REASONS[index]).toMatch(/[.!?]$/);
      for (const token of forbidden) {
        expect(message, `${STATUS_REASONS[index]} contains ${token}`).not.toContain(token);
      }
    }
  });

  it('covers the whole native taxonomy plus the foreground-only reasons', () => {
    const foregroundOnly = [
      'offline',
      'journal-contention',
      'cloud-restarted',
      'runtime-unavailable',
      'capture-budget',
      'foreground-cancelled',
      'setup-absent',
      'consent-missing',
      'preparation-missing',
    ] as const;
    const expected = new Set<string>([...SYNC_ERROR_CODES, ...foregroundOnly]);
    expect(new Set(STATUS_REASONS)).toEqual(expected);
    expect(STATUS_REASONS).toHaveLength(expected.size);
    expect(new Set(STATUS_REASONS).size).toBe(STATUS_REASONS.length);
    for (const code of foregroundOnly) {
      expect(foregroundReasonMessage(code), code).not.toBeNull();
    }
  });

  it('never lets an injected raw reason survive formatting', () => {
    const fallback = foregroundReasonMessage('made-up-reason');
    expect(fallback).toBeTruthy();
    expect(fallback).toBe(foregroundReasonMessage(''));
    const sentinels = [
      "'; DROP TABLE books; --",
      '<img src=x onerror=alert(1)>',
      '/home/minima/.local/share/minima/minima.sqlite3',
      'PRIVATE-NOTE-TEXT',
      'keyring:minima-sync-provider',
      'Bearer SECRET-TOKEN',
    ];
    for (const sentinel of sentinels) {
      const message = foregroundReasonMessage(sentinel);
      expect(message).toBe(fallback);
      expect(message).not.toContain(sentinel);
      const view = mapForegroundStatus(
        snapshot({
          run: {
            phase: 'finished',
            outcome: { ...outcome({ terminal: 'failed', journal: 'incomplete' }), reason: sentinel } as unknown as ForegroundOutcomeView,
          },
        }),
      );
      expect(view).toMatchObject({ state: 'error', reason: 'provider-request-failed' });
      expect(foregroundReasonMessage(view.reason)).not.toContain(sentinel);
    }
  });

  it('states local retention without promising unchanged edits or verified remote content', () => {
    expect(LOCAL_RETENTION_COPY).toMatch(/local/i);
    expect(LOCAL_RETENTION_COPY).toMatch(/reading state/i);
    expect(LOCAL_RETENTION_COPY).toMatch(/notes/i);
    for (const forbidden of ['unchanged', 'not changed', 'nothing changed', 'all data', 'all remote content', 'verified']) {
      expect(LOCAL_RETENTION_COPY.toLowerCase()).not.toContain(forbidden);
    }
  });

  it('describes cancellation detail without adding a state', () => {
    expect(foregroundDetailMessage('cancel-pending')).toMatch(/cancel/i);
    expect(foregroundDetailMessage('cancelled')).toMatch(/cancel/i);
    expect(foregroundDetailMessage(null)).toBeNull();
  });

  it('declares exactly the nine display states', () => {
    expect(SYNC_DISPLAY_STATES).toEqual([
      'disabled',
      'authorizing',
      'idle',
      'pending',
      'synchronizing',
      'offline',
      'needs authorization',
      'conflict',
      'error',
    ]);
  });

  it('uses the plain catalog sentence for conflict and leaves every other state label unchanged', () => {
    expect(strings.conflictMessage).toBe(
      'Two versions of a book need your choice. Choose in Synchronized books.',
    );
    expect(FOREGROUND_STATE_LABELS).toEqual({
      disabled: 'Synchronization disabled',
      authorizing: 'Authorizing the provider',
      idle: 'Ready to synchronize',
      pending: 'Pending changes',
      synchronizing: 'Synchronizing',
      offline: 'Provider unreachable',
      'needs authorization': 'Authorization required',
      conflict: strings.conflictMessage,
      error: 'Synchronization failed',
    });
  });

  it('keeps conflict as the journal-contention state and drops the old jargon from the source', () => {
    const failed = mapForegroundStatus(
      snapshot({
        run: {
          phase: 'finished',
          outcome: {
            ...outcome({ terminal: 'failed', journal: 'incomplete' }),
            reason: 'journal-contention',
          } as unknown as ForegroundOutcomeView,
        },
      }),
    );
    expect(failed).toMatchObject({ state: 'conflict', reason: 'journal-contention' });
    expect(FOREGROUND_STATE_LABELS[failed.state]).toBe(strings.conflictMessage);

    const source = readFileSync(new URL('./foreground-status.ts', import.meta.url), 'utf8').toLowerCase();
    for (const phrase of [['journal', 'conflict'].join(' '), ['review', 'required'].join(' ')]) {
      expect(source).not.toContain(phrase);
    }
  });
});

describe('purity', () => {
  it('has no runtime platform or provider import and cannot read a book-opening busy flag', () => {
    const source = readFileSync(new URL('./foreground-status.ts', import.meta.url), 'utf8');
    const importStatements = source.match(/^import .*;$/gm) ?? [];
    expect(importStatements).toHaveLength(6);
    expect(source).toMatch(/^import type .* from '\.\/provider-session';$/m);
    expect(source).toMatch(/^import .* from '\.\/materialization-contract';$/m);
    expect(source).toMatch(/^import \{ messageFor \} from '\.\/settings';$/m);
    // Pure copy and pure formatting only: none of these modules reaches the platform or a provider.
    expect(source).toMatch(/^import \{ syncStrings \} from '\.\/sync-strings';$/m);
    expect(source).toMatch(/^import \{ settingsStrings, strings \} from '\.\.\/strings';$/m);
    expect(source).toMatch(/^import \{ whenSynchronized, webdavDestinationLabel \} from '\.\/sync-section';$/m);
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
    expect(specifiers).toEqual([
      './provider-session', './materialization-contract', './settings', '../strings', './sync-strings', './sync-section',
    ]);
    for (const specifier of specifiers) {
      expect(specifier).not.toMatch(/svelte|@tauri-apps|sqlite|native-|publication-providers|foreground-session/);
    }
    expect(source).not.toMatch(/@tauri-apps|\bsqlite\b|\bdocument\.|\bwindow\./);
    expect(source.toLowerCase()).not.toContain('busy');
  });
});
