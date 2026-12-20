# Remote discovery: owner live-test checklist

Status: not run

A manual script for the owner (spec FR-36). Automated tests use fakes and a mocked native layer, so nothing here has been observed against a live Dropbox or WebDAV server or on a second device.

## Before you start

- Use a test folder that you choose and that holds nothing you care about: a WebDAV folder, or the app folder of a Dropbox app made for testing. For case 8 you also need a second WebDAV folder, or a second Dropbox test app or account.
- Use DRM-free test EPUBs: a few under 50 MiB, one of them close to that size so that a download lasts long enough to interrupt. Keep the originals outside the test folder.
- Note the SHA-256 of every file you put in the folder (`sha256sum *.epub`).
- Device A and device B need separate databases: two machines, two user accounts or a virtual machine. Android cannot store a credential yet, so it cannot be either device.
- Developer database: a database created by the current `main` build (disclosure version 2) needs no reset; the new tables are added when this build starts. A database created by a disclosure version 1 build must still be deleted (`minima.sqlite3` in the app data directory).
- Prepare case 9 before this build first opens device A's database.
- Each case is one "Synchronize now" or a few. Titles and covers are read after the sync itself, at most 200 per run.
- A WebDAV server that does not change a folder's ETag when its contents change may hide an addition, removal or rename for up to seven days. Note the server if you see this.

Outside your own changes, the only files that should ever appear or change in the folder are `minima-journal-v2.json` and `minima-book-v1-<sha256>.epub` (and, briefly during setup, a `minima-probe-...` object). Treat anything else as a finding.

After each case, download the files you placed in the folder and compare their SHA-256 with your notes.

## Case 1: add

1. On device A, connect the test folder. Put two EPUBs in it, one in a subfolder. Choose "Synchronize now".

Expected: the sync finishes, then the titles and covers are read. Each file appears as a card with the cloud disc; until it is read it only counts in "N books still to catalogue". No `minima-book-v1-` copy is created for these files.

Your files: never modified, moved or renamed by minima; SHA-256 unchanged.

Result:

## Case 2: open on a second device

1. On device A, tap one found card, read a few pages, add a highlight, then synchronize.
2. On device B, connect the same folder, synchronize and tap the same book.

Expected: B shows the book once, with the cloud disc and A's progress. Tapping it shows download progress, then opens it at that position with the highlight. After another sync on both devices there is one book and no conflict.

Your files: never modified; SHA-256 unchanged, and still no minima copy of a file that is in the folder.

Result:

## Case 3: delete

1. Delete from the folder one file that no device has downloaded, and the file of the book downloaded in case 2.
2. Synchronize on device A, then on device B.

Expected: the never-downloaded book's card disappears. The downloaded book, its highlights and its progress stay, and a device that holds it uploads `minima-book-v1-<sha256>.epub` with the SHA-256 you noted. A device without the book shows "This book can’t be downloaded yet. Synchronize on a device that has it." until that upload.

Your files: never modified or deleted by minima; only you removed them, and the others keep their SHA-256.

Result:

## Case 4: rename

1. Add a new EPUB, synchronize, download it on device A and synchronize again.
2. Rename or move that file inside the folder, then synchronize on device A.

Expected: nothing is lost. The old location counts as gone, so A uploads its own copy. The renamed file appears as a second card once its title is read; tapping it joins the same book. A renamed file that nobody had downloaded simply changes card.

Your files: never modified, renamed or moved by minima; the renamed file keeps its SHA-256.

Result:

## Case 5: rewrite

1. With a downloaded, highlighted book, replace its file in the folder with a different EPUB under the same name.
2. Synchronize on device A.

Expected: the new content appears as a second book. The original book keeps its highlights and progress, and A uploads a copy with the original SHA-256.

Your files: never modified by minima; the replacement keeps the SHA-256 it had when you put it there.

Result:

## Case 6: cancel

1. On a device without the large book, tap its card, then tap it again while it downloads.
2. Start "Synchronize now" and choose "Cancel synchronization" while it runs. Then, with several files still to catalogue, synchronize and, while titles are being read, choose "Disconnect" (then reconnect through "Switch provider or destination").

Expected: the first shows "Download cancelled", the card returns to the cloud disc and nothing is installed; a later tap downloads it. Cancelling stops the sync without losing local changes. Disconnecting stops the reading of titles, found-only cards disappear and books already known from the journal stay.

Your files: never modified; SHA-256 unchanged.

Result:

## Case 7: lost network

1. Tap the large book and cut the network during the download. Restore it and tap again.
2. With the network off, tap a book that is not on the device, then choose "Synchronize now".

Expected: the interrupted card shows the failed mark, nothing is installed, and the retry downloads it. Offline, the tap shows "This book isn’t on this device yet. Connect to download it." and the sync reports a failure; no card disappears and downloaded books still open.

Your files: never modified; SHA-256 unchanged.

Result:

## Case 8: folder change

1. With some found-only books and some downloaded ones, use "Switch provider or destination" to point device A at the second folder. Do not synchronize yet.
2. Synchronize.

Expected: at once, found-only cards of the first folder disappear and books known from the journal stay. After the sync, each downloaded book missing from the new folder is uploaded there (at most 50 per sync). Books A does not hold show "can't be downloaded yet" when tapped. Nothing more is written to the first folder.

Your files: never modified in either folder; SHA-256 unchanged.

Result:

## Case 9: existing version 2 connection

1. With a build of `main` (disclosure version 2), connect the test folder on device A.
2. Start this build on the same database and open the sync panel.
3. Choose "Disconnect", then "Switch provider or destination", enter the folder or app key and credentials again, and read the confirmation before "Confirm switch".

Expected: before step 3 "Synchronize now" is unavailable because no consent is recorded, and nothing is listed, read or sent. The confirmation shows the new sentence "If a book file you put in the folder disappears, a device that has the book uploads its own copy." After confirming, synchronizing works. No database reset is needed.

Your files: never modified; SHA-256 unchanged.

Result:

## Reporting

For each case write the date, the commit, the platform, the provider or server product and what you saw. Do not paste credentials, tokens, server addresses or personal file paths. A case you did not run stays blank.
