// SPDX-License-Identifier: MPL-2.0
/**
 * What the export sections of Settings edit (bible §6.8, spec UX-017): the vault, the folders
 * inside it and the templates. The sections share one instance, so choosing the vault in one
 * enables the folders of all. Everything saves as it is typed; a value that does not validate
 * is named and never stored, so the last valid one stays in effect.
 */
import type { ExportStrings } from './export-strings';
import { validateSetting, type SettingKey, type SettingsRepository } from './settings';
import { chooseVaultFolder, chooseVaultSubfolder, NO_VAULT, readVault, type VaultState } from './vault';

export class ExportSettings {
  /** Null until {@link load} has read them. */
  values = $state<Record<SettingKey, string> | null>(null);
  errors = $state<Partial<Record<SettingKey | 'vault', string>>>({});
  vault = $state<VaultState>(NO_VAULT);
  unreadable = $state(false);
  /** A system picker is open: a second one is not asked for. */
  #choosing = false;
  /** Saves run one at a time, in order. */
  #saves: Promise<void> = Promise.resolve();

  constructor(private readonly repository: SettingsRepository, private readonly strings: ExportStrings) {}

  /** Reads everything again, after the saves under way, so an earlier visit's edits are seen. */
  async load(): Promise<void> {
    this.values = null;
    this.errors = {};
    this.unreadable = false;
    try {
      await this.#saves;
      const [stored, granted] = await Promise.all([this.repository.load(), readVault()]);
      this.vault = granted;
      this.values = stored;
    } catch {
      this.unreadable = true;
    }
  }

  defaultOf(key: SettingKey): string {
    return this.repository.defaultOf(key);
  }

  change(key: SettingKey, value: string): void {
    if (!this.values) return;
    this.values[key] = value;
    this.errors[key] = validateSetting(key, value) ?? '';
    if (this.errors[key]) return;
    this.#saves = this.#saves.then(async () => {
      if (this.values && this.values[key] !== value) return; // typed over since: only the latest value is stored
      try {
        const result = await this.repository.save(key, value);
        if (result.status === 'invalid' && this.values?.[key] === value) this.errors[key] = result.message;
      } catch {
        if (this.values?.[key] === value) this.errors[key] = this.strings.saveFailed;
      }
    });
  }

  async chooseVault(): Promise<void> {
    if (this.#choosing) return;
    this.#choosing = true;
    this.errors.vault = '';
    try {
      this.vault = await chooseVaultFolder() ?? this.vault;
    } catch {
      this.errors.vault = this.strings.vaultFailed;
    } finally {
      this.#choosing = false;
    }
  }

  async chooseFolder(key: SettingKey): Promise<void> {
    if (this.#choosing) return;
    this.#choosing = true;
    try {
      const folder = await chooseVaultSubfolder();
      if (folder !== null) this.change(key, folder);
    } catch {
      this.errors[key] = this.strings.outsideVault;
    } finally {
      this.#choosing = false;
    }
  }
}
