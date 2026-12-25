<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsMessage from './SettingsMessage.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import { placeholdersFor, type TemplateKind } from './lib/export-template';
  import type { SettingKey, SettingsModel } from './lib/settings';

  interface Template { key: SettingKey; label: string }

  /** The two templates of a note, with the placeholders they take and a reset that can be undone (bible §6.8). */
  let { form, values, strings, kind, title, body, rows }: {
    form: ExportSettings; values: SettingsModel; strings: ExportStrings;
    kind: TemplateKind;
    title: Template; body: Template;
    /** Lines of the body field: enough to show its default whole. */
    rows: number;
  } = $props();
  const id = $props.id();
  /** The templates a reset replaced, until the next edit. */
  let replaced = $state<{ title: string; body: string } | null>(null);

  function edit(key: SettingKey, value: string) {
    replaced = null;
    form.change(key, value);
  }

  /** Restores the defaults of both templates; a custom one is a click away until something is typed. */
  function reset() {
    const undo = replaced;
    replaced = undo ? null : { title: values[title.key], body: values[body.key] };
    form.change(title.key, undo ? undo.title : form.defaultOf(title.key));
    form.change(body.key, undo ? undo.body : form.defaultOf(body.key));
  }
</script>

<div class="settings-field">
  <label for="{id}-title">{title.label}</label>
  <input id="{id}-title" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value={values[title.key]}
    aria-invalid={!!form.errors[title.key]} aria-describedby="{id}-title-error"
    oninput={event => edit(title.key, event.currentTarget.value)} />
  <SettingsMessage id="{id}-title" error={form.errors[title.key]} />
</div>
<div class="settings-field">
  <label for="{id}-body">{body.label}</label>
  <textarea id="{id}-body" class="settings-template" {rows} autocomplete="off" autocapitalize="off" spellcheck="false" value={values[body.key]}
    aria-invalid={!!form.errors[body.key]} aria-describedby="{id}-body-error"
    oninput={event => edit(body.key, event.currentTarget.value)}></textarea>
  <SettingsMessage id="{id}-body" error={form.errors[body.key]} />
</div>
<details class="settings-help">
  <summary class="text-button">{strings.placeholders}</summary>
  <dl>
    {#each placeholdersFor(kind) as name (name)}
      <div><dt><code>{'{{' + name + '}}'}</code></dt><dd>{strings.placeholder[name]}</dd></div>
    {/each}
  </dl>
  <p class="settings-note">{strings.listExample}</p>
  <pre>{'authors: {{authors|link}}\n  - "[[Jane Austen]]"'}</pre>
</details>
<button class="settings-action text-button" onclick={reset}>{replaced ? strings.undoReset : strings.resetTemplates}</button>
