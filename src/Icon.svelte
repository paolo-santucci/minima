<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The bible's icon family (§5, owner choice 2026-12-17): objects are 24 px line
     drawings in currentColor; reading actions are marks set in the page serif. The
     icon is decoration: its control carries the visible label or accessible name, and the
     marks are drawn by CSS so they never enter the control's text. -->
<script lang="ts">
  export type IconName = 'library' | 'contents' | 'highlights' | 'appearance' | 'export' | 'import' | 'sync' | 'close';
  let { name }: { name: IconName } = $props();
</script>

{#if name === 'contents'}
  <span class="glyph" data-mark="§" aria-hidden="true"></span>
{:else if name === 'highlights'}
  <span class="glyph quotes" data-mark="“”" aria-hidden="true"></span>
{:else if name === 'appearance'}
  <span class="glyph" aria-hidden="true"><span data-mark="A"></span><i data-mark="a"></i></span>
{:else}
  <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    {#if name === 'library'}
      <path d="M5 4v16M9 4v16" /><path d="M13 5.5l3.5-1 3.5 15-3.5 1z" /><path d="M3 20h18" />
    {:else if name === 'import'}
      <path d="M4 5.5c2.5-.8 5.5-.6 8 1v13c-2.5-1.6-5.5-1.8-8-1z" /><path d="M12 6.5c1.2-.8 2.6-1.2 4-1.3" /><path d="M18 9v6M15 12h6" />
    {:else if name === 'export'}
      <path d="M4 5.5c2.5-.8 5.5-.6 8 1v13c-2.5-1.6-5.5-1.8-8-1z" /><path d="M12 6.5c1.2-.8 2.6-1.2 4-1.3" /><path d="M15 12h6M18 9l3 3-3 3" />
    {:else if name === 'sync'}
      <path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.6 4.5 4.5 0 0 0 7 18.5z" />
    {:else}
      <path d="M7 7l10 10M17 7L7 17" />
    {/if}
  </svg>
{/if}

<style>
  svg { stroke-width: var(--icon-stroke, 1.5); display: block; }
  .glyph { display: inline-flex; width: 24px; height: 24px; align-items: center; justify-content: center;
    font: 400 21px/1 Literata, Georgia, serif; }
  [data-mark]::before { content: attr(data-mark); }
  .quotes { font-size: 24px; padding-top: 9px; box-sizing: border-box; }
</style>
