// SPDX-License-Identifier: MPL-2.0
/**
 * Links from an exported note back to its highlight (spec OBS-017). Both ids are the same on every
 * synchronized device, so a link works wherever the book is. `highlight_link.rs` reads the links.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';

export interface HighlightLink { readonly bookId: string; readonly highlightId: string }

/** The contract with `highlight_link.rs`: a link arrived while the page was open. */
const EVENT = 'minima-highlight-link';

export function highlightLink({ bookId, highlightId }: HighlightLink): string {
  return `minima://highlight/${bookId}/${highlightId}`;
}

/** Calls `handler` with the link that started the application, if any, and with each later one, until the returned function is called. */
export function followHighlightLinks(handler: (link: HighlightLink) => void, target: EventTarget = window): () => void {
  if (!isTauri()) return () => {};
  let stopped = false;
  const take = () => {
    invoke<HighlightLink | null>('take_highlight_link').then(
      link => { if (link && !stopped) handler(link); },
      () => console.error('Minima: the opened link could not be read'),
    );
  };
  target.addEventListener(EVENT, take);
  take();
  return () => { stopped = true; target.removeEventListener(EVENT, take); };
}
