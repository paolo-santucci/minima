<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import SettingsMessage from './SettingsMessage.svelte';
  import SettingsPlaceholders from './SettingsPlaceholders.svelte';
  import type { ExportSettings } from './lib/export-settings.svelte';
  import type { ExportStrings } from './lib/export-strings';
  import type { TemplateKind } from './lib/export-template';
  import type { SettingKey, SettingsModel } from './lib/settings';

  interface Template { key: SettingKey; label: string }

  /** The templates of a file, its title and, for a note, its content, with the placeholders they take and a reset that can be undone (bible §6.8). */
  let { form, values, strings, kind, title, body, highlight, rows = 0 }: {
    form: ExportSettings; values: SettingsModel; strings: ExportStrings;
    kind: TemplateKind;
    title: Template; body?: Template;
    /** How a note writes each of its highlights. */
    highlight?: Template;
    /** Lines of the body field: enough to show its default whole. */
    rows?: number;
  } = $props();
  const id = $props.id();
  const keys = $derived([title, body, highlight].flatMap(template => template ? [template.key] : []));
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
<SettingsPlaceholders {strings} {kind} label={strings.placeholders}
  note={body && strings.listExample} example={'authors: {{authors|link}}\n  - "[[Jane Austen]]"'} />
{#if highlight}
<div class="settings-field">
  <label for="{id}-highlight">{highlight.label}</label>
  <textarea id="{id}-highlight" class="settings-template" rows={7} autocomplete="off" autocapitalize="off" spellcheck="false" value={values[highlight.key]}
    aria-invalid={!!form.errors[highlight.key]} aria-describedby="{id}-highlight-hint {id}-highlight-error"
    oninput={event => edit(highlight.key, event.currentTarget.value)}></textarea>
  <SettingsMessage id="{id}-highlight" hint={strings.highlightHint} error={form.errors[highlight.key]} />
</div>
<SettingsPlaceholders {strings} kind="highlight" label={strings.highlightPlaceholders}
  note={strings.sectionExample} example={'{{#note}}\n> {{note}}\n{{/note}}'} />
{/if}
<button class="settings-action text-button" onclick={reset}>{replaced ? strings.undoReset : strings.resetTemplates}</button>
