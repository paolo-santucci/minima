# Obsidian integration (v0.3 in development)

> **Built (2026-12-25), desktop only:** the vault folder granted in Settings, note names and content from templates with metadata placeholders, notes found by `minima_id`, cover export, the book map as a canvas and single-quote export (OBS-001, OBS-002, OBS-007, OBS-009 to OBS-015). **Not built yet:** any vault or share sheet on mobile. Tested with unit, Rust and mocked-IPC browser tests; no installed Linux or Flatpak run has been made.

Minima creates one Markdown note per publication fingerprint. A new note is named by the note title template (default `{{title}} - {{author}}`) and filled from the note template; its `minima_id` property holds the publication identity and is added when the template lacks it. Templates apply to new notes only: changing one never rewrites a note.

## The vault

Choose the vault folder once in Settings → Obsidian. `Save to vault` then writes with no dialog:

1. minima looks for the book's note: the place it was last seen, then the notes folder and its subfolders, by `minima_id`. You can rename or move the note inside the notes folder. Folders whose name starts with a dot (`.obsidian`, `.trash`) and symbolic links are skipped.
2. One note: its managed section is updated, as below. Two notes: the export is refused until one is left. None: a new note is created in the notes folder; a taken name gets ` (2)`, ` (3)`… and no file is ever replaced.
3. With a covers folder set, the book's own cover (JPEG, PNG, WebP or GIF, up to 5 MiB) is written there with the note's name, and `{{cover}}` gives its path. A file already there is kept. A book without such a cover is exported without one.

If the vault folder is missing or not writable, the export stops and asks to choose it again; nothing is written elsewhere. Folders are paths inside the vault; the vault itself is known only to the native side and is not synchronized. In a Flatpak, where the file portal gives each chosen folder a path of its own, the folders inside the vault are typed, not chosen. A note with a `minima_highlight` property is a single quote and never counts as the book's note. Highlight order follows the reading position, and each highlight has its own stable marker.

## Updating

- Export Markdown downloads a new managed note. It and Update Markdown copy are not offered where Save to vault is available: they deliver by browser download, which the native WebView does not handle.
- Update Markdown copy reads an existing .md selected by the user and downloads an updated copy. It never writes the original; inspect the result before replacing it.

## The book map

`Export map` writes the book map as an Obsidian canvas (JSON Canvas 1.0, OBS-012) into the canvas folder, named by the canvas title template. It needs a vault. The book is in the centre with its cover, when the map has a covers folder; the chapters with highlights are around it, clockwise from the top, and each highlight, with your note, is outside its chapter.

Exporting again updates the same canvas (OBS-013), which is found by its centre card, so you can rename it, or move it inside the canvas folder:

- You can move, resize and colour the cards; an update keeps that.
- A card whose text you edited is never changed again.
- Your own cards, lines and groups stay. New highlights are placed in free space beside their chapter.
- A card you did not edit goes away with its highlight. A card you deleted comes back while its highlight exists.

The canvas is refused, and left alone, when it is damaged or holds the maps of two books. Move it out of the canvas folder to export a new one. A canvas without its centre card is no longer known as the book's map: the next export makes a new one beside it.

## Single quotes

`Export quote` in the selection bar, or `E`, saves one passage as a note of its own (OBS-014). A selection becomes a highlight first, with the usual merge rules; a merge is saved at once, so it offers no `Undo`. The note goes to the quotes folder (Settings → Quote export; empty means the notes folder), named and filled from the quote templates. A taken name gets ` (2)`. Without a vault, the save dialog opens; a file that already exists is refused, never replaced. The browser preview downloads the note.

A quote note is a snapshot: minima never finds or updates it again. When its frontmatter holds `minima_id`, `minima_highlight` is added if the template lacks it, so the note never passes for the book's own. On mobile the action is not offered yet: it needs the share sheet.

## Destinations

- Save to vault without a vault folder, and Export Markdown… with one, open the native desktop save dialog. Select the Markdown file in the Obsidian vault (the same file for future exports). A new file is created if absent. Existing notes are read, merged, checked for changes and replaced via a temporary file. The command accepts no arbitrary path from JavaScript; the dialog grants a one-use selection. Direct mobile vault writing is not implemented and the desktop-only control is hidden on mobile. File-copy updates require valid UTF-8 and preserve the original BOM and line endings outside the managed section.

Every export action resolves to a typed `ExportOutcome`: saved, quote-saved, map-saved, map-updated, unchanged, cancelled, denied, vault-denied, unavailable, refused or copy-made. When a native write is denied or unavailable, the outcome carries the merged note as a safe copy, which the user can download instead; the original file is never written by that path. Messages are fixed text and never contain a path, note text or marker.

Keep personal text, links, tags and custom frontmatter outside the minima-begin/minima-end section. The checksum detects edits inside the managed region and refuses the update; move manual edits outside it before retrying. Unknown/legacy notes and mismatched publication identities are refused. Legacy snapshots can be kept and their personal text copied outside the new managed section; no automatic destructive conversion. A removed highlight disappears only from an unchanged managed region.

The desktop file replacement detects changes between selection and the final check. It cannot provide an atomic compare-and-swap against an external writer during the tiny check/rename window; avoid simultaneous edits. No Obsidian plugin, account, network or URI handler is required. Native runtime and mobile export require device tests. Browser/Rust/domain tests are included, not yet validated at time of writing.
