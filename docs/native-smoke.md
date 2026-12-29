# Native smoke protocol

One runner-neutral manual protocol for the three installed lanes: Android
emulator, iOS simulator and Fedora x86_64 Flatpak. The protocol uses the
application's existing picker, real typed IPC and app-owned SQLite only; it adds
no product feature, IPC command, SQL command or UI state.

This is the shared procedure referenced by the M1 native plan. It is a manual
observation performed by an operator on a prepared host. Automated
build/install/launch steps are useful preconditions but are not this smoke.

## Fixture

| Property | Value |
|---|---|
| Path | `tests/fixtures/native-smoke/minima-smoke.epub` |
| Title | `Minima Native Smoke` |
| SHA-256 / book ID | `36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46` |
| Spine | two items; navigation target is `OEBPS/text/chapter-2.xhtml` |
| Provenance | [`tests/fixtures/native-smoke/README.md`](../tests/fixtures/native-smoke/README.md) |

The archive is synthetic, has no DRM and no remote resource. It is built with the
pinned `fflate` writer using stored (`level: 0`) entries and a fixed local-calendar
timestamp, so EPUB 3's `mimetype` entry is stored first (uncompressed, no extra
field) and the bytes are identical in every host timezone. The fixture test
asserts this on the raw bytes. Verify the file before starting (macOS uses
`shasum -a 256`):

```sh
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum tests/fixtures/native-smoke/minima-smoke.epub
else
  shasum -a 256 tests/fixtures/native-smoke/minima-smoke.epub
fi
# 36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46
```

If the digest differs, stop: a mismatched fixture cannot produce valid evidence.
Never hand-edit the fixture; change the generator and follow its README.

## Hard rules

- Use a **fresh disposable** device, simulator or Flatpak user environment and a
  fresh disposable app profile. Never touch a personal library, personal profile
  or existing app data.
- Run the **packaged application assets**. A development server, browser preview,
  WebView harness or IndexedDB view is not native evidence.
- Use the real UI picker and real typed IPC. No mocked IPC, no direct SQL inserts,
  no test-only command, no database pre-seeding and no path override.
- Host inspection is **read-only** and happens only after the app is terminated:
  copy the database out of the sandbox, then open the copy with
  `sqlite3 -readonly` (or `file:…?mode=ro`). Never write to app-owned data.
- Record placeholders (`<serial>`, `<UDID>`, `$SMOKE_OUT`), never real usernames,
  home paths, tokens or provider credentials in the result.
- A successful launch, created SQLite tables or a surviving local process is not
  smoke. Smoke requires the observed import/open/navigate/terminate/reopen cycle
  and the database assertions below.

## Dispositions

Use the register vocabulary exactly:

| Disposition | Meaning |
|---|---|
| `pass` | Every declared native step below was observed successfully against a real installed runtime. |
| `fail` | A step was reached and its assertion did not hold (wrong title, missing row, byte mismatch, unrestored location, inconsistent database). |
| `blocked` | A required prerequisite is unavailable: toolchain, licence, prepared host, picker, portal, or readable database. Names the missing item and affected IDs. |
| `not-run` | The protocol has not been executed, or the operator cancelled the import. Never a pass. |
| `pending` | A run is queued waiting for a runner/operator. Never a pass. |

Only an executed `pass` contributes to `MC-03`, and `MC-03` still requires all
three lanes. `blocked`, `not-run`, `pending` and `fail` leave `MC-03` unsatisfied.
Every smoke leaves release gates `G1`–`G7` open; installed smoke is not M6
signed-device, upgrade or provider acceptance.

## Procedure

Perform the identical sequence on every lane. Platform commands only collect the
database; they do not change the logic. Keep one profile throughout: never clear
app data between the two snapshots.

1. Record the environment: exact commit, package digest, fixture SHA-256, app ID
   (`io.github.paolosantucci.minima` on Android and iOS, `io.github.paolo_santucci.minima` on
   Linux), OS/API version, device class, architecture and WebView version. Use an
   explicit `unknown: <reason>` rather than inventing one. Set `APP=<app ID>`, `ID=<fixture SHA-256>`, `SMOKE_OUT` to a
   disposable output directory, and `SNAPSHOT_A`/`SNAPSHOT_B` to two new
   subdirectories of it.
2. **Absence before import.** Locate app-owned `minima.sqlite3` on the disposable
   profile. If it does not exist yet, absence holds. If it exists, copy it to a
   throw-away `$SMOKE_OUT/before/` snapshot and confirm the fixture fingerprint
   has zero rows.
3. **Launch** the installed package. Confirm the packaged reader/library loads.
4. **Import** the fixture through the existing file picker. Cancelling the picker
   or an unavailable picker is non-success: record `not-run` or `blocked`, never
   `pass`, and confirm no fixture row was created.
5. **Open** the imported book and confirm the title is `Minima Native Smoke`.
6. **Navigate** into Chapter Two (`OEBPS/text/chapter-2.xhtml`) using the normal
   Contents/reader controls, then **return to the Library using the normal Library
   control** so the reader's save drains. Do not force a save through an added
   command. The UI never displays the exact CFI; do not look for it on screen.
7. **Terminate** the application cleanly and confirm the process is gone. Do not
   clear app data.
8. **Snapshot A.** Copy the terminated app's database read-only into
   `$SNAPSHOT_A` and read the persisted `reading_states.payload.cfi`. That value
   is the recorded location; snapshot A is the only source of the CFI.
9. **Relaunch** in a fresh process against the same profile, open the book and
   visibly confirm Chapter Two is restored, then return to the Library with the
   normal control. Do not clear app data between the snapshots.
10. **Terminate** again and take **Snapshot B** from the same profile. Compare
    B's CFI with A's and confirm the title, row and stored bytes are unchanged.
11. **Assert** both snapshots read-only using the lane commands below.

`reopen` means termination plus a fresh process with unchanged app data and a
visible restoration of Chapter Two; a reload inside the same process does not
satisfy it. Reading the CFI from a read-only snapshot is host inspection, not a
new IPC or test hook.

## Lane commands (read-only collection)

Set `SMOKE_OUT` to a disposable output directory and `DEST` to `$SNAPSHOT_A` or
`$SNAPSHOT_B` for the two captures. Copy the database (and its WAL files if
present) out of the sandbox into `"$DEST"`, keeping the original `minima.sqlite3`
basename and its `-wal`/`-shm` siblings adjacent: a renamed database loses its
WAL association. If the database is locked, inconsistent, or inaccessible, stop
and record `blocked`; never write to the live file. macOS hosts use `shasum -a
256` instead of `sha256sum`; the assertion helper below selects either.

### Android emulator

Debug builds permit `run-as`. Resolve the path once, then copy it into each
snapshot directory:

```sh
APP=io.github.paolosantucci.minima
SERIAL=<serial>   # operator sets the emulator serial; always quote uses
DEST="$SNAPSHOT_A"
mkdir -p "$DEST"
DB_PATH=$(adb -s "$SERIAL" shell run-as "$APP" find . -name minima.sqlite3 | head -n 1 | tr -d '\r')
if [ -n "$DB_PATH" ]; then
  adb -s "$SERIAL" exec-out run-as "$APP" cat "$DB_PATH" > "$DEST/minima.sqlite3"
  for suffix in -wal -shm; do
    if adb -s "$SERIAL" shell run-as "$APP" test -e "$DB_PATH$suffix"; then
      adb -s "$SERIAL" exec-out run-as "$APP" cat "$DB_PATH$suffix" > "$DEST/minima.sqlite3$suffix"
    fi
  done
fi
```

### iOS simulator

Resolve the terminated app's data container, then copy the database and any
siblings into the snapshot directory:

```sh
APP=io.github.paolosantucci.minima
UDID=<UDID>   # operator sets the selected booted simulator; always quote uses
DATA=$(xcrun simctl get_app_container "$UDID" "$APP" data)
DEST="$SNAPSHOT_A"
mkdir -p "$DEST"
find "$DATA" -name 'minima.sqlite3*' -exec cp {} "$DEST/" \;
```

### Flatpak

The sandbox's app data is isolated under the per-app host directory:

```sh
DATA_DIR="$HOME/.var/app/io.github.paolo_santucci.minima/data"
DEST="$SNAPSHOT_A"
mkdir -p "$DEST"
find "$DATA_DIR" -name 'minima.sqlite3*' -exec cp {} "$DEST/" \;
```

After step 10, repeat the same lane block with `DEST="$SNAPSHOT_B"` to take the
second snapshot from the same profile. Do not clear or recreate the profile
between the two captures.

## Assertions on the snapshots

Run these after Snapshots A and B exist. `digest` selects the host's SHA-256 tool,
so the same steps work on Linux and macOS.

```sh
ID=36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46
SNAPSHOT_A="$SMOKE_OUT/snapshot-a"
SNAPSHOT_B="$SMOKE_OUT/snapshot-b"

digest() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi
}

# Snapshot A: report shape and identity.
sqlite3 -readonly "$SNAPSHOT_A/minima.sqlite3" "SELECT id, title FROM books"
# The fixture row must have id = $ID and title = 'Minima Native Smoke'.

# Snapshot B: stored bytes hash to the fixture digest.
sqlite3 -readonly "$SNAPSHOT_B/minima.sqlite3" "SELECT hex(data) FROM books WHERE id='$ID'" \
  | xxd -r -p | digest | cut -d' ' -f1
# Must print $ID.

CFI_A=$(sqlite3 -readonly "$SNAPSHOT_A/minima.sqlite3" \
  "SELECT payload FROM reading_states WHERE book_id='$ID'" | jq -r '.cfi')
CFI_B=$(sqlite3 -readonly "$SNAPSHOT_B/minima.sqlite3" \
  "SELECT payload FROM reading_states WHERE book_id='$ID'" | jq -r '.cfi')
test -n "$CFI_A" && test "$CFI_A" = "$CFI_B" && echo "reopen restored $CFI_B"

# Persisted payload identity and speed.
sqlite3 -readonly "$SNAPSHOT_B/minima.sqlite3" \
  "SELECT payload FROM reading_states WHERE book_id='$ID'" \
  | jq -e --arg id "$ID" '.id == $id and (.cfi | length > 0) and (.wordsPerMinute >= 60)'
```

Pass requires: before import no fixture row; in Snapshot A exactly one fixture
row with `books.title` equal to `Minima Native Smoke`; in Snapshot B
`sha256(data)` equal to the fixture digest, `reading_states.book_id` equal to the
fixture digest, a non-empty decoded `cfi`, and `CFI_B` equal to `CFI_A` after the
visible reopen. `books`, `reading_states` and `minima.sqlite3` are the existing
native schema; do not add tables, columns, IPC or test hooks.

If WAL data was outstanding when the process was killed, the copy may be stale:
stop and record `blocked`/`fail` as observed. Never infer success from a table's
existence or from a stale row.

## Recording the result

Record the eight declared native steps exactly as the evidence register expects:
`build`, `install`, `launch`, `import`, `open`, `navigate`, `reopen`, `sqlite`.
Each is `pass`, `fail`, `blocked`, `not-run` or `pending`. Include the app ID, exact
commit, package and fixture digests, runtime (OS/API, architecture, device class,
WebView) and the sanitized database observations. Provider is `n/a`.

Automation may fill `build`, `install` and `launch`; the operator observation
fills the rest. CI never synthesizes an operator observation. Register
incorporation is serialized by the operator, bound to the exact commit, and
historical results are never relabelled as the current HEAD.

## Out of scope

Signed artifacts, physical devices, final package upgrade/data survival, live
Dropbox/WebDAV and all other M6 acceptance remain outside this protocol. A
passing smoke here does not close `G1`–`G7`, and `MC-03` stays open until all
three installed lanes pass.

## Annex: provider and settings scenarios

Scenarios for providers, Settings, Removed books, the book actions sheet, remote position offers and cover sync are outside the fixed eight-step protocol above, which stays exactly as written. They are not verified: none has been run on an installed build. They are listed, still not run, in the [M5 runbook](evidence/runbooks/m5-installed-runtime.md) and the [two-device checklist](two-device-sync-checklist.md); neither is evidence until it is run and reviewed.
