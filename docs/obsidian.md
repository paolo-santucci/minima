# Obsidian integration (v0.3 in development)

> **Built (2026-12-25):** on every platform, the vault folder granted in Settings, note names and content from templates with metadata placeholders, notes found by `minima_id`, cover export, the book map as a canvas and single-quote export (OBS-001, OBS-002, OBS-007 to OBS-015); on Android and iOS, the share sheet. Tested with unit, Rust and mocked-IPC browser tests. The system parts on Android and iOS (picker, bookmark, documents, share sheet) have no automated test; no installed Linux or Flatpak run and no run on a physical phone has been made.

Minima creates one Markdown note per publication fingerprint. A new note is named by the note title template (default `{{title}} - {{author}}`) and filled from the note template; its `minima_id` property holds the publication identity and is added when the template lacks it. These templates apply to new notes only: changing one never rewrites a note.

## The format of the highlights

The highlight template (Settings → Export → Book note, OBS-016) says how each highlight is written. For nested callouts:

```markdown
> [!quote] Quote
> {{highlight}}
{{#note}}
> > [!note] Note
> > {{note}}
{{/note}}
```

The lines between `{{#note}}` and `{{/note}}`, each alone on its line, are left out when a highlight has no note. The `>` at the start of a line is repeated on every line of a longer passage or note. A change reaches an existing note at its next export, when its managed section is written anew.

## A link back to the highlight

`{{minima_link}}`, in the highlight and quote templates, is the address of the highlight (OBS-017). Written as a Markdown link, it opens minima there:

```markdown
> [Open in minima]({{minima_link}})
```

Put it before a nested callout: a line after one would be read as part of it. The link works on every device that has the book and the same synchronized highlights. If the highlight was deleted or merged into another, the book opens and says so; if the book is not on the device, minima says that and downloads nothing. On Linux the Flatpak registers the `minima:` links.

## The vault

Choose the vault folder once in Settings → Export. Each export has a menu of its own there, `Book note`, `Book map` and `Quotes`, which opens once the vault is chosen. `Save to vault` then writes with no dialog:

1. minima looks for the book's note: the place it was last seen, then the notes folder and its subfolders, by `minima_id`. You can rename or move the note inside the notes folder. Folders whose name starts with a dot (`.obsidian`, `.trash`) and symbolic links are skipped.
2. One note: its managed section is updated, as below. Two notes: the export is refused until one is left. None: a new note is created in the notes folder; a taken name gets ` (2)`, ` (3)`… and no file is ever replaced.
3. With a covers folder set, the book's own cover (JPEG, PNG, WebP or GIF, up to 5 MiB) is written there with the note's name, and `{{cover}}` gives its path. A file already there is kept. A book without such a cover is exported without one.

Without a vault, `Save to vault` and `Export map` open Settings → Export instead of exporting; closing Settings returns to the export sheet. The note never needs the settings of the book map.

If the vault folder is missing or not writable, the export stops and asks to choose it again; nothing is written elsewhere. Folders are paths inside the vault; the vault itself is known only to the native side and is not synchronized. While you type a folder in Settings, minima suggests the ones the vault already has, one level at a time; a new name is fine too, and the folder is made by the first export. In a Flatpak, where the file portal gives each chosen folder a path of its own, the folders inside the vault are typed, not chosen. The same holds on Android for a vault that is not on the device's own storage. A note with a `minima_highlight` property is a single quote and never counts as the book's note. Highlight order follows the reading position, and each highlight has its own stable marker.

## On Android and iOS

The export works as on a computer; only the way to the folder differs.

- **Android.** The system folder picker grants minima that one folder and nothing else; no storage permission is asked. Android does not let you grant the top of the storage or `Download` itself, so the vault has to be a folder inside. An update writes the note in place, because Android has no replace in one step: minima first keeps a copy in its own storage, and puts it back if the write stops halfway, at once or the next time the vault is opened.
- **iOS and iPadOS.** The folder is chosen in Files, `On My iPhone › Obsidian` or iCloud Drive, and remembered with a bookmark that follows it when it is moved. A note that iCloud keeps only online is not seen until it is downloaded: export could then make a second note, so keep the vault downloaded (in Files, `Keep Downloaded`).
- When access is withdrawn, or the folder is gone, Settings and the export ask to choose it again.
- **Share note…**, in the export sheet, opens the system share sheet with a new note, as text and as a `.md` file, with or without a vault. A quote always goes there. minima shows nothing afterwards, because the system does not say what was done with it. On Android a note over 100,000 characters is shared as the file only.

## Updating

- Export Markdown downloads a new managed note. It and Update Markdown copy are not offered where Save to vault is available: they deliver by browser download, which the native WebView does not handle.
- Update Markdown copy reads an existing .md selected by the user and downloads an updated copy. It never writes the original; inspect the result before replacing it.

## The book map

`Export map` writes the book map as an Obsidian canvas (JSON Canvas 1.0, OBS-012) into the canvas folder, named by the canvas title template. It needs a vault and a canvas folder: with no folder set, `Export map` opens the `Book map` menu of Settings. The book is in the centre with its cover, when the map has a covers folder; all the chapters of the contents, also those without highlights, are around it, clockwise from the top, and each highlight, with your note, is outside its chapter.

Exporting again updates the same canvas (OBS-013), which is found by its centre card, so you can rename it, or move it inside the canvas folder:

- You can move, resize and colour the cards; an update keeps that.
- A card whose text you edited is never changed again.
- Your own cards, lines and groups stay. New highlights are placed in free space beside their chapter.
- A card you did not edit goes away with its highlight. A card you deleted comes back while its highlight or chapter exists.
- A map exported before every chapter was on it gets the missing ones around the cards already there, which do not move. For a fresh layout, delete the canvas and export again.

The canvas is refused, and left alone, when it is damaged or holds the maps of two books. Move it out of the canvas folder to export a new one. A canvas without its centre card is no longer known as the book's map: the next export makes a new one beside it.

## Single quotes

`Export quote` in the selection bar, or `E`, saves one passage as a note of its own (OBS-014). A selection becomes a highlight first, with the usual merge rules; a merge is saved at once, so it offers no `Undo`. The note goes to the quotes folder (Settings → Quotes; empty means the notes folder), named and filled from the quote templates. A taken name gets ` (2)`. Without a vault, the save dialog opens; a file that already exists is refused, never replaced. The browser preview downloads the note.

A quote note is a snapshot: minima never finds or updates it again. When its frontmatter holds `minima_id`, `minima_highlight` is added if the template lacks it, so the note never passes for the book's own. On Android and iOS the quote opens the share sheet instead, whatever vault is chosen.

## Destinations

- Export Markdown… opens the native desktop save dialog, with or without a vault folder. Select the Markdown file in the Obsidian vault (the same file for future exports). A new file is created if absent. Existing notes are read, merged, checked for changes and replaced via a temporary file. The command accepts no arbitrary path from JavaScript; the dialog grants a one-use selection. On mobile there is no such dialog: the share sheet takes its place. File-copy updates require valid UTF-8 and preserve the original BOM and line endings outside the managed section.

Every export action resolves to a typed `ExportOutcome`: saved, quote-saved, map-saved, map-updated, unchanged, cancelled, denied, vault-denied, unavailable, refused or copy-made. When a native write is denied or unavailable, the outcome carries the merged note as a safe copy, which the user can download instead; the original file is never written by that path. Messages are fixed text and never contain a path, note text or marker.

Keep personal text, links, tags and custom frontmatter outside the minima-begin/minima-end section. The checksum detects edits inside the managed region and refuses the update; move manual edits outside it before retrying. Unknown/legacy notes and mismatched publication identities are refused. Legacy snapshots can be kept and their personal text copied outside the new managed section; no automatic destructive conversion. A removed highlight disappears only from an unchanged managed region.

The file replacement on desktop and iOS detects changes between selection and the final check. It cannot provide an atomic compare-and-swap against an external writer during the tiny check/rename window; avoid simultaneous edits. No Obsidian plugin, account or network is required; only `{{minima_link}}` needs the `minima:` link handler, which the installed app registers. Native runtime and mobile export require device tests. Browser/Rust/domain tests are included, not yet validated at time of writing.
