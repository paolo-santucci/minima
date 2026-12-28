<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The Appearance panel of bible §6.5: the common choices, then one More group. On an e-ink
     screen, where scrolling is slow, the group is split into short pages and the ranges become − and +
     buttons. It only draws the choices and reports them; the application applies and keeps them. -->
<script lang="ts">
  import { tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from './Icon.svelte';
  import { THEMES, isEink, themeOf, type AppearanceName, type AppearancePreference, type ThemeName } from './lib/appearance';
  import { volumeKeysTurnPages, type PageExtras } from './lib/page-extras';
  import { readingStrings } from './lib/reading-strings';
  import type { StatusMode } from './lib/status-line';
  import { LINE_HEIGHT, MARGIN, PARAGRAPH_SPACING, TEXT_SIZE, pageLayout, stepped, type Bounds, type Typography } from './lib/typography';
  import { APPEARANCE_PAGES, readerStrings as strings, type AppearancePage } from './lib/reader-strings';

  let { appearance, preference, typography, extras, statusMode, batterySupported, volumeKeysSupported, fadeOut = 0,
    ontheme, onfollow, ontypography, onextras, onstatus, onreset, onclose }: {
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
    ontheme: (name: ThemeName) => void;
    onfollow: (on: boolean) => void;
    ontypography: (change: Partial<Typography>) => void;
    onextras: (change: Partial<PageExtras>) => void;
    onstatus: (mode: StatusMode) => void;
    onreset: () => void;
    onclose: () => void;
  } = $props();

  const FONTS = ['serif', 'sans', 'original'] as const;
  /** `As in the book` is one step below no space at all. */
  const PARAGRAPHS: Bounds = { ...PARAGRAPH_SPACING, min: PARAGRAPH_SPACING.min - PARAGRAPH_SPACING.step };
  const eink = $derived(isEink(appearance));
  /** What the page has now; in E-ink a kept choice of Scroll waits (bible §8.2). */
  const layout = $derived(pageLayout(appearance, typography));

  /** The inner page on screen, in E-ink; null on the first one. */
  let page = $state<AppearancePage | null>(null);
  let element = $state<HTMLElement>();
  async function open(next: AppearancePage) {
    page = next;
    await tick();
    element?.querySelector<HTMLElement>('.back')?.focus();
  }
  /** Goes from an inner page to the first one, with the focus on the row that opened it; false when already there. */
  export function back(): boolean {
    if (page === null) return false;
    const opener = page;
    page = null;
    void tick().then(() => element?.querySelector<HTMLElement>('[data-page="' + opener + '"]')?.focus());
    return true;
  }
</script>

{#snippet choice(name: string, label: string, checked: boolean, pick: () => void, unavailable?: string)}
  <label><input type="radio" {name} {checked} disabled={unavailable !== undefined} aria-describedby={unavailable} onchange={pick} />{label}</label>
{/snippet}

{#snippet stepButton(name: string, value: number, direction: 1 | -1, bounds: Bounds, pick: (value: number) => void)}
  {@const next = stepped(value, direction, bounds)}
  <button class="icon-button" aria-label={name} aria-disabled={next === value} onclick={() => { if (next !== value) pick(next); }}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d={direction === 1 ? 'M5 12h14M12 5v14' : 'M5 12h14'} stroke="currentColor" stroke-width="2" /></svg></button>
{/snippet}

<!-- A value with its − and + in one row; the label says the value, so a press is heard. -->
{#snippet stepper(label: string, less: string, greater: string, value: number, bounds: Bounds, pick: (value: number) => void)}
  <div class="stepper">
    <span aria-live="polite">{label}</span>
    {@render stepButton(less, value, -1, bounds, pick)}
    {@render stepButton(greater, value, 1, bounds, pick)}
  </div>
{/snippet}

{#snippet amount(label: string, value: number, bounds: Bounds, pick: (value: number) => void)}
  {#if eink}
    {@render stepper(label, strings.less(label), strings.greater(label), value, bounds, pick)}
  {:else}
    <label class="range">{label} <input type="range" min={bounds.min} max={bounds.max} step={bounds.step} {value} aria-valuetext={label} onchange={e => pick(e.currentTarget.valueAsNumber)} /></label>
  {/if}
{/snippet}

{#snippet textSettings()}
  <fieldset>
    <legend>{strings.alignment}</legend>
    <div class="direction">
      {@render choice('align', strings.justified, typography.align === 'justify', () => ontypography({ align: 'justify' }))}
      {@render choice('align', strings.raggedRight, typography.align === 'left', () => ontypography({ align: 'left' }))}
    </div>
  </fieldset>
  {@render amount(strings.lineSpacing(typography.lineHeight), typography.lineHeight, LINE_HEIGHT, lineHeight => ontypography({ lineHeight }))}
  {@render amount(strings.paragraphSpacing(typography.paragraphSpacing), typography.paragraphSpacing ?? PARAGRAPHS.min, PARAGRAPHS,
    value => ontypography({ paragraphSpacing: value === PARAGRAPHS.min ? null : value }))}
  {@render amount(strings.margins(typography.margin), typography.margin, MARGIN, margin => ontypography({ margin }))}
{/snippet}

{#snippet pageSettings()}
  <fieldset>
    <legend>{readingStrings.layout}</legend>
    <div class="direction">
      {@render choice('layout', readingStrings.pages, layout === 'pages', () => ontypography({ layout: 'pages' }))}
      {@render choice('layout', readingStrings.scroll, layout === 'scroll', () => ontypography({ layout: 'scroll' }), eink ? 'scroll-unavailable' : undefined)}
      {#if eink}<span class="reason" id="scroll-unavailable">{readingStrings.scrollUnavailable}</span>{/if}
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
{/snippet}

{#snippet turningSettings()}
  <fieldset>
    <legend>{strings.tapZones}</legend>
    <div class="direction">
      {@render choice('tap-zones', strings.tapZone.edges, extras.tapZones === 'edges', () => onextras({ tapZones: 'edges' }))}
      {@render choice('tap-zones', strings.tapZone.forward, extras.tapZones === 'forward', () => onextras({ tapZones: 'forward' }))}
    </div>
  </fieldset>
  {#if volumeKeysSupported}<label class="check"><input type="checkbox" checked={volumeKeysTurnPages(extras, appearance)} onchange={e => onextras({ volumeKeys: e.currentTarget.checked })} />{readingStrings.volumeKeys}</label>{/if}
{/snippet}

{#snippet commonSettings()}
  <fieldset>
    <legend class="visually-hidden">{strings.appearance}</legend>
    <div class="direction">
      {#each THEMES as name (name)}{@render choice('appearance', strings.appearanceName[name], themeOf(appearance) === name, () => ontheme(name))}{/each}
    </div>
    <label class="check"><input type="checkbox" checked={preference.followSystem} onchange={e => onfollow(e.currentTarget.checked)} />{strings.followSystem}</label>
  </fieldset>
  <fieldset>
    <legend>{strings.font}</legend>
    <div class="direction">
      {#each FONTS as value (value)}{@render choice('font', strings.fontName[value], typography.font === value, () => ontypography({ font: value }))}{/each}
    </div>
  </fieldset>
  {#if eink}
    {@render stepper(strings.textSize + ' (' + typography.size + '%)', strings.smallerText, strings.largerText, typography.size, TEXT_SIZE, size => ontypography({ size }))}
  {:else}
    <fieldset>
      <legend>{strings.textSize}</legend>
      <div class="size">
        {@render stepButton(strings.smallerText, typography.size, -1, TEXT_SIZE, size => ontypography({ size }))}
        <input type="range" aria-label={strings.textSize} min={TEXT_SIZE.min} max={TEXT_SIZE.max} step={TEXT_SIZE.step} value={typography.size} onchange={e => ontypography({ size: e.currentTarget.valueAsNumber })} />
        {@render stepButton(strings.largerText, typography.size, 1, TEXT_SIZE, size => ontypography({ size }))}
        <output>{typography.size}%</output>
      </div>
    </fieldset>
  {/if}
{/snippet}

{#snippet resetButton()}
  <button class="text-button" onclick={onreset}>{strings.resetAppearance}</button>
{/snippet}

<aside class="panel appearance-panel" aria-label={strings.appearance} bind:this={element} out:fade|global={{ duration: fadeOut, easing: cubicOut }}>
  <span class="grab-handle" aria-hidden="true"></span>
  <header>
    {#if eink && page}<button class="icon-button back" aria-label={strings.back} onclick={() => back()}><Icon name="back" /></button>{/if}
    <h2>{eink && page ? strings.appearancePage[page] : strings.appearance}</h2>
    <button class="icon-button" aria-label={strings.close} onclick={onclose}><Icon name="close" /></button>
  </header>
  {#if !eink}
    {@render commonSettings()}
    <details>
      <summary>{strings.more}</summary>
      {@render textSettings()}
      {@render pageSettings()}
      {@render turningSettings()}
      {@render resetButton()}
    </details>
  {:else if page === 'text'}
    {@render textSettings()}
  {:else if page === 'page'}
    {@render pageSettings()}
  {:else if page === 'turning'}
    {@render turningSettings()}
  {:else}
    {@render commonSettings()}
    {#each APPEARANCE_PAGES as name (name)}
      <button class="page-row" data-page={name} onclick={() => open(name)}><span>{strings.appearancePage[name]}</span><Icon name="forward" /></button>
    {/each}
    {@render resetButton()}
  {/if}
</aside>
