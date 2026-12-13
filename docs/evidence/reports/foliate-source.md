# Foliate source provenance and digest reconfirmation

**Task**: TASK-02 — verified local-source Foliate preparation
**Date**: 2026-12-12
**Status**: reconfirmed and adopted

## Pinned source

| Field | Value |
| --- | --- |
| Upstream | `johnfactotum/foliate-js` |
| Revision | `78914aef4466eb960965702401634c2cb348e9b1` |
| Archive | `https://codeload.github.com/johnfactotum/foliate-js/tar.gz/78914aef4466eb960965702401634c2cb348e9b1` |
| SHA-256 | `4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38` |
| Size | 3 802 771 bytes |
| Archive root | `foliate-js-78914aef4466eb960965702401634c2cb348e9b1/` |

The assessment candidate digest was **independently reconfirmed**, not copied from
the candidate string: the codeload archive was downloaded again from the pinned
URL during TASK-02 and hashed with `sha256sum`. The result matched
`4878cd5f…5adf02f38` and was byte-identical (`cmp`) to the assessment copy kept
outside the repository. The constant is now adopted by
`scripts/prepare-foliate.mjs` as `FOLIATE_SHA256`.

The archive is not committed. Any CI/container provisioning step must download
the pinned URL and verify this digest before supplying it as
`MINIMA_FOLIATE_SOURCE`; package preparation itself never downloads.

## Archive inspection

`tar -tzf` / `tar -tvzf` and an independent header parse observed:

- one top-level directory only, named for the pinned revision;
- 231 regular files and 10 directories;
- one GNU PAX metadata record (`pax_global_header`), skipped as non-extractable;
- no absolute paths, traversal entries, symlinks, hardlinks or device entries;
- required engine entry points `epub.js`, `epubcfi.js`, `view.js` and upstream
  `LICENSE` present, all non-empty.

The upstream license is retained unchanged in the prepared target:

| Field | Value |
| --- | --- |
| License | MIT (`Copyright (c) 2022 John Factotum`) |
| Size | 1 070 bytes |
| SHA-256 | `b621ffc351fe263bc9b09dd0bc1c9332fda9c462a3904c1e4f0b4d3236b9c28c` |

## Preparation contract

`MINIMA_FOLIATE_SOURCE=/absolute/archive.tar.gz node scripts/prepare-foliate.mjs`
(also the `postinstall` entry) then:

1. requires `MINIMA_FOLIATE_SOURCE` to name a **regular** local file (not a
   directory, FIFO or symlink) of at most 16 MiB; the size from `fstat` is used
   as the allocation bound and a one-byte growth probe rejects a file that grows
   during the read (`MISSING_SOURCE`, `SOURCE_TOO_LARGE`). The read descriptor is
   opened with supported `O_NOFOLLOW`/`O_NONBLOCK` (or the platform fallback) so
   a path replaced by a symlink, FIFO or device after `lstat` cannot hang before
   `fstat` rejects it;
2. reads the bounded archive and hashes it before any extraction; rejects a
   digest mismatch (`CHECKSUM_MISMATCH`), a corrupt gzip/tar stream
   (`INVALID_ARCHIVE`), and traversal/absolute/link/duplicate/multi-root entries
   (`UNSAFE_ARCHIVE`);
3. requires exactly `foliate-js-<revision>/` with the four required files
   (`MISSING_ENTRY`), including a non-empty license;
4. extracts only into a unique staging directory inside `vendor/`;
5. writes the ZIP/fflate substitutions, the fail-closed PDF stub and the
   `.minima-revision` stamp;
6. publishes by rename, removes its own staging directory best-effort, and
   releases the lock in a paired outer `finally`;
7. holds `vendor/.foliate-prepare.lock` exclusively (owner PID recorded); a
   contending invocation fails `LOCKED`. Failure to create staging or to remove
   staging never skips the lock release. A non-`ENOENT` failure to unlink the
   owned lock emits a warning naming only the lock basename, with manual
   remediation; it never masks the primary outcome or turns a successful
   publication into a failure.

Publication details:

- Replacing an existing target uses **two renames** (`target -> backup`,
  `staging -> target`). This is **not** a cross-process atomic replacement and
  provides no interruption guarantee: a crash between the renames can leave the
  previous target under `.foliate-backup-<uuid>` and no live target.
- A failed second rename attempts to restore the backup to the target; if that
  restore also fails, the backup is kept for manual recovery.
- After a successful second rename, failure to delete that exact backup is
  **not** reported as a failed publication. The publication succeeds, the
  previous target is retained under the backup name, and a warning names only
  that basename plus manual cleanup guidance. No other paths are deleted.
- No stale staging, lock or backup is automatically removed. An operator must
  inspect leftovers rather than relying on broad deletes.
- Diagnostics avoid absolute local paths: source-path errors are generic, the
  success message names the target generically, and retained backup/lock
  warnings use basenames with remediation.

There is no network code and no fallback to a previous `.minima-revision` stamp.
Missing or invalid input therefore fails closed even when an earlier target is
present.

## Verification performed

| Check | Result |
| --- | --- |
| `node --test scripts/prepare-foliate.test.mjs` | 16 tests passed, 0 failed |
| Conformance tests before the bounded-read/registration fix | 3 targeted tests failed (non-regular source, oversized source, unusable vendor path); green after the fix |
| Diagnostic test | CLI and warnings expose no absolute source path; lock/retained-backup remediation text and `O_NOFOLLOW`/`O_NONBLOCK` use are asserted statically |
| Real pinned archive prepared into a temporary vendor directory | pass: pinned stamp, engine files, license, substitutions and PDF stub observed |
| Real archive digest re-download (`sha256sum`, `cmp`) | pass: matches adopted constant; byte-identical to assessment copy |
| Static CLI inspection in tests | no `http(s)`, `node:http(s)/net/tls`, `child_process`, `curl`, `wget` or fetch fallback |

Tests use synthetic archives and temporary vendor directories. Only the
module-level test API accepts an expected revision/digest override; the CLI
always uses the pinned constants. Backup-deletion failure, a lock-unlink failure
and a crash between the two publication renames cannot be injected without a
racy permission/fault seam; they are covered by the explicit code path and this
contract, not by an executed fault-injection test. A path swapped between
`lstat` and `open` is mitigated by `O_NOFOLLOW`/`O_NONBLOCK`, not reproduced by
a racy test.

## Limitations

- The digest authenticates the archive bytes, not GitHub's commit-to-archive
  mapping. The recorded provenance is the pinned codeload URL plus the observed
  bytes.
- Publication is not atomic across processes and interruption recovery is
  manual; the documented backup name is the only recovery source.
- Installed platform smoke, CI provisioning and container mounts are outside
  TASK-02 and remain with later tasks.
