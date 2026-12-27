# Two-device sync: owner checklist for UT-1

Status: not run

A manual script for the owner, for the first hands-on pause (UT-1 in the [re-plan](plans/lp-20261221-app-owned-storage-replan-plan.md)). Automated tests use fakes and a mocked native layer, so nothing here has been observed against a live Dropbox or WebDAV server, in an installed build or on a second device. Filling in this file records what you saw; it is not evidence until it has been run, and a case left blank was not run. A filled checklist is not evidence of a passing release either: it records an owner's observation and changes no row of the evidence register.

The sync folder is minima's own storage (owner decision D18): only minima writes there, and minima never lists the folder or reads a file it did not write. Do not put, rename or delete files in it yourself, except where case 7 asks you to.

## Before you start

- Use a new, empty test folder that you own and that holds nothing you care about: a WebDAV folder, or the app folder of a Dropbox app made for testing (owner decision Q3). Do not reuse a folder from an earlier development build: books published there without a minima copy cannot be downloaded by another device.
- Device A and device B need separate, fresh libraries: two machines, two user accounts or a virtual machine. A phone can be either device; for Dropbox, the app must also list the redirect URI `minima://oauth`.
- Developer database: a database created by a disclosure version 2 or 3 build needs no reset, but its consent no longer counts (case 1). A database created by a disclosure version 1 build must be deleted (`minima.sqlite3` in the app data directory).
- Use three DRM-free test EPUBs under 50 MiB, one of them close to that size so that a download lasts long enough to cancel. Keep the originals outside the test folder and note their SHA-256 (`sha256sum *.epub`).
- Nothing synchronizes by itself. Every step that says "synchronize" means tapping the sync cloud, in the library header or in the reader's top bar.

The only files that should ever appear in the folder are `minima-journal-v2.json`, `minima-book-v1-<sha256>.epub` (one per imported book), `minima-cover-v1-<sha256>` (one per book that has a cover, no extension) and, briefly during setup, a `minima-probe-...` object. Treat anything else as a finding.

## Case 1: connect with consent version 4

1. On device A, open the sync settings and connect the test folder. Read the disclosure before you confirm.
2. If device A was connected under an earlier build, tap the line under the library header first and note whether the sync cloud is available or the details give a reason. Then open Settings → Synchronization, tap the service in use and choose "Disconnect"; back on the page, tap the service, enter the folder or app key and credentials again, read what minima sends and tap "Connect".
3. Do the same on device B.

Expected: the disclosure lists five kinds of content, in this order: library metadata, highlights and notes, per-device progress, referenced EPUB files, cover images of your books. It says nothing about listing the folder or about a file that disappears. A connection recorded under version 3 or earlier offers no synchronization and sends nothing until you reconnect. After confirming, nothing is uploaded until you synchronize.

If the build provides the Dropbox app key at build time (`MINIMA_DROPBOX_APP_KEY`, owner supplied), the Dropbox setup does not show the app key field; a build without it still offers the field. Do not write the key into this file.

Result:

## Case 2: import on A, cloud card on B

1. On device A, import the three EPUBs and synchronize.
2. Look at the folder with the provider's own tools.
3. On device B, synchronize.

Expected: on A the sync finishes and the folder holds the journal and one `minima-book-v1-<sha256>.epub` per book, each name matching the SHA-256 you noted. On B the three books appear as cloud cards with their titles and authors. No card for a file that minima did not write.

Result:

## Case 3: tap to download, progress and cancel

1. On device B, tap the large book's cloud card and watch the card.
2. Tap the same card again while it downloads.
3. While it downloads again, tap a second cloud card.
4. Let the download finish.

Expected: the card shows real download progress. The second tap shows "Download cancelled", the card returns to the cloud state and nothing is installed; a later tap downloads it. Tapping another card meanwhile shows "Another book is downloading. Try again when it finishes." When the download finishes the book opens, and it stays on the device.

Result:

## Case 4: reading position and highlights

1. On device A, open a book, read a few pages and add a highlight with a note. Synchronize.
2. On device B, synchronize, download that book if needed and open it.
3. On device B, move further on, add another highlight, synchronize; then synchronize on device A and open the book there.

Expected: B shows A's highlight and note; A then shows B's highlight. Open the book on B before any local reading: if A has one remote position, B offers that single position, with a choice to use it, keep this device's position or start from the beginning. The position is never adopted automatically (no auto-adopt): record that nothing moves until you choose. Each device keeps its own position until you choose to resume from the other. After a sync on both devices there is one book and no conflict. A position or highlight changed on both devices between two syncs shows as a conflict to resolve, never as a silent choice.

Result:

## Case 5: lost network

1. On device B, tap a cloud card and cut the network during the download. Restore it and tap again.
2. With the network off, tap a book that is not on the device, then synchronize.

Expected: the interrupted card shows the failed mark, nothing is installed, and the retry downloads it. Offline, the tap shows "This book isn’t on this device yet. Connect to download it." and the sync reports a failure; no card disappears and downloaded books still open.

Result:

## Case 6: remove from library

1. On device A, choose "Remove from library" on one book and confirm. Synchronize.
2. Look at the folder.
3. On device B, synchronize.

Expected: the book leaves A's library and, after B synchronizes, B's library too. Its `minima-book-v1-<sha256>.epub` object is still in the folder: removal publishes a tombstone in the journal and deletes no remote object (owner decision OD-3). 
4. On device A or B, open Settings → Synchronization → Books in the cloud, choose Restore for that book and synchronize both devices.

After step 4 the book returns with its highlights and notes on both devices. Restore works from the journal alone: the `minima-book-v1-<sha256>.epub` and `minima-cover-v1-<sha256>` objects are still in the folder, and nothing is uploaded or deleted for it.

Result:

## Case 7: missing object

1. Import a fourth EPUB on device A only, synchronize, and note its SHA-256.
2. With the provider's own tools, delete its `minima-book-v1-<sha256>.epub` from the folder. This is the one deliberate exception to leaving the folder alone.
3. On device B, synchronize and tap that book's cloud card.

Expected: the download fails with "This book can’t be downloaded yet. Synchronize on a device that has it." No other file in the folder is read, listed or changed, and the other books still download (owner decision OD-4). Note whether a later sync on A uploads the object again, and report what you see: no repair pass is specified.

Result:

## Case 8: covers

1. Use a build with cover objects (R3) and the cloud-only cover change (PR #64). On device A, open each of the three books once, so that each has its cover thumbnail, then synchronize. If one of your EPUBs declares no cover, note which.
2. Look at the folder.
3. On device B, synchronize and look at the cloud cards before downloading anything.
4. With the provider's own tools, delete the `minima-cover-v1-<sha256>` of one book that B has not downloaded. Import a fifth EPUB on device A, synchronize on A, then synchronize on B.
5. On device B, download one book and open it, so that B has a thumbnail it made itself. Synchronize on A, then twice on B.

Expected: after step 1 the folder holds one `minima-cover-v1-<sha256>` per book with a cover, named after the book's SHA-256. On B the cloud cards show the same covers as A after one synchronization; a book without a cover keeps the typographic cover. After step 4 the fifth book's cover appears on B; nothing replaces the deleted cover, no error is shown and the card keeps the cover it already had (or the typographic one if it had none). In step 5 the book's cover stays as it was, with no flicker or change: a synchronization never overwrites a thumbnail the device already has, whether it made it or downloaded it. A cloud-only card (a book not downloaded) needs no downloaded book or catalog row for its cover to be stored, as PR #64 changed; record whether a cover appears on B only after a second synchronization. A deleted or unreadable cover is asked for again only after one day, so it does not come back within this run of the checklist.

Result:

## Reporting

For each case write the date, the commit, the platform, how the app ran (`npm run tauri -- dev` or the release binary), the provider or server product and what you saw. A run on a desktop window or an emulator is recorded as such and is not device evidence. Do not paste credentials, tokens, server addresses or personal file paths.
