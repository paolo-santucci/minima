<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import type { ExportStrings } from './lib/export-strings';
  import { placeholdersFor, type TemplateKind } from './lib/export-template';

  /** The placeholders a template takes, closed at first (bible §6.8), with an example of what needs explaining. */
  let { strings, kind, label, note, example }: {
    strings: ExportStrings; kind: TemplateKind; label: string; note?: string; example?: string;
  } = $props();
</script>

<details class="settings-help">
  <summary class="text-button">{label}</summary>
  <dl>
    {#each placeholdersFor(kind) as name (name)}
      <div><dt><code>{'{{' + name + '}}'}</code></dt><dd>{strings.placeholder[name]}</dd></div>
    {/each}
  </dl>
  {#if note}
    <p class="settings-note">{note}</p>
    <pre>{example}</pre>
  {/if}
</details>
