// SPDX-License-Identifier: MPL-2.0
/**
 * Device-local export settings (spec UX-017): the ten keys, their defaults,
 * validation and persistence. Nothing here is synchronized. The vault grant is
 * not a setting; it lives only on the native side.
 *
 * {@link SettingsRepository} owns defaults and validation. Where the values are
 * kept is a {@link SettingsStore}: the native `settings` table under Tauri, or
 * `localStorage` in the browser preview.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { validateTemplate, type TemplateKind, type TemplateRole } from './export-template';
import { MAX_REMOTE_PATH_BYTES, parseVaultPath } from './safe-path';
import { syncFailure, syncRejection } from './sync/provider-session';

export const SETTING_KEYS = [
  'obsidian.notesFolder',
  'obsidian.coversFolder',
  'obsidian.noteTitleTemplate',
  'obsidian.noteTemplate',
  'map.canvasFolder',
  'map.coversFolder',
  'map.canvasTitleTemplate',
  'quote.folder',
  'quote.titleTemplate',
  'quote.template',
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];
export type SettingsModel = Readonly<Record<SettingKey, string>>;
export type StoredSettings = Partial<Record<SettingKey, string>>;

/** Same bound the native side enforces on every value. */
export const MAX_SETTING_BYTES = 16384;
/** Browser-preview storage key; the value is a JSON object of setting values. */
export const BROWSER_SETTINGS_KEY = 'minima.settings.v1';

const NOTE_TEMPLATE = [
  '---',
  'title: "{{title}}"',
  'authors: {{authors}}',
  'year: {{year}}',
  'publisher: "{{publisher}}"',
  'pages: {{pages}}',
  'genres: {{genres}}',
  'series: "{{series}}"',
  'number: {{number}}',
  'isbn: "{{isbn}}"',
  'isbn13: "{{isbn13}}"',
  'cover: "{{cover}}"',
  'minima_id: "{{minima_id}}"',
  'type: book',
  '---',
  '',
  '# {{title}}',
  '',
  '{{highlights}}',
].join('\n');

const QUOTE_TEMPLATE = [
  '---',
  'title: "{{title}}"',
  'author: "{{author}}"',
  'chapter: "{{chapter}}"',
  'minima_id: "{{minima_id}}"',
  'minima_highlight: "{{highlight_id}}"',
  'type: quote',
  '---',
  '',
  '{{quote}}',
  '',
  '— {{author}}, *{{title}}*',
  '',
  '{{note}}',
].join('\n');

/**
 * Spec defaults. Folders default to the vault root; an empty cover folder
 * means covers are not exported, and an empty `quote.folder` means "same as
 * the notes folder" (spec UX-017), resolved by the exporter.
 */
export const DEFAULT_SETTINGS: SettingsModel = Object.freeze({
  'obsidian.notesFolder': '',
  'obsidian.coversFolder': '',
  'obsidian.noteTitleTemplate': '{{title}} - {{author}}',
  'obsidian.noteTemplate': NOTE_TEMPLATE,
  'map.canvasFolder': '',
  'map.coversFolder': '',
  'map.canvasTitleTemplate': '{{title}} - Map',
  'quote.folder': '',
  'quote.titleTemplate': '{{title}} - {{created}}',
  'quote.template': QUOTE_TEMPLATE,
});

export function isSettingKey(value: unknown): value is SettingKey {
  return SETTING_KEYS.some(key => key === value);
}

interface TemplateRule { kind: TemplateKind; role: TemplateRole }
const TEMPLATE_RULES: Partial<Record<SettingKey, TemplateRule>> = {
  'obsidian.noteTitleTemplate': { kind: 'note', role: 'title' },
  'obsidian.noteTemplate': { kind: 'note', role: 'body' },
  'map.canvasTitleTemplate': { kind: 'canvas', role: 'title' },
  'quote.titleTemplate': { kind: 'quote', role: 'title' },
  'quote.template': { kind: 'quote', role: 'body' },
};

/**
 * Checks one value against its key before it is stored.
 * @returns null when valid, otherwise a sentence for the inline error.
 */
export function validateSetting(key: SettingKey, value: string): string | null {
  if (new TextEncoder().encode(value).length > MAX_SETTING_BYTES) return 'This value is too long.';
  const rule = TEMPLATE_RULES[key];
  if (rule) return validateTemplate(value, rule.kind, rule.role);
  if (new TextEncoder().encode(value).length > MAX_REMOTE_PATH_BYTES || parseVaultPath(value) === null) {
    return 'Enter a folder inside the vault, such as Books/Notes, or leave it empty.';
  }
  return null;
}

/** Outcome of a save: a rejected value is reported, never stored. */
export type SaveSettingResult = { status: 'saved' } | { status: 'invalid'; message: string };

/** Where setting values are kept. Rejects on storage failure; never validates. */
export interface SettingsStore {
  /** Stored values only; keys never saved are absent. */
  load(): Promise<StoredSettings>;
  save(key: SettingKey, value: string): Promise<void>;
  /** Deletes the stored value so the default applies. */
  reset(key: SettingKey): Promise<void>;
}

/** Defaults and validation over a {@link SettingsStore}. */
export class SettingsRepository {
  constructor(private readonly store: SettingsStore) {}

  /**
   * Every key with its stored value, or its default when none is stored. A
   * stored value that no longer validates (for example after a template rule
   * changed) is replaced by the default in memory only; it is not rewritten.
   */
  async load(): Promise<SettingsModel> {
    const stored = await this.store.load();
    const model: Record<SettingKey, string> = { ...DEFAULT_SETTINGS };
    for (const key of SETTING_KEYS) {
      const value = stored[key];
      if (value !== undefined && validateSetting(key, value) === null) model[key] = value;
    }
    return model;
  }

  async save(key: SettingKey, value: string): Promise<SaveSettingResult> {
    const message = validateSetting(key, value);
    if (message !== null) return { status: 'invalid', message };
    await this.store.save(key, value);
    return { status: 'saved' };
  }

  /** Removes the stored value and returns the default now in effect. */
  async reset(key: SettingKey): Promise<string> {
    await this.store.reset(key);
    return DEFAULT_SETTINGS[key];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Native store over `settings_load`, `settings_save` and `settings_reset`, or
 * undefined outside the Tauri shell. Rows are untrusted: an unknown key or a
 * value that is not a JSON string is dropped, a reply that is not a list is a
 * storage error, and rejections are reduced to sanitized typed errors.
 */
export function nativeSettingsStore(): SettingsStore | undefined {
  if (!isTauri()) return undefined;
  return {
    async load() {
      let rows: unknown;
      try {
        rows = await invoke<unknown>('settings_load');
      } catch (error) {
        throw syncRejection(error, 'storage-error');
      }
      if (!Array.isArray(rows)) throw syncFailure('storage-error');
      const stored: StoredSettings = {};
      for (const row of rows) {
        if (!isRecord(row) || !isSettingKey(row.key) || typeof row.value !== 'string') continue;
        let value: unknown;
        try {
          value = JSON.parse(row.value);
        } catch {
          continue;
        }
        if (typeof value === 'string') stored[row.key] = value;
      }
      return stored;
    },
    async save(key, value) {
      try {
        await invoke('settings_save', { key, value: JSON.stringify(value) });
      } catch (error) {
        throw syncRejection(error, 'storage-error');
      }
    },
    async reset(key) {
      try {
        await invoke('settings_reset', { key });
      } catch (error) {
        throw syncRejection(error, 'storage-error');
      }
    },
  };
}

/** Browser-preview store in `localStorage`; no vault, so exports download. */
export function browserSettingsStore(storage?: Storage): SettingsStore {
  // Resolved on use: composing the store must not touch localStorage.
  const area = () => storage ?? localStorage;
  const read = (): StoredSettings => {
    const raw = area().getItem(BROWSER_SETTINGS_KEY);
    if (raw === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
    if (!isRecord(parsed)) return {};
    const stored: StoredSettings = {};
    for (const key of SETTING_KEYS) {
      const value = parsed[key];
      if (typeof value === 'string') stored[key] = value;
    }
    return stored;
  };
  return {
    load: async () => read(),
    save: async (key, value) => area().setItem(BROWSER_SETTINGS_KEY, JSON.stringify({ ...read(), [key]: value })),
    reset: async key => {
      const { [key]: _removed, ...rest } = read();
      area().setItem(BROWSER_SETTINGS_KEY, JSON.stringify(rest));
    },
  };
}
