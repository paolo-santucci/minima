<!-- SPDX-License-Identifier: MPL-2.0 -->
<!-- A book's cover in a 2:3 frame (bible §6.6). With no cover image it draws a
     typographic cover from the page tokens, so it follows the appearance and is
     black on white in E-ink. Decorative: the control around it names the book. -->
<script lang="ts">
  let { title, author, src = null }: { title: string; author: string; src?: string | null } = $props();
</script>

<span class="cover" aria-hidden="true">
  {#if src}
    <img {src} alt="" />
  {:else}
    <span class="typographic">
      <span class="title">{title}</span>
      <span class="rule"></span>
      {#if author}<span class="author">{author}</span>{/if}
    </span>
  {/if}
</span>

<style>
  .cover { display: block; aspect-ratio: 2 / 3; width: 100%; border-radius: 8px; overflow: hidden; }
  img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .typographic { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; justify-content: center; gap: .5rem;
    padding: .6rem; background: var(--page-sheet); border: 1px solid var(--page-ink-muted); border-radius: 8px; text-align: left; }
  .title { font: 600 13px/1.15 Literata, Georgia, serif; color: var(--page-ink); overflow: hidden; display: -webkit-box;
    -webkit-line-clamp: 5; line-clamp: 5; -webkit-box-orient: vertical; overflow-wrap: break-word; hyphens: auto; }
  .rule { width: 24px; height: 2px; background: var(--page-accent); flex: none; }
  .author { font: 9px/1.2 Literata, Georgia, serif; color: var(--page-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
