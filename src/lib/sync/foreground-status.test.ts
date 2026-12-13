/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { SYNC_ERROR_CODES } from './provider-session';
import {
  LOCAL_RETENTION_COPY,
  STATUS_REASONS,
  SYNC_DISPLAY_STATES,
  currentJournalSuccess,
  foregroundDetailMessage,
  foregroundReasonMessage,
  formatLastSuccess,
  formatOutcome,
  mapForegroundStatus,
  type ForegroundOutcomeView,
  type ForegroundProviderView,
  type ForegroundStatusSnapshot,
  type JournalScope,
  type JournalSuccessView,
  type StatusReason,
  type SyncDisplayState,
} from './foreground-status';

const SCOPE: JournalScope = {
  configurationId: 'config-opaque-7f3a',
  kind: 'webdav',
  destination: 'https://dav.example.test/books',
};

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
    expect(laterEdits.lastSuccess).toContain(SUCCESS.completedAt);
    expect(laterEdits.lastSuccess).toContain(
      'journal synchronized; book files and reading state not verified',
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
    expect(stale.lastSuccess).toContain(SUCCESS.completedAt);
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

describe('last success scoping', () => {
  it('labels a matching historical completion with destination, scope and the journal-only phrase', () => {
    const label = formatLastSuccess(SUCCESS, SCOPE);
    expect(label).not.toBeNull();
    const text = label ?? '';
    expect(text).toContain(SUCCESS.completedAt);
    expect(text).toContain(SCOPE.destination);
    expect(text).toContain('current configuration');
    expect(text).toContain('journal synchronized; book files and reading state not verified');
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
    expect(formatLastSuccess(SUCCESS, { ...SCOPE, configurationId: '' })).toBeNull();

    const current = mapForegroundStatus(snapshot({ currentScope: SCOPE, lastSuccess: SUCCESS }));
    expect(current.lastSuccess).toContain(SUCCESS.completedAt);
    const replacement = mapForegroundStatus(
      snapshot({
        currentScope: { ...SCOPE, configurationId: 'config-opaque-replacement' },
        lastSuccess: SUCCESS,
      }),
    );
    expect(replacement.lastSuccess).toBeNull();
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
});

describe('purity', () => {
  it('has no runtime platform or provider import and cannot read a book-opening busy flag', () => {
    const source = readFileSync(new URL('./foreground-status.ts', import.meta.url), 'utf8');
    const importStatements = source.match(/^import .*;$/gm) ?? [];
    expect(importStatements).toHaveLength(2);
    expect(source).toMatch(/^import type .* from '\.\/provider-session';$/m);
    expect(source).toMatch(/^import \{ messageFor \} from '\.\/settings';$/m);
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
    expect(specifiers).toEqual(['./provider-session', './settings']);
    for (const specifier of specifiers) {
      expect(specifier).not.toMatch(/svelte|@tauri-apps|sqlite|native-|publication-providers|foreground-session/);
    }
    expect(source).not.toMatch(/@tauri-apps|\bsqlite\b|\bdocument\.|\bwindow\./);
    expect(source.toLowerCase()).not.toContain('busy');
  });
});
