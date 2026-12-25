<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The Selection bar (bible §6.4): icon actions for the passage or highlight it sits beside. It
     presents and reports only; the reader decides what an action does. Its surface, edge and E-ink
     inversion live in style.css (.selection-bar). -->
<script module lang="ts">
  export type SelectionBarAction = 'highlight' | 'add-note' | 'edit-note' | 'export-quote' | 'remove';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import { GAP, placeSelectionBar, type AnchorRect } from './lib/selection-bar-placement';
  import type { AnnotationStrings } from './lib/strings';

  let { anchor, obstructionTop = 0, actions, strings, onaction }: {
    anchor: AnchorRect;
    /** Bottom edge of what covers the top of the page (the toast), in window pixels: the bar keeps below it. */
    obstructionTop?: number;
    actions: readonly SelectionBarAction[];
    strings: AnnotationStrings;
    onaction: (action: SelectionBarAction) => void;
  } = $props();

  const ICONS: Record<SelectionBarAction, IconName> = {
    highlight: 'highlight', 'add-note': 'note', 'edit-note': 'note', 'export-quote': 'export-quote', remove: 'trash',
  };
  const label = (action: SelectionBarAction): string => ({
    highlight: strings.highlight, 'add-note': strings.addNote, 'edit-note': strings.editNote, 'export-quote': strings.exportQuote, remove: strings.remove,
  })[action];

  let barWidth = $state(0);
  let barHeight = $state(0);
  let viewportWidth = $state(0);
  let viewportHeight = $state(0);
  let insetTop = $state(0);
  let insetBottom = $state(0);
  let fine = $state(false);

  // The pointer kind and the safe-area insets are read once: env() is not readable from script, so a
  // probe takes the computed padding of the two insets and is removed at once.
  onMount(() => {
    fine = matchMedia('(pointer: fine)').matches;
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
    document.body.append(probe);
    const style = getComputedStyle(probe);
    insetTop = parseFloat(style.paddingTop) || 0;
    insetBottom = parseFloat(style.paddingBottom) || 0;
    probe.remove();
  });

  // Hidden until measured, so the bar never flashes at the origin before its first placement.
  const measured = $derived(barWidth > 0 && barHeight > 0);
  const placement = $derived(placeSelectionBar(
    anchor,
    { width: barWidth, height: barHeight },
    { width: viewportWidth, height: viewportHeight, insetTop: Math.max(insetTop, obstructionTop > 0 ? obstructionTop + GAP : 0), insetBottom },
    fine ? 'fine' : 'coarse',
  ));
</script>

<svelte:window bind:innerWidth={viewportWidth} bind:innerHeight={viewportHeight} />

<div role="toolbar" aria-label={strings.barLabel} aria-orientation="horizontal" class="selection-bar"
  bind:offsetWidth={barWidth} bind:offsetHeight={barHeight}
  style:top="{placement.top}px" style:left="{placement.left}px" style:visibility={measured ? undefined : 'hidden'}>
  {#each actions as action (action)}
    <!-- onpointerdown keeps the page selection alive: the button never takes focus from the text. -->
    <button type="button" class="icon-button" aria-label={label(action)} title={fine ? label(action) : undefined}
      onpointerdown={e => e.preventDefault()} onclick={() => onaction(action)}>
      <Icon name={ICONS[action]} />
    </button>
  {/each}
</div>
