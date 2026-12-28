<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- The bible's icon family (§5, owner choice 2026-12-17): objects are 24 px line
     drawings in currentColor; reading actions are marks set in the page serif. The
     icon is decoration: its control carries the visible label or accessible name, and the
     marks are drawn by CSS so they never enter the control's text. -->
<script module lang="ts">
  /**
   * The names the icon family draws. The union is closed, so a name outside it is a
   * type error rather than a glyph nobody chose.
   */
  export type IconName =
    | 'library' | 'contents' | 'highlights' | 'appearance' | 'export' | 'import' | 'obsidian'
    | 'settings' | 'sync' | 'close' | 'view' | 'back' | 'forward' | 'check'
    | 'trash' | 'merge' | 'cloud-off' | 'clear' | 'highlight' | 'note' | 'export-quote' | 'edit';
</script>

<script lang="ts">
  /** Only the sync cloud has a mark: its state, drawn as a shape inside it (bible §5). */
  let { name, mark = 'none' }: { name: IconName; mark?: 'none' | 'synced' | 'syncing' | 'attention' } = $props();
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
    {:else if name === 'obsidian'}
      <!-- The export book as it is, with a line drawing of the Obsidian mark where the arrow is
           (owner approval 2026-12-18). -->
      <path d="M4 5.5c2.5-.8 5.5-.6 8 1v13c-2.5-1.6-5.5-1.8-8-1z" /><path d="M12 6.5c1.2-.8 2.6-1.2 4-1.3" /><g transform="translate(12.25 8) scale(0.008984375)"><path vector-effect="non-scaling-stroke" d="M620 22Q680-10 740 30L965 315Q985 340 985 370Q985 500 1015 590Q1050 690 1125 780Q1140 805 1128 830Q1070 930 1005 1025Q970 1080 955 1190Q940 1260 830 1275Q700 1240 580 1215L440 1205Q410 1200 390 1175L165 945Q135 905 150 855L295 530L330 305Q335 280 355 260Z" /><path vector-effect="non-scaling-stroke" d="M295 530Q450 630 495 785Q600 760 690 765Q900 790 1005 1025M740 30Q790 170 690 330Q560 560 690 765" /></g>
    {:else if name === 'settings'}
      <!-- G2 rounded: six broad teeth with softened corners (owner approval 2026-12-18). -->
      <path d="M19.76 9.80 L20.13 9.79 Q21.23 9.74 21.23 10.84 L21.23 13.16 Q21.23 14.26 20.13 14.21 L19.76 14.20 Q18.66 14.15 18.11 15.10 L17.74 15.74 Q17.19 16.70 17.78 17.62 L17.98 17.93 Q18.57 18.86 17.62 19.41 L15.61 20.57 Q14.66 21.12 14.15 20.15 L13.98 19.82 Q13.47 18.84 12.37 18.84 L11.63 18.84 Q10.53 18.84 10.02 19.82 L9.85 20.15 Q9.34 21.12 8.39 20.57 L6.38 19.41 Q5.43 18.86 6.02 17.93 L6.22 17.62 Q6.81 16.70 6.26 15.74 L5.89 15.10 Q5.34 14.15 4.24 14.20 L3.87 14.21 Q2.77 14.26 2.77 13.16 L2.77 10.84 Q2.77 9.74 3.87 9.79 L4.24 9.80 Q5.34 9.85 5.89 8.90 L6.26 8.26 Q6.81 7.30 6.22 6.38 L6.02 6.07 Q5.43 5.14 6.38 4.59 L8.39 3.43 Q9.34 2.88 9.85 3.85 L10.02 4.18 Q10.53 5.16 11.63 5.16 L12.37 5.16 Q13.47 5.16 13.98 4.18 L14.15 3.85 Q14.66 2.88 15.61 3.43 L17.62 4.59 Q18.57 5.14 17.98 6.07 L17.78 6.38 Q17.19 7.30 17.74 8.26 L18.11 8.90 Q18.66 9.85 19.76 9.80Z" /><circle cx="12" cy="12" r="3.2" />
    {:else if name === 'view'}
      <!-- Three rising bars beside a down arrow (owner choice V1). -->
      <path d="M4 16v3M8 12v7M12 7v12M3 19h10" /><path d="M18 5v14M15 16l3 3 3-3" />
    {:else if name === 'check'}
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    {:else if name === 'back'}
      <path d="M15 5l-7 7 7 7" />
    {:else if name === 'forward'}
      <!-- The back chevron mirrored: the disclosure mark of a row that opens a page (bible §5). -->
      <path d="M9 5l7 7-7 7" />
    {:else if name === 'sync'}
      <path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.6 4.5 4.5 0 0 0 7 18.5z" />
      <!-- Three marks that differ in shape, not in colour (bible §1, rule 5), so each still reads at 24 px
           in E-ink: a check, two opposed arrows, and an exclamation mark with a long bar. -->
      {#if mark === 'synced'}<path d="M9.2 14l2.2 2.2 3.8-4.2" />
      {:else if mark === 'syncing'}<path d="M9 16.5V11M7.2 12.8L9 11l1.8 1.8M15 11v5.5M13.2 14.7L15 16.5l1.8-1.8" />
      {:else if mark === 'attention'}<path d="M12 10.2v3.6M12 16.4h.01" stroke-width="2.4" />{/if}
    <!-- CANON GAP: bible §5 draws the icon family but not these three sheet glyphs; the bin,
         the crossed cloud and the struck-through underline follow the approved book-actions
         mockup as the spec assessment records it (I4). What §5 does fix holds: a 24 px line
         drawing, 1.5 px stroke (E-ink 1.9 px), currentColor, round caps and joins, and the
         icon stays decorative because the row carries the label. -->
    {:else if name === 'trash'}
      <!-- The bin of the Remove row: a rim, a squared handle above it and a body that
           tapers inwards (bible §6.4 "Remove (trash)", §6.6 "Remove from library"). -->
      <path d="M4 7h16" />
      <path d="M9.5 7V4.5h5V7" />
      <path d="M6 7l1 13h10l1-13" />
    {:else if name === 'merge'}
      <!-- Two strokes that join into one arrow: the copies become one book (bible §6.6). -->
      <path d="M5 4c0 5 7 4 7 9v7M19 4c0 5-7 4-7 9" /><path d="M9 17l3 3 3-3" />
    {:else if name === 'edit'}
      <!-- A pencil: the fields of the book are typed (bible §6.6 "Edit details"). The quill stays the note's. -->
      <path d="M4.5 19.5l1-4.5L16 4.5l3.5 3.5L9 18.5z" /><path d="M13.5 7l3.5 3.5" />
    {:else if name === 'cloud-off'}
      <!-- The sync cloud with an x struck through it, so the copy that is not on this
           device reads as the cloud the reader already knows (bible §5, §6.6 "Remove
           downloaded copy"). One path, so the crossed cloud is a drawing of its own. -->
      <path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.6 4.5 4.5 0 0 0 7 18.5zM9.5 10.5 14.5 15.5M14.5 10.5 9.5 15.5" />
    {:else if name === 'highlight'}
      <!-- The selection bar's Highlight (bible §5, owner choice H2): a serif a on the page.highlight
           tint over a solid underline. The letter is Literata's own outline, filled. E-ink has no
           tint: it draws the letter and the underline. -->
      <rect class="tint" x="3" y="4.5" width="18" height="12.5" rx="2" />
      <path class="serif-a" d="M10.19 16.2Q9.06 16.2 8.37 15.54Q7.68 14.87 7.68 13.78Q7.68 12.79 8.17 12.18Q8.66 11.57 9.79 11.26Q10.92 10.94 12.83 10.85V9.61Q12.83 8.88 12.62 8.41Q12.41 7.95 11.99 7.72Q11.57 7.5 10.89 7.5Q10.4 7.5 9.93 7.65Q9.45 7.8 9.22 8.04Q9.4 8.3 9.51 8.5Q9.61 8.7 9.66 8.83Q9.7 8.97 9.7 9.06Q9.7 9.4 9.43 9.63Q9.15 9.87 8.73 9.87Q8.25 9.87 7.98 9.62Q7.71 9.38 7.71 8.93Q7.71 8.3 8.19 7.78Q8.66 7.25 9.44 6.92Q10.22 6.6 11.14 6.6Q12.27 6.6 13.01 6.95Q13.76 7.3 14.13 8.02Q14.49 8.74 14.49 9.83V14.17Q14.49 14.57 14.7 14.76Q14.91 14.96 15.3 14.96Q15.5 14.96 15.7 14.93Q15.89 14.89 16.15 14.82L16.32 15.48Q16 15.79 15.53 15.99Q15.07 16.2 14.67 16.2Q13.9 16.2 13.48 15.8Q13.06 15.39 12.97 14.6Q12.63 15.14 12.22 15.49Q11.8 15.84 11.3 16.02Q10.8 16.2 10.19 16.2ZM10.87 14.98Q11.43 14.98 11.87 14.73Q12.31 14.48 12.57 14.05Q12.83 13.62 12.83 13.08V11.77Q11.68 11.77 10.91 11.97Q10.15 12.16 9.78 12.57Q9.42 12.97 9.42 13.58Q9.42 14.23 9.81 14.6Q10.21 14.98 10.87 14.98Z" />
      <path class="underline" d="M4 19.5h16" />
    {:else if name === 'note'}
      <!-- The selection bar's Add note (bible §5, owner choice Q1): a line quill over a dotted
           underline, echoing the dotted mark of a highlight that has a note. -->
      <path d="M19 4c-5.5.2-9.6 3-11 8.2L6.8 16l3.6-1.3C15.6 13.3 18.6 9.6 19 4z" />
      <path d="M6.8 16L12.5 9.5" />
      <path d="M4 20h16" stroke-dasharray="0.01 3.2" />
    {:else if name === 'export-quote'}
      <!-- The selection bar's Export quote (bible §5, owner choice E1): a serif opening quote and the
           Export arrow. -->
      <g class="ink"><path d="M5.8 6.8C3.4 8.2 2 10.3 2 12.6c0 1.6.9 2.6 2.3 2.6 1.3 0 2.3-.9 2.3-2.1s-.9-1.8-2.2-1.7H4c.2-1.4 1-2.7 2.6-4z" /><path d="M12.05 6.8c-2.4 1.4-3.8 3.5-3.8 5.8 0 1.6.9 2.6 2.3 2.6 1.3 0 2.3-.9 2.3-2.1s-.9-1.8-2.2-1.7h-.4c.2-1.4 1-2.7 2.6-4z" /></g>
      <path d="M15.2 13.4h7M18.7 10.1l3.5 3.3-3.5 3.3" />
    {:else if name === 'clear'}
      <!-- The highlight's own solid underline (bible §5, §6.4) with an x struck through
           it: the marks are gone (bible §6.6 "Clear highlights and notes"). The x sits on
           the underline rather than alone, so it never reads as the close mark. -->
      <path d="M4.5 13h15" />
      <path d="M8.5 9.5 15.5 16.5M15.5 9.5 8.5 16.5" />
    {:else}
      <path d="M7 7l10 10M17 7L7 17" />
    {/if}
  </svg>
{/if}

<style>
  /* 24 px at the default text size; it grows with the OS text size, but never past three quarters of
     the 48 px touch target, which stays a size in CSS px (bible §2, §5). */
  svg, .glyph { --size: min(1.5rem, calc(var(--minima-touch-target) * .75)); }
  svg { stroke-width: var(--icon-stroke, 1.5); display: block; width: var(--size); height: var(--size); }
  .glyph { display: inline-flex; width: var(--size); height: var(--size); align-items: center; justify-content: center;
    font: 400 calc(var(--size) * .875)/1 var(--page-serif); }
  [data-mark]::before { content: attr(data-mark); }
  /* Highlight: the tint follows the appearance. E-ink draws none. */
  .serif-a { fill: currentColor; stroke: none; }
  .tint { fill: var(--page-highlight); stroke: none; }
  .ink { fill: currentColor; stroke: none; }
  :global(main[data-appearance="eink"]) .tint { display: none; }
  .quotes { font-size: var(--size); padding-top: calc(var(--size) * .375); box-sizing: border-box; }
</style>
