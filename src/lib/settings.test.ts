// SPDX-License-Identifier: MPL-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import pathCases from '../../src-tauri/src/settings_path_cases.json';
import {
  BROWSER_SETTINGS_KEY,
  DEFAULT_SETTINGS,
  MAX_SETTING_BYTES,
  SETTING_KEYS,
  SettingsRepository,
  SettingsStoreError,
  browserSettingsStore,
  nativeSettingsStore,
  validateSetting,
  type SettingsStore,
} from './settings';

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() { return items.size; },
    clear: () => items.clear(),
    getItem: key => items.get(key) ?? null,
    key: index => [...items.keys()][index] ?? null,
    removeItem: key => { items.delete(key); },
    setItem: (key, value) => { items.set(key, value); },
  };
}

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset().mockReturnValue(true);
});

describe('defaults', () => {
  it('cover all ten keys and every default validates', () => {
    expect(SETTING_KEYS).toHaveLength(11);
    for (const key of SETTING_KEYS) expect(validateSetting(key, DEFAULT_SETTINGS[key])).toBeNull();
  });
});

describe('validateSetting', () => {
  it.each(['/abs', '../up', 'a/../b', 'a\\b', 'a//b', 'a/\x07', 'a/'])('rejects the folder %j', value => {
    expect(validateSetting('obsidian.notesFolder', value)).not.toBeNull();
  });
  it.each(['', 'Books', 'Books/Notes'])('accepts the folder %j', value => {
    expect(validateSetting('map.canvasFolder', value)).toBeNull();
  });
  it('rejects a folder over 1024 bytes and any value over 16384 bytes', () => {
    expect(validateSetting('quote.folder', 'a'.repeat(1025))).not.toBeNull();
    expect(validateSetting('quote.template', '{{quote}}'.padEnd(MAX_SETTING_BYTES + 1, 'x'))).not.toBeNull();
  });
  it('measures the 16 KiB cap on the JSON text, where newlines and quotes cost two bytes', () => {
    // "x" * n encodes to n + 2 bytes; each escaped unit encodes to 2 bytes.
    expect(validateSetting('quote.template', '{{quote}}' + 'x'.repeat(MAX_SETTING_BYTES - 2 - 9))).toBeNull();
    expect(validateSetting('quote.template', '{{quote}}' + 'x'.repeat(MAX_SETTING_BYTES - 2 - 9 + 1))).not.toBeNull();
    expect(validateSetting('quote.template', '{{quote}}' + '\n'.repeat(4000))).toBeNull();
    expect(validateSetting('quote.template', '{{quote}}' + '\n'.repeat(MAX_SETTING_BYTES / 2))).not.toBeNull();
    expect(validateSetting('quote.template', '{{quote}}' + '"'.repeat(MAX_SETTING_BYTES / 2))).not.toBeNull();
  });
  it('rejects a C1 control in a folder', () => {
    expect(validateSetting('quote.folder', 'a\x85b')).not.toBeNull();
    expect(validateSetting('quote.folder', 'a\x9fb')).not.toBeNull();
    expect(validateSetting('quote.folder', 'a\xa0b')).toBeNull();
  });
  it('rejects a lone surrogate but accepts a valid pair', () => {
    const high = String.fromCharCode(0xd800);
    const low = String.fromCharCode(0xdc00);
    expect(validateSetting('quote.folder', 'a' + high)).not.toBeNull();
    expect(validateSetting('quote.folder', low + 'a')).not.toBeNull();
    expect(validateSetting('quote.folder', high + high + low)).not.toBeNull();
    expect(validateSetting('quote.titleTemplate', '{{title}}' + low)).not.toBeNull();
    expect(validateSetting('quote.folder', 'Books' + high + low)).toBeNull();
  });
  it('applies the template rules of the key', () => {
    expect(validateSetting('obsidian.noteTitleTemplate', '{{nope}}')).toContain('Unknown placeholder');
    expect(validateSetting('obsidian.noteTitleTemplate', 'a\nb')).not.toBeNull();
    expect(validateSetting('obsidian.noteTemplate', 'no highlights here')).not.toBeNull();
    expect(validateSetting('obsidian.highlightTemplate', '{{#note}}\n{{highlight}}')).not.toBeNull();
    expect(validateSetting('map.canvasTitleTemplate', '{{highlights}}')).not.toBeNull();
    expect(validateSetting('quote.titleTemplate', '{{created}}')).toBeNull();
  });
});

describe('folder rule parity with the native validator', () => {
  it('has cases of both outcomes', () => {
    expect(pathCases.some(c => c.valid)).toBe(true);
    expect(pathCases.some(c => !c.valid)).toBe(true);
  });
  it.each(pathCases)('agrees on $path', ({ path, valid }) => {
    expect(validateSetting('obsidian.notesFolder', path) === null).toBe(valid);
  });
});

describe('SettingsRepository', () => {
  function fakeStore(initial: Record<string, string> = {}) {
    const values: Record<string, string> = { ...initial };
    const store: SettingsStore = {
      load: vi.fn(async () => ({ ...values })),
      save: vi.fn(async (key, value) => { values[key] = value; }),
      reset: vi.fn(async key => { delete values[key]; }),
    };
    return { store, values };
  }

  it('merges stored values over defaults', async () => {
    const { store } = fakeStore({ 'obsidian.notesFolder': 'Books' });
    const model = await new SettingsRepository(store).load();
    expect(model['obsidian.notesFolder']).toBe('Books');
    expect(model['map.canvasFolder']).toBe('');
  });

  it('falls back to the default for a stored value that no longer validates', async () => {
    const { store } = fakeStore({ 'obsidian.notesFolder': '../escape' });
    expect((await new SettingsRepository(store).load())['obsidian.notesFolder']).toBe('');
  });

  it('rejects an invalid value without storing it', async () => {
    const { store } = fakeStore();
    const result = await new SettingsRepository(store).save('obsidian.noteTitleTemplate', '{{bogus}}');
    expect(result).toEqual({ status: 'invalid', message: 'Unknown placeholder {{bogus}}.' });
    expect(store.save).not.toHaveBeenCalled();
  });

  it('stores a valid value and reset returns the default', async () => {
    const { store, values } = fakeStore();
    const repository = new SettingsRepository(store);
    expect(await repository.save('quote.folder', 'Quotes')).toEqual({ status: 'saved' });
    expect(values['quote.folder']).toBe('Quotes');
    expect(await repository.reset('quote.folder')).toBe('');
    expect(values['quote.folder']).toBeUndefined();
  });

  it('maps a native invalid-request refusal to the typed invalid result', async () => {
    const { store } = fakeStore();
    vi.mocked(store.save).mockRejectedValue(new SettingsStoreError('invalid-request'));
    expect(await new SettingsRepository(store).save('quote.folder', 'Q')).toEqual({
      status: 'invalid',
      message: 'This value cannot be saved.',
    });
  });

  it('propagates a storage failure instead of reporting a save', async () => {
    const { store } = fakeStore();
    vi.mocked(store.save).mockRejectedValue(new Error('disk'));
    await expect(new SettingsRepository(store).save('quote.folder', 'Q')).rejects.toThrow('disk');
  });
});

describe('native store', () => {
  it('is absent outside Tauri', () => {
    host.isTauri.mockReturnValue(false);
    expect(nativeSettingsStore()).toBeUndefined();
  });

  it('decodes rows, dropping unknown keys and values that are not JSON strings', async () => {
    host.invoke.mockResolvedValue([
      { key: 'obsidian.notesFolder', value: '"Books"' },
      { key: 'map.canvasFolder', value: '42' },
      { key: 'quote.folder', value: 'not json' },
      { key: 'unknown.key', value: '"x"' },
      'garbage',
    ]);
    expect(await nativeSettingsStore()?.load()).toEqual({ 'obsidian.notesFolder': 'Books' });
    expect(host.invoke).toHaveBeenCalledWith('settings_load');
  });

  it('sends the value as JSON text and the key alone on reset', async () => {
    host.invoke.mockResolvedValue(null);
    const store = nativeSettingsStore();
    await store?.save('quote.folder', 'Q "1"');
    await store?.reset('quote.folder');
    expect(host.invoke).toHaveBeenNthCalledWith(1, 'settings_save', { key: 'quote.folder', value: JSON.stringify('Q "1"') });
    expect(host.invoke).toHaveBeenNthCalledWith(2, 'settings_reset', { key: 'quote.folder' });
  });

  it('rejects a malformed reply and sanitizes native rejections', async () => {
    host.invoke.mockResolvedValueOnce({ not: 'a list' });
    await expect(nativeSettingsStore()?.load()).rejects.toMatchObject({ code: 'storage-error' });
    host.invoke.mockRejectedValueOnce(new Error('SELECT * FROM settings /home/private'));
    const failure = await nativeSettingsStore()?.save('quote.folder', 'Q').catch((error: Error) => error);
    expect(failure).toMatchObject({ code: 'storage-error' });
    expect(String((failure as Error).message)).not.toContain('SELECT');
  });

  it('keeps the invalid-request wire code and a typed error class', async () => {
    host.invoke.mockRejectedValueOnce({ code: 'invalid-request', message: 'native detail' });
    const failure = await nativeSettingsStore()?.save('quote.folder', 'Q').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SettingsStoreError);
    expect(failure).toMatchObject({ code: 'invalid-request' });
    expect(String((failure as Error).message)).not.toContain('native detail');
    host.invoke.mockRejectedValueOnce({ code: 'invalid_request' });
    expect(await nativeSettingsStore()?.reset('quote.folder').catch((error: unknown) => error)).toMatchObject({ code: 'storage-error' });
  });
});

describe('browser store', () => {
  it('round-trips under minima.settings.v1', async () => {
    const storage = memoryStorage();
    const store = browserSettingsStore(storage);
    await store.save('quote.folder', 'Q');
    await store.save('obsidian.notesFolder', 'N');
    expect(JSON.parse(storage.getItem(BROWSER_SETTINGS_KEY) ?? '')).toEqual({ 'quote.folder': 'Q', 'obsidian.notesFolder': 'N' });
    await store.reset('quote.folder');
    expect(await store.load()).toEqual({ 'obsidian.notesFolder': 'N' });
  });

  it('treats corrupt or foreign content as empty and ignores non-string values', async () => {
    const storage = memoryStorage();
    storage.setItem(BROWSER_SETTINGS_KEY, '{oops');
    expect(await browserSettingsStore(storage).load()).toEqual({});
    storage.setItem(BROWSER_SETTINGS_KEY, JSON.stringify({ 'quote.folder': 5, 'other': 'x', 'map.canvasFolder': 'M' }));
    expect(await browserSettingsStore(storage).load()).toEqual({ 'map.canvasFolder': 'M' });
  });
});
