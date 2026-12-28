// SPDX-License-Identifier: MPL-2.0
//! Device-local settings (UX-017): Obsidian, book-map and quote-export
//! preferences.
//!
//! The `settings` table belongs to catalog schema v3 and has no sync trigger,
//! so a write here never reaches the outbox. This module only validates what
//! crosses the IPC boundary and stores it; defaults live on the TypeScript
//! side, and a reset simply deletes the row. The vault grant is not a setting.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

/// Longest stored value, as JSON text. Templates are the large case.
const MAX_VALUE_BYTES: usize = 16384;
/// Longest vault-relative folder, decoded.
const MAX_FOLDER_BYTES: usize = 1024;

/// The accepted keys; `true` marks a vault-relative folder.
const KEYS: &[(&str, bool)] = &[
    ("obsidian.notesFolder", true),
    ("obsidian.coversFolder", true),
    ("obsidian.noteTitleTemplate", false),
    ("obsidian.noteTemplate", false),
    ("obsidian.highlightTemplate", false),
    ("map.canvasFolder", true),
    ("map.coversFolder", true),
    ("map.canvasTitleTemplate", false),
    ("quote.folder", true),
    ("quote.titleTemplate", false),
    ("quote.template", false),
];

/// Wire form of one stored setting: `value` is the JSON text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Setting {
    pub(crate) key: String,
    pub(crate) value: String,
}

/// Why a request was refused. Carries no setting content or SQLite text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum SettingsErrorCode {
    InvalidRequest,
    StorageError,
}

pub(crate) struct SettingsStore(Connection);
pub(crate) type ManagedSettings = Mutex<SettingsStore>;

impl SettingsStore {
    /// Open the shared database. The `settings` table is created by the
    /// catalog migration that `LibraryStore::open` runs first.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        Ok(Self(connection))
    }

    /// Every stored setting, ordered by key.
    pub(crate) fn load(&self) -> Result<Vec<Setting>, SettingsErrorCode> {
        let mut statement = self
            .0
            .prepare("SELECT key, value FROM settings ORDER BY key")
            .map_err(|_| SettingsErrorCode::StorageError)?;
        let rows = statement
            .query_map([], |row| {
                Ok(Setting {
                    key: row.get(0)?,
                    value: row.get(1)?,
                })
            })
            .map_err(|_| SettingsErrorCode::StorageError)?;
        rows.collect::<Result<_, _>>()
            .map_err(|_| SettingsErrorCode::StorageError)
    }

    /// Validate and store one setting, replacing any previous value.
    pub(crate) fn save(&self, setting: &Setting) -> Result<(), SettingsErrorCode> {
        validate(&setting.key, &setting.value)?;
        self.0
            .execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![setting.key, setting.value],
            )
            .map(|_| ())
            .map_err(|_| SettingsErrorCode::StorageError)
    }

    /// Delete a setting so the default applies again. A missing row is fine.
    pub(crate) fn reset(&self, key: &str) -> Result<(), SettingsErrorCode> {
        if !KEYS.iter().any(|(known, _)| *known == key) {
            return Err(SettingsErrorCode::InvalidRequest);
        }
        self.0
            .execute("DELETE FROM settings WHERE key = ?1", [key])
            .map(|_| ())
            .map_err(|_| SettingsErrorCode::StorageError)
    }
}

/// Key allowlist, size bound, JSON string type and, for folders, path safety.
fn validate(key: &str, value: &str) -> Result<(), SettingsErrorCode> {
    let Some((_, is_folder)) = KEYS.iter().find(|(known, _)| *known == key) else {
        return Err(SettingsErrorCode::InvalidRequest);
    };
    if value.len() > MAX_VALUE_BYTES {
        return Err(SettingsErrorCode::InvalidRequest);
    }
    let Ok(serde_json::Value::String(text)) = serde_json::from_str(value) else {
        return Err(SettingsErrorCode::InvalidRequest);
    };
    if *is_folder && !is_safe_relative_path(&text) {
        return Err(SettingsErrorCode::InvalidRequest);
    }
    Ok(())
}

/// A vault-relative path that cannot leave the vault. Empty is allowed: it
/// means the vault root (or, for covers, no export).
///
/// This is the strict twin of `parseVaultPath` in `src/lib/safe-path.ts`:
/// no empty, "." or ".." segment, none of `<>:"|?*`, no segment ending in a
/// dot or space (unsafe on Windows and Obsidian), no backslash, no control
/// character (C0, DEL and C1), no leading "/". The shared table
/// `settings_path_cases.json` pins both implementations to one verdict.
pub(crate) fn is_safe_relative_path(path: &str) -> bool {
    if path.is_empty() {
        return true;
    }
    path.len() <= MAX_FOLDER_BYTES
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
        && path.split('/').all(is_safe_segment)
}

/// One path segment; the leading "/" case is an empty first segment.
fn is_safe_segment(segment: &str) -> bool {
    !matches!(segment, "" | "." | "..")
        && !segment.contains(['<', '>', ':', '"', '|', '?', '*'])
        && !segment.ends_with(['.', ' '])
}

fn locked(
    store: &ManagedSettings,
) -> Result<std::sync::MutexGuard<'_, SettingsStore>, SettingsErrorCode> {
    store.lock().map_err(|_| SettingsErrorCode::StorageError)
}

#[tauri::command]
pub(crate) fn settings_load(
    store: State<'_, ManagedSettings>,
) -> Result<Vec<Setting>, SettingsErrorCode> {
    locked(store.inner())?.load()
}

#[tauri::command]
pub(crate) fn settings_save(
    key: String,
    value: String,
    store: State<'_, ManagedSettings>,
) -> Result<(), SettingsErrorCode> {
    locked(store.inner())?.save(&Setting { key, value })
}

#[tauri::command]
pub(crate) fn settings_reset(
    key: String,
    store: State<'_, ManagedSettings>,
) -> Result<(), SettingsErrorCode> {
    locked(store.inner())?.reset(&key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn migrated(connection: &mut Connection) {
        crate::content_store::migrate(connection).unwrap();
        crate::catalog_schema::migrate(connection).unwrap();
    }

    fn memory_store() -> SettingsStore {
        let mut connection = Connection::open_in_memory().unwrap();
        migrated(&mut connection);
        SettingsStore(connection)
    }

    fn save(store: &SettingsStore, key: &str, value: &str) -> Result<(), SettingsErrorCode> {
        store.save(&Setting {
            key: key.into(),
            value: value.into(),
        })
    }

    fn setting(key: &str, value: &str) -> Setting {
        Setting {
            key: key.into(),
            value: value.into(),
        }
    }

    #[test]
    fn a_saved_setting_loads_back_and_a_second_save_overwrites_it() {
        let store = memory_store();
        assert_eq!(store.load(), Ok(Vec::new()));
        save(&store, "obsidian.noteTemplate", "\"# {{title}}\"").unwrap();
        save(&store, "obsidian.notesFolder", "\"Books/Notes\"").unwrap();
        save(&store, "obsidian.noteTemplate", "\"v2\"").unwrap();
        assert_eq!(
            store.load().unwrap(),
            vec![
                setting("obsidian.noteTemplate", "\"v2\""),
                setting("obsidian.notesFolder", "\"Books/Notes\""),
            ]
        );
    }

    #[test]
    fn reset_deletes_the_row_and_is_idempotent() {
        let store = memory_store();
        save(&store, "quote.template", "\"q\"").unwrap();
        store.reset("quote.template").unwrap();
        store.reset("quote.template").unwrap();
        assert_eq!(store.load(), Ok(Vec::new()));
        assert_eq!(store.reset("nope"), Err(SettingsErrorCode::InvalidRequest));
    }

    #[test]
    fn every_allowlisted_key_is_accepted_and_others_are_refused() {
        let store = memory_store();
        for (key, _) in KEYS {
            save(&store, key, "\"x\"").unwrap();
        }
        assert_eq!(store.load().unwrap().len(), KEYS.len());
        for key in ["", "obsidian.vault", "map.notesFolder", "Quote.folder"] {
            assert_eq!(
                save(&store, key, "\"x\""),
                Err(SettingsErrorCode::InvalidRequest),
                "{key}"
            );
        }
    }

    #[test]
    fn non_string_and_malformed_values_are_refused() {
        let store = memory_store();
        let refused = [
            "1",
            "true",
            "null",
            "[]",
            "{\"a\":1}",
            "not json",
            "",
            "\"open",
            "\"a\" \"b\"",
        ];
        for value in refused {
            assert_eq!(
                save(&store, "quote.template", value),
                Err(SettingsErrorCode::InvalidRequest),
                "{value}"
            );
        }
        assert_eq!(store.load(), Ok(Vec::new()));
    }

    #[test]
    fn values_over_the_bound_are_refused_and_the_bound_is_accepted() {
        let store = memory_store();
        let at_bound = format!("\"{}\"", "a".repeat(MAX_VALUE_BYTES - 2));
        let over = format!("\"{}\"", "a".repeat(MAX_VALUE_BYTES - 1));
        save(&store, "quote.template", &at_bound).unwrap();
        assert_eq!(
            save(&store, "quote.template", &over),
            Err(SettingsErrorCode::InvalidRequest)
        );
        assert_eq!(store.load().unwrap()[0].value, at_bound);
    }

    #[test]
    fn unsafe_folders_are_refused_but_templates_may_contain_any_text() {
        let store = memory_store();
        let control = serde_json::to_string("a\0b").unwrap();
        let newline = serde_json::to_string("a\nb").unwrap();
        let too_long = format!("\"{}\"", "a".repeat(MAX_FOLDER_BYTES + 1));
        let backslash = serde_json::to_string("a\\b").unwrap();
        for folder in [
            "\"/abs\"",
            "\"../up\"",
            "\"a/../b\"",
            "\"..\"",
            backslash.as_str(),
            control.as_str(),
            newline.as_str(),
            too_long.as_str(),
        ] {
            assert_eq!(
                save(&store, "obsidian.notesFolder", folder),
                Err(SettingsErrorCode::InvalidRequest),
                "{folder}"
            );
        }
        for folder in ["\"\"", "\"Books\"", "\"a..b/c\"", "\"Libri/Citazioni\""] {
            save(&store, "map.canvasFolder", folder).unwrap();
        }
        let at_bound = format!("\"{}\"", "a".repeat(MAX_FOLDER_BYTES));
        save(&store, "quote.folder", &at_bound).unwrap();
        let template = serde_json::to_string("../x\\ line\nbreak").unwrap();
        save(&store, "quote.template", &template).unwrap();
    }

    /// Shared with the TypeScript test of `parseVaultPath`: both sides must
    /// give the same verdict for every row.
    #[test]
    fn path_verdicts_match_the_shared_parity_table() {
        #[derive(Deserialize)]
        struct Case {
            path: String,
            valid: bool,
        }
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("settings_path_cases.json")).unwrap();
        assert!(cases.len() >= 40);
        for case in cases {
            assert_eq!(
                is_safe_relative_path(&case.path),
                case.valid,
                "{:?}",
                case.path
            );
        }
    }

    #[test]
    fn a_folder_setting_is_refused_through_the_strict_path_rules() {
        let store = memory_store();
        for folder in ["\"a//b\"", "\"x:y\"", "\"a.\"", "\"a \""] {
            assert_eq!(
                save(&store, "map.coversFolder", folder),
                Err(SettingsErrorCode::InvalidRequest),
                "{folder}"
            );
        }
    }

    #[test]
    fn saving_and_resetting_stage_nothing_in_the_outbox() {
        let store = memory_store();
        let outbox = |store: &SettingsStore| -> i64 {
            store
                .0
                .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
                .unwrap()
        };
        let before = outbox(&store);
        save(&store, "obsidian.notesFolder", "\"A\"").unwrap();
        save(&store, "obsidian.notesFolder", "\"B\"").unwrap();
        store.reset("obsidian.notesFolder").unwrap();
        assert_eq!(outbox(&store), before);
    }

    #[test]
    fn settings_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        migrated(&mut Connection::open(&path).unwrap());
        let store = SettingsStore::open(&path).unwrap();
        save(&store, "map.canvasTitleTemplate", "\"{{title}} map\"").unwrap();
        drop(store);
        let reopened = SettingsStore::open(&path).unwrap();
        assert_eq!(
            reopened.load().unwrap(),
            vec![setting("map.canvasTitleTemplate", "\"{{title}} map\"")]
        );
    }
}
