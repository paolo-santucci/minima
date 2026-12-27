/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSentJournal, saveSentJournal, unsentChanges } from './sent-journal';

const store = (initial: string | null = null) => {
  let value = initial;
  vi.stubGlobal('localStorage', { getItem: () => value, setItem: (_key: string, next: string) => { value = next; } });
};
afterEach(() => vi.unstubAllGlobals());

describe('sent journal mark', () => {
  it('reads back what a converged run recorded, and nothing else', () => {
    store();
    expect(loadSentJournal()).toBeNull();
    saveSentJournal({ configurationId: 'c1', operations: 7, secret: 'x' } as never);
    expect(loadSentJournal()).toEqual({ configurationId: 'c1', operations: 7 });
  });

  it.each(['{', '7', 'null', '{"configurationId":1,"operations":2}', '{"configurationId":"c1","operations":1.5}'])('ignores a stored %s', (text) => {
    store(text);
    expect(loadSentJournal()).toBeNull();
  });

  it('works without storage', () => {
    const fail = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
    expect(loadSentJournal()).toBeNull();
    expect(() => saveSentJournal({ configurationId: 'c1', operations: 1 })).not.toThrow();
  });
});

describe('unsent changes', () => {
  const sent = { configurationId: 'c1', operations: 7 };
  const base = { pending: false, operations: 7, sent, configurationId: 'c1' };
  it.each([
    ['none after a converged run', base, 'none'],
    ['waiting when the journal has grown', { ...base, operations: 8 }, 'waiting'],
    ['waiting for work not captured yet, whatever else is known', { ...base, pending: true, operations: null }, 'waiting'],
    ['unknown before the journal was read', { ...base, operations: null }, 'unknown'],
    ['unknown when no run was recorded', { ...base, sent: null }, 'unknown'],
    ['unknown for another configuration', { ...base, configurationId: 'c2' }, 'unknown'],
  ] as const)('is %s', (_label, input, expected) => expect(unsentChanges(input)).toBe(expected));
});
