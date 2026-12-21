<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- A book's cover in a 2:3 frame (bible §6.6). With no cover image it draws a
     typographic cover from the page tokens, so it follows the appearance and is
     black on white in E-ink. Decorative: the control around it names the book.
     Text follows the OS text size (rem, bible §2) up to the size that fits the frame (cqw): every
     size has the same proportion to an 84 px cover, where five title lines and the author just fit. -->
<script lang="ts">
  /** `language` is the book's BCP 47 tag where it is known: it lets the WebView hyphenate the title
   *  at syllables instead of breaking a long word wherever the line ends (bible §10). An unknown one is
   *  written as an empty `lang`, so the title does not inherit the interface's English hyphenation. */
  let { title, author, src = null, language = null }: { title: string; author: string; src?: string | null; language?: string | null } = $props();
</script>

<span class="cover" aria-hidden="true">
  {#if src}
    <img {src} alt="" />
  {:else}
    <span class="typographic" lang={language ?? ''}>
      <span class="title">{title}</span>
      <span class="rule"></span>
      {#if author}<span class="author">{author}</span>{/if}
    </span>
  {/if}
</span>

<style>
  .cover { container-type: inline-size; display: block; aspect-ratio: 2 / 3; width: 100%; border-radius: 8px; overflow: hidden; }
  img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .typographic { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; justify-content: center; gap: min(.5rem, 9.5cqw);
    padding: min(.5rem, 9.5cqw); background: var(--page-sheet); border: 1px solid var(--page-ink-muted); border-radius: 8px; text-align: left; }
  /* Lines break between words first (balanced), then at the hyphenation points of the book's language;
     only a single word wider than the cover falls back to breaking inside it. */
  .title { flex: none; font: 600 min(.8125rem, 15.48cqw)/1.15 var(--page-serif); color: var(--page-ink); overflow: hidden; display: -webkit-box;
    -webkit-line-clamp: 5; line-clamp: 5; -webkit-box-orient: vertical; overflow-wrap: break-word; hyphens: auto; text-wrap: balance; }
  .rule { width: min(1.5rem, 28.5cqw); height: 2px; background: var(--page-accent); flex: none; }
  .author { flex: none; font: min(.5625rem, 10.72cqw)/1.2 var(--page-serif); color: var(--page-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
