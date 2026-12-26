<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The Appearance panel of bible §6.5: the three common choices, then one More group. It only
     draws the choices and reports them; the application applies and keeps them. -->
<script lang="ts">
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from './Icon.svelte';
  import { APPEARANCES, type AppearanceName, type AppearancePreference } from './lib/appearance';
  import { volumeKeysTurnPages, type PageExtras } from './lib/page-extras';
  import { readingStrings } from './lib/reading-strings';
  import type { StatusMode } from './lib/status-line';
  import { pageLayout, type Typography } from './lib/typography';

  let { appearance, preference, typography, extras, statusMode, batterySupported, volumeKeysSupported, fadeOut = 0,
    onappearance, onfollow, ontypography, onextras, onstatus, onreset, onclose }: {
    appearance: AppearanceName;
    preference: AppearancePreference;
    typography: Typography;
    extras: PageExtras;
    statusMode: StatusMode;
    batterySupported: boolean;
    /** Whether the shell can hand over the volume keys: Android only (bible §6.5, item 9). */
    volumeKeysSupported: boolean;
    /** `motion.controls` fade-out in ms (bible §7); 0 in E-ink and under reduced motion. */
    fadeOut?: number;
    onappearance: (name: AppearanceName) => void;
    onfollow: (on: boolean) => void;
    ontypography: (change: Partial<Typography>) => void;
    onextras: (change: Partial<PageExtras>) => void;
    onstatus: (mode: StatusMode) => void;
    onreset: () => void;
    onclose: () => void;
  } = $props();

  const APPEARANCE_LABELS: Record<AppearanceName, string> = { paper: 'Paper', night: 'Night', eink: 'E-ink' };
  const FONTS = [['serif', 'Serif'], ['sans', 'Sans'], ['original', 'Original']] as const;
  const SIZE = { min: 80, max: 180, step: 5 };
  /** What the page has now; in E-ink a kept choice of Scroll waits (bible §8.2). */
  const layout = $derived(pageLayout(appearance, typography));
  const size = (value: number) => ontypography({ size: Math.min(SIZE.max, Math.max(SIZE.min, value)) });
</script>

{#snippet choice(name: string, label: string, checked: boolean, pick: () => void, unavailable?: string)}
  <label><input type="radio" {name} {checked} disabled={unavailable !== undefined} aria-describedby={unavailable} onchange={pick} />{label}</label>
{/snippet}

<aside class="panel appearance-panel" aria-label="Appearance" out:fade|global={{ duration: fadeOut, easing: cubicOut }}>
  <span class="grab-handle" aria-hidden="true"></span>
  <header><h2>Appearance</h2><button class="icon-button" aria-label="Close" onclick={onclose}><Icon name="close" /></button></header>
  <fieldset>
    <legend class="visually-hidden">Appearance</legend>
    <div class="direction">
      {#each APPEARANCES as name (name)}{@render choice('appearance', APPEARANCE_LABELS[name], appearance === name, () => onappearance(name))}{/each}
    </div>
    <label class="check"><input type="checkbox" checked={preference.followSystem} onchange={e => onfollow(e.currentTarget.checked)} />Follow system</label>
  </fieldset>
  <fieldset>
    <legend>Font</legend>
    <div class="direction">
      {#each FONTS as [value, label] (value)}{@render choice('font', label, typography.font === value, () => ontypography({ font: value }))}{/each}
    </div>
  </fieldset>
  <fieldset>
    <legend>Text size</legend>
    <div class="size">
      <button class="icon-button" aria-label="Smaller text" aria-disabled={typography.size <= SIZE.min} onclick={() => size(typography.size - SIZE.step)}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 12h14" stroke="currentColor" stroke-width="2" /></svg></button>
      <input type="range" aria-label="Text size" min={SIZE.min} max={SIZE.max} step={SIZE.step} value={typography.size} onchange={e => size(e.currentTarget.valueAsNumber)} />
      <button class="icon-button" aria-label="Larger text" aria-disabled={typography.size >= SIZE.max} onclick={() => size(typography.size + SIZE.step)}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 12h14M12 5v14" stroke="currentColor" stroke-width="2" /></svg></button>
      <output>{typography.size}%</output>
    </div>
  </fieldset>
  <details>
    <summary>More</summary>
    <fieldset>
      <legend>Alignment</legend>
      <div class="direction">
        {@render choice('align', 'Justified', typography.align === 'justify', () => ontypography({ align: 'justify' }))}
        {@render choice('align', 'Ragged right', typography.align === 'left', () => ontypography({ align: 'left' }))}
      </div>
    </fieldset>
    <label class="range">Line spacing ({typography.lineHeight.toFixed(2)}) <input type="range" min="1.2" max="2.2" step="0.05" value={typography.lineHeight} onchange={e => ontypography({ lineHeight: e.currentTarget.valueAsNumber })} /></label>
    <label class="range">Margins ({typography.margin}px) <input type="range" min="12" max="48" step="4" value={typography.margin} onchange={e => ontypography({ margin: e.currentTarget.valueAsNumber })} /></label>
    <fieldset>
      <legend>{readingStrings.layout}</legend>
      <div class="direction">
        {@render choice('layout', readingStrings.pages, layout === 'pages', () => ontypography({ layout: 'pages' }))}
        {@render choice('layout', readingStrings.scroll, layout === 'scroll', () => ontypography({ layout: 'scroll' }), appearance === 'eink' ? 'scroll-unavailable' : undefined)}
        {#if appearance === 'eink'}<span class="reason" id="scroll-unavailable">{readingStrings.scrollUnavailable}</span>{/if}
      </div>
    </fieldset>
    <fieldset>
      <legend>Page extras</legend>
      <label class="check"><input type="checkbox" checked={extras.runningHead} onchange={e => onextras({ runningHead: e.currentTarget.checked })} />Show chapter title</label>
      <label class="check"><input type="checkbox" checked={extras.clock} onchange={e => onextras({ clock: e.currentTarget.checked })} />Show clock</label>
      {#if batterySupported}<label class="check"><input type="checkbox" checked={extras.battery} onchange={e => onextras({ battery: e.currentTarget.checked })} />Show battery</label>{/if}
    </fieldset>
    <fieldset>
      <legend>Status line</legend>
      <div class="direction">
        {@render choice('status-mode', 'Time', statusMode === 'time', () => onstatus('time'))}
        {@render choice('status-mode', 'Pages', statusMode === 'pages', () => onstatus('pages'))}
      </div>
    </fieldset>
    <fieldset>
      <legend>Tap zones</legend>
      <div class="direction">
        {@render choice('tap-zones', 'Edges', extras.tapZones === 'edges', () => onextras({ tapZones: 'edges' }))}
        {@render choice('tap-zones', 'Forward anywhere', extras.tapZones === 'forward', () => onextras({ tapZones: 'forward' }))}
      </div>
    </fieldset>
    {#if volumeKeysSupported}<label class="check"><input type="checkbox" checked={volumeKeysTurnPages(extras, appearance)} onchange={e => onextras({ volumeKeys: e.currentTarget.checked })} />{readingStrings.volumeKeys}</label>{/if}
    <button class="text-button" onclick={onreset}>Reset appearance</button>
  </details>
</aside>
