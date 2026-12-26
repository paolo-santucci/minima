<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
  import { tick } from 'svelte';
  import { rememberFolders, suggestFolders, type ListFolders } from './lib/folder-suggestions';
  import { listVaultFolders } from './lib/vault';

  /** The path field of a vault folder, which completes from the folders the vault has (bible §6.8). */
  let { id, value, label, disabled, invalid, onchange }: {
    id: string; value: string; label: string; disabled: boolean; invalid: boolean; onchange: (value: string) => void;
  } = $props();

  let options = $state<string[]>([]);
  /** The option the arrow keys are on; -1 is the text itself. */
  let active = $state(-1);
  let list = $state<HTMLUListElement>();
  let field = $state<HTMLDivElement>();
  /** Read again on every visit to the field: the vault may change in between. */
  let folders: ListFolders = rememberFolders(listVaultFolders);
  /** Only the answer to the latest question is shown. */
  let asked = 0;

  async function suggest(typed: string) {
    const question = ++asked;
    const found = await suggestFolders(typed, folders);
    if (question !== asked) return;
    const opens = options.length === 0 && found.length > 0;
    active = -1;
    options = found;
    if (opens) await clearKeyboard();
  }

  /** On Android the on-screen keyboard lies over the page without resizing it: the field goes to the top, so that its list shows. iOS scrolls by itself. */
  async function clearKeyboard() {
    if (!/Android/.test(navigator.userAgent)) return;
    await tick();
    field?.scrollIntoView({ block: 'start' });
  }

  function close() {
    asked++;
    active = -1;
    options = [];
  }

  function onfocus() {
    folders = rememberFolders(listVaultFolders);
    void suggest(value);
  }

  function edit(typed: string) {
    onchange(typed);
    void suggest(typed);
  }

  async function move(step: 1 | -1) {
    const places = options.length + 1;
    active = (active + 1 + step + places) % places - 1;
    await tick();
    list?.children[active]?.scrollIntoView({ block: 'nearest' });
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (options.length === 0) {
      if (event.key === 'ArrowDown') void suggest(value);
      return;
    }
    if (event.key === 'ArrowDown') void move(1);
    else if (event.key === 'ArrowUp') void move(-1);
    else if (event.key === 'Enter' && active >= 0) edit(options[active]);
    else if (event.key === 'Escape') {
      event.stopPropagation(); // the list is the topmost layer: Settings stays open (§9.3)
      close();
    } else return;
    event.preventDefault();
  }
</script>

<div class="folder-input" bind:this={field}>
  <input {id} type="text" role="combobox" autocomplete="off" autocapitalize="off" spellcheck="false" {value} {disabled}
    aria-autocomplete="list" aria-expanded={options.length > 0} aria-controls="{id}-folders"
    aria-activedescendant={active >= 0 ? `${id}-folder-${active}` : undefined}
    aria-invalid={invalid} aria-describedby="{id}-hint {id}-error"
    oninput={event => edit(event.currentTarget.value)} {onfocus} onblur={close} {onkeydown} />
  <ul bind:this={list} id="{id}-folders" role="listbox" aria-label={label} hidden={options.length === 0}>
    {#each options as option, index (option)}
      <!-- The keys are on the field, which keeps the focus: a press must not take it. -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li id="{id}-folder-{index}" role="option" aria-selected={index === active}
        onmousedown={event => event.preventDefault()} onclick={() => edit(option)}>{option}</li>
    {/each}
  </ul>
</div>
