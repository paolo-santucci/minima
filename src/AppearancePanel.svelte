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
  import { readerStrings as strings } from './lib/reader-strings';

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

  const FONTS = ['serif', 'sans', 'original'] as const;
  const SIZE = { min: 80, max: 180, step: 5 };
  /** What the page has now; in E-ink a kept choice of Scroll waits (bible §8.2). */
  const layout = $derived(pageLayout(appearance, typography));
  const size = (value: number) => ontypography({ size: Math.min(SIZE.max, Math.max(SIZE.min, value)) });
</script>

{#snippet choice(name: string, label: string, checked: boolean, pick: () => void, unavailable?: string)}
  <label><input type="radio" {name} {checked} disabled={unavailable !== undefined} aria-describedby={unavailable} onchange={pick} />{label}</label>
{/snippet}

<aside class="panel appearance-panel" aria-label={strings.appearance} out:fade|global={{ duration: fadeOut, easing: cubicOut }}>
  <span class="grab-handle" aria-hidden="true"></span>
  <header><h2>{strings.appearance}</h2><button class="icon-button" aria-label={strings.close} onclick={onclose}><Icon name="close" /></button></header>
  <fieldset>
    <legend class="visually-hidden">{strings.appearance}</legend>
    <div class="direction">
      {#each APPEARANCES as name (name)}{@render choice('appearance', strings.appearanceName[name], appearance === name, () => onappearance(name))}{/each}
    </div>
    <label class="check"><input type="checkbox" checked={preference.followSystem} onchange={e => onfollow(e.currentTarget.checked)} />{strings.followSystem}</label>
  </fieldset>
  <fieldset>
    <legend>{strings.font}</legend>
    <div class="direction">
      {#each FONTS as value (value)}{@render choice('font', strings.fontName[value], typography.font === value, () => ontypography({ font: value }))}{/each}
    </div>
  </fieldset>
  <fieldset>
    <legend>{strings.textSize}</legend>
    <div class="size">
      <button class="icon-button" aria-label={strings.smallerText} aria-disabled={typography.size <= SIZE.min} onclick={() => size(typography.size - SIZE.step)}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 12h14" stroke="currentColor" stroke-width="2" /></svg></button>
      <input type="range" aria-label={strings.textSize} min={SIZE.min} max={SIZE.max} step={SIZE.step} value={typography.size} onchange={e => size(e.currentTarget.valueAsNumber)} />
      <button class="icon-button" aria-label={strings.largerText} aria-disabled={typography.size >= SIZE.max} onclick={() => size(typography.size + SIZE.step)}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 12h14M12 5v14" stroke="currentColor" stroke-width="2" /></svg></button>
      <output>{typography.size}%</output>
    </div>
  </fieldset>
  <details>
    <summary>{strings.more}</summary>
    <fieldset>
      <legend>{strings.alignment}</legend>
      <div class="direction">
        {@render choice('align', strings.justified, typography.align === 'justify', () => ontypography({ align: 'justify' }))}
        {@render choice('align', strings.raggedRight, typography.align === 'left', () => ontypography({ align: 'left' }))}
      </div>
    </fieldset>
    <label class="range">{strings.lineSpacing(typography.lineHeight)} <input type="range" min="1.2" max="2.2" step="0.05" value={typography.lineHeight} onchange={e => ontypography({ lineHeight: e.currentTarget.valueAsNumber })} /></label>
    <label class="range">{strings.margins(typography.margin)} <input type="range" min="12" max="48" step="4" value={typography.margin} onchange={e => ontypography({ margin: e.currentTarget.valueAsNumber })} /></label>
    <fieldset>
      <legend>{readingStrings.layout}</legend>
      <div class="direction">
        {@render choice('layout', readingStrings.pages, layout === 'pages', () => ontypography({ layout: 'pages' }))}
        {@render choice('layout', readingStrings.scroll, layout === 'scroll', () => ontypography({ layout: 'scroll' }), appearance === 'eink' ? 'scroll-unavailable' : undefined)}
        {#if appearance === 'eink'}<span class="reason" id="scroll-unavailable">{readingStrings.scrollUnavailable}</span>{/if}
      </div>
    </fieldset>
    <fieldset>
      <legend>{strings.pageExtras}</legend>
      <label class="check"><input type="checkbox" checked={extras.runningHead} onchange={e => onextras({ runningHead: e.currentTarget.checked })} />{strings.showChapterTitle}</label>
      <label class="check"><input type="checkbox" checked={extras.clock} onchange={e => onextras({ clock: e.currentTarget.checked })} />{strings.showClock}</label>
      {#if batterySupported}<label class="check"><input type="checkbox" checked={extras.battery} onchange={e => onextras({ battery: e.currentTarget.checked })} />{strings.showBattery}</label>{/if}
    </fieldset>
    <fieldset>
      <legend>{strings.statusLine}</legend>
      <div class="direction">
        {@render choice('status-mode', strings.statusTime, statusMode === 'time', () => onstatus('time'))}
        {@render choice('status-mode', strings.statusPages, statusMode === 'pages', () => onstatus('pages'))}
      </div>
    </fieldset>
    <fieldset>
      <legend>{strings.tapZones}</legend>
      <div class="direction">
        {@render choice('tap-zones', strings.tapZone.edges, extras.tapZones === 'edges', () => onextras({ tapZones: 'edges' }))}
        {@render choice('tap-zones', strings.tapZone.forward, extras.tapZones === 'forward', () => onextras({ tapZones: 'forward' }))}
      </div>
    </fieldset>
    {#if volumeKeysSupported}<label class="check"><input type="checkbox" checked={volumeKeysTurnPages(extras, appearance)} onchange={e => onextras({ volumeKeys: e.currentTarget.checked })} />{readingStrings.volumeKeys}</label>{/if}
    <button class="text-button" onclick={onreset}>{strings.resetAppearance}</button>
  </details>
</aside>
