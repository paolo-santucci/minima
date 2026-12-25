<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { onMount } from 'svelte';
  import type { ExportStrings } from './lib/export-strings';
  import { placeholdersFor } from './lib/export-template';
  import { validateSetting, type SettingsModel, type SettingsRepository } from './lib/settings';
  import { chooseVaultFolder, chooseVaultSubfolder, NO_VAULT, readVault, type VaultState } from './lib/vault';

  /**
   * The Obsidian section of Settings (bible §6.8, spec UX-017): the vault, the folders inside it
   * and the note templates. Everything saves as it is typed. A value that does not validate is
   * named under its field and never stored, so the last valid one stays in effect.
   */
  let { strings, repository }: { strings: ExportStrings; repository: SettingsRepository } = $props();

  type Key = 'obsidian.notesFolder' | 'obsidian.coversFolder' | 'obsidian.noteTitleTemplate' | 'obsidian.noteTemplate';
  const TEMPLATES = ['obsidian.noteTitleTemplate', 'obsidian.noteTemplate'] as const;
  type Templates = Record<(typeof TEMPLATES)[number], string>;

  const id = $props.id();
  let values = $state<Record<Key, string> | null>(null);
  let errors = $state<Partial<Record<Key | 'vault', string>>>({});
  let vault = $state<VaultState>(NO_VAULT);
  let unreadable = $state(false);
  /** A system picker is open: a second one is not asked for. */
  let choosing = false;
  /** The templates a reset replaced, until the next edit. */
  let replaced = $state<Templates | null>(null);
  /** Saves run one at a time, in order. */
  let saves: Promise<void> = Promise.resolve();

  onMount(async () => {
    try {
      const [stored, granted] = await Promise.all([repository.load(), readVault()]);
      values = pick(stored);
      vault = granted;
    } catch {
      unreadable = true;
    }
  });

  function pick(model: SettingsModel): Record<Key, string> {
    return {
      'obsidian.notesFolder': model['obsidian.notesFolder'],
      'obsidian.coversFolder': model['obsidian.coversFolder'],
      'obsidian.noteTitleTemplate': model['obsidian.noteTitleTemplate'],
      'obsidian.noteTemplate': model['obsidian.noteTemplate'],
    };
  }

  function change(key: Key, value: string) {
    if (!values) return;
    values[key] = value;
    errors[key] = validateSetting(key, value) ?? '';
    if (errors[key]) return;
    saves = saves.then(async () => {
      if (values?.[key] !== value) return; // typed over since: only the latest value is stored
      try {
        const result = await repository.save(key, value);
        if (result.status === 'invalid' && values[key] === value) errors[key] = result.message;
      } catch {
        if (values[key] === value) errors[key] = strings.saveFailed;
      }
    });
  }

  function editTemplate(key: (typeof TEMPLATES)[number], value: string) {
    replaced = null;
    change(key, value);
  }

  async function chooseVault() {
    if (choosing) return;
    choosing = true;
    errors.vault = '';
    try {
      vault = await chooseVaultFolder() ?? vault;
    } catch {
      errors.vault = strings.vaultFailed;
    } finally {
      choosing = false;
    }
  }

  async function chooseFolder(key: 'obsidian.notesFolder' | 'obsidian.coversFolder') {
    if (choosing) return;
    choosing = true;
    try {
      const folder = await chooseVaultSubfolder();
      if (folder !== null) change(key, folder);
    } catch {
      errors[key] = strings.outsideVault;
    } finally {
      choosing = false;
    }
  }

  /** Restores the defaults of both templates; a custom one is a click away until something is typed. */
  function reset() {
    if (!values) return;
    const undo = replaced;
    replaced = undo ? null : {
      'obsidian.noteTitleTemplate': values['obsidian.noteTitleTemplate'],
      'obsidian.noteTemplate': values['obsidian.noteTemplate'],
    };
    for (const key of TEMPLATES) change(key, undo ? undo[key] : repository.defaultOf(key));
  }
</script>

{#snippet message(key: Key | 'vault', hint: string)}
  {#if hint}<p class="settings-note" id="{id}-{key}-hint">{hint}</p>{/if}
  {#if errors[key]}<p class="settings-failure" role="alert" id="{id}-{key}-error">{errors[key]}</p>{/if}
{/snippet}

{#snippet folder(key: 'obsidian.notesFolder' | 'obsidian.coversFolder', label: string, hint: string, value: string)}
  <div class="settings-field">
    <label for="{id}-{key}">{label}</label>
    <div class="settings-control">
      <input id="{id}-{key}" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" {value} disabled={vault.name === null}
        aria-invalid={!!errors[key]} aria-describedby="{id}-{key}-hint {id}-{key}-error"
        oninput={event => change(key, event.currentTarget.value)} />
      {#if vault.folderPicker}
        <button class="text-button" aria-label={strings.chooseFor(label)} onclick={() => chooseFolder(key)}>{strings.choose}</button>
      {/if}
    </div>
    {@render message(key, hint)}
  </div>
{/snippet}

<section class="settings-section" aria-labelledby="{id}-section">
  <h3 class="settings-section-label" id="{id}-section">{strings.section}</h3>
  {#if unreadable}
    <p class="settings-note">{strings.unreadable}</p>
  {:else if values}
    {#if vault.supported}
      <div class="settings-field">
        <label for="{id}-vault">{strings.vaultFolder}</label>
        <div class="settings-control">
          <input id="{id}-vault" type="text" readonly value={vault.name ?? strings.notChosen} aria-describedby="{id}-vault-hint {id}-vault-error" />
          <button class="text-button" aria-label={strings.chooseFor(strings.vaultFolder)} onclick={chooseVault}>{strings.choose}</button>
        </div>
        {@render message('vault', strings.vaultHint)}
        {#if vault.name !== null && !vault.reachable}<p class="settings-failure" role="alert">{strings.vaultUnreachable}</p>{/if}
      </div>
      {@render folder('obsidian.notesFolder', strings.notesFolder, strings.notesHint, values['obsidian.notesFolder'])}
      {@render folder('obsidian.coversFolder', strings.coversFolder, strings.coversHint, values['obsidian.coversFolder'])}
    {:else}
      <p class="settings-note">{strings.vaultUnavailable}</p>
    {/if}
    <div class="settings-field">
      <label for="{id}-title">{strings.noteTitleTemplate}</label>
      <input id="{id}-title" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value={values['obsidian.noteTitleTemplate']}
        aria-invalid={!!errors['obsidian.noteTitleTemplate']} aria-describedby="{id}-obsidian.noteTitleTemplate-error"
        oninput={event => editTemplate('obsidian.noteTitleTemplate', event.currentTarget.value)} />
      {@render message('obsidian.noteTitleTemplate', '')}
    </div>
    <div class="settings-field">
      <label for="{id}-body">{strings.noteTemplate}</label>
      <textarea id="{id}-body" class="settings-template" rows="19" autocomplete="off" autocapitalize="off" spellcheck="false" value={values['obsidian.noteTemplate']}
        aria-invalid={!!errors['obsidian.noteTemplate']} aria-describedby="{id}-obsidian.noteTemplate-error"
        oninput={event => editTemplate('obsidian.noteTemplate', event.currentTarget.value)}></textarea>
      {@render message('obsidian.noteTemplate', '')}
    </div>
    <details class="settings-help">
      <summary class="text-button">{strings.placeholders}</summary>
      <dl>
        {#each placeholdersFor('note') as name (name)}
          <div><dt><code>{'{{' + name + '}}'}</code></dt><dd>{strings.placeholder[name]}</dd></div>
        {/each}
      </dl>
      <p class="settings-note">{strings.listExample}</p>
      <pre>{'authors: {{authors|link}}\n  - "[[Jane Austen]]"'}</pre>
    </details>
    <button class="settings-action text-button" onclick={reset}>{replaced ? strings.undoReset : strings.resetTemplates}</button>
  {/if}
</section>
