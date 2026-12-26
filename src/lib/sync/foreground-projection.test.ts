/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import {
  projectForeground,
  projectReceived,
  projectionCandidates,
  type ForegroundProjectionPorts,
  type ProjectionView,
} from './foreground-projection';
import type { Journal, Operation } from './journal';
import type { ProjectionSessionResult } from './materialization-session';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const value = { title: 'Title', author: 'Author', filename: 'book.epub' };

function book(n: number, bookId: string, parents: string[] = []): Operation {
  return { id: id(n), parents, kind: 'book', bookId, value };
}
function tombstone(n: number, bookId: string, parents: string[] = []): Operation {
  return { id: id(n), parents, kind: 'book', bookId, value: null };
}
function highlight(n: number, bookId: string): Operation {
  return { id: id(n), parents: [], kind: 'highlight', bookId, highlightId: id(900), value: null };
}
function item(bookId: string, removed = false): ProjectionView['items'][number] {
  return {
    metadata: { id: bookId, ...value },
    content: { kind: 'absent', generation: 0 },
    removed,
  } as ProjectionView['items'][number];
}
function view(operations: Operation[], extra: Partial<ProjectionView> = {}): ProjectionView {
  const journal: Journal = { version: 2, operations };
  return { revision: 4, journal, observed: {}, items: [item(A), item(B)], ...extra };
}
function applied(bookId: string): ProjectionSessionResult {
  return {
    kind: 'report',
    report: {
      reviewedRevision: 4,
      publications: [{ bookId, outcome: { kind: 'applied', revision: 5 }, entities: [] }],
    },
    refresh: { kind: 'refreshed' },
  };
}
function ports(
  project: (bookId: string) => Promise<ProjectionSessionResult>,
  current = () => true,
): ForegroundProjectionPorts & { projected: string[] } {
  const projected: string[] = [];
  return {
    projected,
    read: async () => view([book(1, A), book(2, B)]),
    session: {
      generation: () => 0,
      isCurrent: current,
      projectPublication: async bookId => {
        projected.push(bookId);
        return project(bookId);
      },
    },
  };
}
const outcomes = (result: Awaited<ReturnType<typeof projectForeground>>) =>
  result.report.publications.map(publication => [publication.bookId, publication.outcome]);

describe('projectionCandidates', () => {
  it('selects only catalog publications with an unobserved or concurrent book or highlight head', () => {
    expect(projectionCandidates(view([book(1, A), book(2, B)], {
      observed: { [A + '/book']: id(1) },
    }))).toEqual([B]);
    expect(projectionCandidates(view([book(1, A), highlight(2, A)], {
      observed: { [A + '/book']: id(1) },
    }))).toEqual([A]);
    expect(projectionCandidates(view([book(1, A), book(2, A)], {
      observed: { [A + '/book']: id(1) },
    }))).toEqual([A]);
  });

  it('ignores progress, remote-only publications and highlights of removed publications', () => {
    const progress: Operation = {
      id: id(3), parents: [], kind: 'progress', bookId: A, deviceId: id(901),
      value: { cfi: null, wordsPerMinute: 200, readAt: '2026-01-01T00:00:00Z' },
    };
    expect(projectionCandidates(view([progress]))).toEqual([]);
    expect(projectionCandidates(view([book(1, A)], { items: [] }))).toEqual([]);
    expect(projectionCandidates(view([highlight(2, A)], { items: [item(A, true)] }))).toEqual([]);
  });

  it('yields no candidate when the only new heads are finished', () => {
    const finished = (n: number, finishedAt: string): Operation => ({
      id: id(n), parents: [], kind: 'finished', bookId: A, value: { finishedAt },
    });
    const observed = { [A + '/book']: id(1) };
    expect(projectionCandidates(view(
      [book(1, A), finished(4, '2026-01-01T00:00:00Z'), finished(5, '2026-01-02T00:00:00Z')],
      { observed },
    ))).toEqual([]);
  });

  it('does not reconsider a removed publication for a non-descendant live head', () => {
    expect(projectionCandidates(view([book(1, A)], { items: [item(A, true)] }))).toEqual([]);
    expect(projectionCandidates(view([book(1, A)], {
      items: [item(A, true)],
      observed: { [A + '/book']: id(10) },
    }))).toEqual([]);
    expect(projectionCandidates(view([
      book(1, A), tombstone(10, A, [id(1)]), book(11, A, [id(1)]),
    ], {
      items: [item(A, true)],
      observed: { [A + '/book']: id(10) },
    }))).toEqual([]);
  });

  it('reconsiders a removed publication for a changed live descendant head', () => {
    const operations = [
      book(1, A), tombstone(10, A, [id(1)]), book(11, A, [id(10)]),
    ];
    expect(projectionCandidates(view(operations, {
      items: [item(A, true), item(B)],
      observed: { [A + '/book']: id(10) },
    }))).toEqual([A]);
  });

  it('does not reconsider a removed publication for unchanged, tombstone or non-book heads', () => {
    expect(projectionCandidates(view([book(1, A)], {
      items: [item(A, true)],
      observed: { [A + '/book']: id(1) },
    }))).toEqual([]);
    expect(projectionCandidates(view([tombstone(10, A)], {
      items: [item(A, true)],
      observed: { [A + '/book']: id(10) },
    }))).toEqual([]);
    expect(projectionCandidates(view([
      tombstone(10, A), tombstone(11, A, [id(10)]),
    ], {
      items: [item(A, true)],
      observed: { [A + '/book']: id(10) },
    }))).toEqual([]);
    expect(projectionCandidates(view([highlight(2, A)], {
      items: [item(A, true)],
    }))).toEqual([]);
  });

  it('keeps candidate ordering unchanged across removed and live publications', () => {
    const operations = [
      book(2, B),
      book(1, A),
      tombstone(10, A, [id(1)]),
      book(11, A, [id(10)]),
    ];
    expect(projectionCandidates(view(operations, {
      items: [item(A, true), item(B)],
      observed: { [A + '/book']: id(10) },
    }))).toEqual([A, B]);
  });
});

describe('projectForeground', () => {
  it('aggregates one report and keeps a deferred publication distinct', async () => {
    const deferred: ProjectionSessionResult = {
      kind: 'report',
      report: {
        reviewedRevision: 0,
        publications: [{ bookId: A, outcome: { kind: 'deferred', reason: 'reader-busy' }, entities: [] }],
      },
      refresh: { kind: 'not-needed' },
    };
    const injected = ports(async bookId => (bookId === A ? deferred : applied(bookId)));

    const result = await projectForeground(injected, { cancelled: () => false });

    expect(result.report.reviewedRevision).toBe(4);
    expect(outcomes(result)).toEqual([
      [A, { kind: 'deferred', reason: 'reader-busy' }],
      [B, { kind: 'applied', revision: 5 }],
    ]);
    expect(result.refreshFailed).toBe(false);
  });

  it('stops before the next publication once cancelled and reports it as cancelled', async () => {
    let cancelled = false;
    const injected = ports(async bookId => {
      cancelled = true;
      return applied(bookId);
    });

    const result = await projectForeground(injected, { cancelled: () => cancelled });

    expect(injected.projected).toEqual([A]);
    expect(outcomes(result)[1]).toEqual([B, { kind: 'refused', reason: 'cancelled' }]);
  });

  it('projects nothing after the session was dismissed during the read', async () => {
    let current = true;
    const injected = ports(async bookId => applied(bookId), () => current);
    const read = injected.read;
    const result = await projectForeground({
      ...injected,
      read: async () => {
        current = false;
        return read();
      },
    }, { cancelled: () => false });

    expect(injected.projected).toEqual([]);
    expect(result.report.publications).toHaveLength(2);
  });

  it('continues after a rejected publication and surfaces commit warnings', async () => {
    const injected = ports(async bookId => {
      if (bookId === A) throw new Error('release failed');
      return { ...applied(bookId), refresh: { kind: 'failed', message: 'x' }, leaseReleaseFailed: true };
    });

    const result = await projectForeground(injected, { cancelled: () => false });

    expect(outcomes(result)[0]).toEqual([A, { kind: 'refused', reason: 'unavailable' }]);
    expect(result).toMatchObject({ refreshFailed: true, leaseReleaseFailed: true });
  });

  it('rejects without projecting when the local view cannot be read', async () => {
    const project = vi.fn();
    const injected = ports(project);

    await expect(projectForeground(
      { ...injected, read: async () => { throw new Error('storage'); } },
      { cancelled: () => false },
    )).rejects.toThrow('storage');
    expect(project).not.toHaveBeenCalled();
  });
});

describe('a book open in the reader', () => {
  it('is lent for its projection, but never for its removal', async () => {
    const injected = ports(async bookId => applied(bookId));
    const lent: string[] = [];
    await projectForeground({
      ...injected,
      read: async () => view([book(1, A), tombstone(2, B)]),
      lend: (bookId, project) => { lent.push(bookId); return project(); },
    }, { cancelled: () => false });
    expect(lent).toEqual([A]);
    expect(injected.projected).toEqual([A, B]);
  });
});

describe('projectReceived', () => {
  it('applies only the named book, and only when something waits for it', async () => {
    const waiting = ports(async bookId => applied(bookId));
    expect(await projectReceived(waiting, A)).toBe(true);
    expect(waiting.projected).toEqual([A]);

    const settled = ports(async bookId => applied(bookId));
    const read = async () => view([book(1, A)], { observed: { [A + '/book']: id(1) } });
    expect(await projectReceived({ ...settled, read }, A)).toBe(false);
    expect(settled.projected).toEqual([]);
  });

  it('brings the highlights of a book whose own version was already observed', async () => {
    const injected = ports(async bookId => applied(bookId));
    const read = async () => view([book(1, A), highlight(2, A)], { observed: { [A + '/book']: id(1) } });
    expect(await projectReceived({ ...injected, read }, A)).toBe(true);
  });

  it('never removes the book the reader is opening', async () => {
    const injected = ports(async bookId => applied(bookId));
    const read = async () => view([book(1, A), tombstone(2, A, [id(1)])], { observed: { [A + '/book']: id(1) } });
    expect(await projectReceived({ ...injected, read }, A)).toBe(false);
    expect(injected.projected).toEqual([]);
  });
});
