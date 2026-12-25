<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsMessage from './SettingsMessage.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import { placeholdersFor, type TemplateKind } from './lib/export-template';
  import type { SettingKey, SettingsModel } from './lib/settings';

  interface Template { key: SettingKey; label: string }

  /** The templates of a file, its title and, for a note, its content, with the placeholders they take and a reset that can be undone (bible §6.8). */
  let { form, values, strings, kind, title, body, rows = 0 }: {
    form: ExportSettings; values: SettingsModel; strings: ExportStrings;
    kind: TemplateKind;
    title: Template; body?: Template;
    /** Lines of the body field: enough to show its default whole. */
    rows?: number;
  } = $props();
  const id = $props.id();
  const keys = $derived(body ? [title.key, body.key] : [title.key]);
  /** The templates a reset replaced, in the order of `keys`, until the next edit. */
  let replaced = $state<string[] | null>(null);

  function edit(key: SettingKey, value: string) {
    replaced = null;
    form.change(key, value);
  }

  /** Restores the defaults; a custom one is a click away until something is typed. */
  function reset() {
    const undo = replaced;
    replaced = undo ? null : keys.map(key => values[key]);
    keys.forEach((key, index) => form.change(key, undo ? undo[index] : form.defaultOf(key)));
  }
</script>

<div class="settings-field">
  <label for="{id}-title">{title.label}</label>
  <input id="{id}-title" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value={values[title.key]}
    aria-invalid={!!form.errors[title.key]} aria-describedby="{id}-title-error"
    oninput={event => edit(title.key, event.currentTarget.value)} />
  <SettingsMessage id="{id}-title" error={form.errors[title.key]} />
</div>
{#if body}
<div class="settings-field">
  <label for="{id}-body">{body.label}</label>
  <textarea id="{id}-body" class="settings-template" {rows} autocomplete="off" autocapitalize="off" spellcheck="false" value={values[body.key]}
    aria-invalid={!!form.errors[body.key]} aria-describedby="{id}-body-error"
    oninput={event => edit(body.key, event.currentTarget.value)}></textarea>
  <SettingsMessage id="{id}-body" error={form.errors[body.key]} />
</div>
{/if}
<details class="settings-help">
  <summary class="text-button">{strings.placeholders}</summary>
  <dl>
    {#each placeholdersFor(kind) as name (name)}
      <div><dt><code>{'{{' + name + '}}'}</code></dt><dd>{strings.placeholder[name]}</dd></div>
    {/each}
  </dl>
  {#if body}
    <p class="settings-note">{strings.listExample}</p>
    <pre>{'authors: {{authors|link}}\n  - "[[Jane Austen]]"'}</pre>
  {/if}
</details>
<button class="settings-action text-button" onclick={reset}>{replaced ? strings.undoReset : strings.resetTemplates}</button>
