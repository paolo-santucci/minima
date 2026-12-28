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
import { exportStrings } from './export-strings';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { validateTemplate, type TemplateKind, type TemplateRole } from './export-template';
import { validateHighlightTemplate } from './highlight-template';
import { MAX_FOLDER_PATH_BYTES, parseVaultPath } from './safe-path';

export const SETTING_KEYS = [
  'obsidian.notesFolder',
  'obsidian.coversFolder',
  'obsidian.noteTitleTemplate',
  'obsidian.noteTemplate',
  'obsidian.highlightTemplate',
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
/** Wire codes of `settings_*` rejections, as the native `SettingsErrorCode` serialises them. */
export type SettingsErrorCode = 'invalid-request' | 'storage-error';

/** Typed settings failure. Carries only a code and a fixed sentence: never native text. */
export class SettingsStoreError extends Error {
  constructor(readonly code: SettingsErrorCode) {
    super(code === 'invalid-request'
      ? 'The settings store refused this value.'
      : 'The local settings store reported a failure; retry the operation.');
    this.name = 'SettingsStoreError';
  }
}

/** Reduces any rejection to a {@link SettingsStoreError}; only the code survives. */
function settingsRejection(error: unknown): SettingsStoreError {
  const code = isRecord(error) ? error.code : undefined;
  return new SettingsStoreError(code === 'invalid-request' ? 'invalid-request' : 'storage-error');
}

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

/** The format highlights had before it could be changed: existing notes stay as they are. */
const HIGHLIGHT_TEMPLATE = ['> {{highlight}}', '{{#note}}', '', '{{note}}', '{{/note}}'].join('\n');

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
  'obsidian.highlightTemplate': HIGHLIGHT_TEMPLATE,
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

/** C0, DEL and C1 controls: none may appear in a stored folder. */
const FOLDER_CONTROL = /[\x00-\x1f\x7f-\x9f]/;

/** True when a UTF-16 surrogate has no partner, so the text is not well-formed. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xdc00 && unit <= 0xdfff) return true;
    if (unit < 0xd800 || unit > 0xdbff) continue;
    const next = text.charCodeAt(i + 1);
    if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
    i += 1; // skip the low half of the valid pair
  }
  return false;
}

/**
 * Checks one value against its key before it is stored.
 * @returns null when valid, otherwise a sentence for the inline error.
 */
export function validateSetting(key: SettingKey, value: string): string | null {
  // Serde refuses a lone surrogate, and JSON.stringify would silently escape it.
  if (hasLoneSurrogate(value)) return exportStrings.valueForbidden;
  // The native cap applies to the JSON text, where quotes and newlines are escaped.
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_SETTING_BYTES) return exportStrings.valueTooLong;
  if (key === 'obsidian.highlightTemplate') return validateHighlightTemplate(value);
  const rule = TEMPLATE_RULES[key];
  if (rule) return validateTemplate(value, rule.kind, rule.role);
  if (new TextEncoder().encode(value).length > MAX_FOLDER_PATH_BYTES || FOLDER_CONTROL.test(value) || parseVaultPath(value) === null) {
    return exportStrings.folderInvalid;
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

  /** Rejects with the store's failure; a native invalid-request becomes an invalid result. */
  async save(key: SettingKey, value: string): Promise<SaveSettingResult> {
    const message = validateSetting(key, value);
    if (message !== null) return { status: 'invalid', message };
    try {
      await this.store.save(key, value);
    } catch (error) {
      // The native side refused a value this validation accepted: report it as invalid.
      if (error instanceof SettingsStoreError && error.code === 'invalid-request') {
        return { status: 'invalid', message: exportStrings.valueRefused };
      }
      throw error;
    }
    return { status: 'saved' };
  }

  /** The value in effect when none is stored. */
  defaultOf(key: SettingKey): string {
    return DEFAULT_SETTINGS[key];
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
        throw settingsRejection(error);
      }
      if (!Array.isArray(rows)) throw new SettingsStoreError('storage-error');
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
        throw settingsRejection(error);
      }
    },
    async reset(key) {
      try {
        await invoke('settings_reset', { key });
      } catch (error) {
        throw settingsRejection(error);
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
