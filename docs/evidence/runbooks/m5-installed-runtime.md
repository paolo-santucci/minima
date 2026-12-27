# M5 installed-runtime runbook

Status: open obligations. Nothing in this runbook has been executed. No installed iOS, Android or Flatpak run has passed, no device screen-reader walkthrough has been performed and no device measurement has been taken. The register records every scenario below as `blocked` (records `m5-installed-ios-runbook`, `m5-installed-android-runbook`, `m5-installed-flatpak-runbook`, `m5-device-screen-reader`, `m5-native-publication-isolation` and `m5-device-measurements` in [`register.json`](../register.json)).

The Linux lane (cargo library tests, Vitest and mocked Playwright) is recorded separately as supporting evidence only. It does not close any scenario here.

## Rules for whoever executes this runbook

- Run on the installed package, never on the browser preview, and bind the record to the exact commit that was built.
- Record the package digest, the runtime (OS, version, architecture, device class, WebView) and the fixture digest. Unobserved fields stay `unknown: <reason>`.
- A blocked row never becomes `pass` by editing it. An executed installed run is a new reviewed record, or an explicitly re-pinned policy change in the evidence checker tests, and it carries the tier and environment the validator demands. A browser, simulator-less or Linux result never promotes an installed record.
- Only an observed `verified-release` / `release` pass that carries the package digest, a null blocker and all eight native steps (`build`, `install`, `launch`, `import`, `open`, `navigate`, `reopen`, `sqlite`) recorded as passed closes an obligation or a gate. Until then all six `m5-*` rows stay `blocked` and AC-01 to AC-08 and AC-14 stay open.
- Use no real credentials and no live provider. Provider validation belongs to a separate approved probe.
- Record a failed or partial scenario as `fail` with the observed step. Do not retry silently.

## Shared fixture

Use the deterministic fixture `tests/fixtures/native-smoke/minima-smoke.epub`, SHA-256 `36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46`, the same one the [native smoke protocol](../../native-smoke.md) uses. Import by the platform file picker only; the WebView must not receive a path.

The hostile-EPUB inventory for AC-14 is an owner-blocked prerequisite and does not exist in the repository: the owner supplies and approves the files, and no path is named here until they exist. AC-14 stays open until then.

## iOS installed scenarios

Prerequisites: macOS Apple Silicon host, Xcode with its licence accepted, an iOS simulator runtime or a device, the pinned Foliate archive.

| Scenario | Steps | Expected observation |
| --- | --- | --- |
| AC-01 first offline reading | Install, enable airplane mode, import the fixture, open, turn pages, relaunch | Book opens offline and the position survives relaunch. |
| AC-02 duplicate import | Import the same bytes under a second name, then a non-EPUB file | Duplicate reports no second record; the non-EPUB is refused with a category and nothing stored. |
| AC-03 adaptive pace | Read several pages at a steady pace, then jump | Time remaining adapts; jumps and idle time are excluded. |
| AC-04 reflow | Change typography and rotate | Position is preserved across reflow. |
| AC-05 mobile lifecycle | Background and foreground the app mid-page, force a failed save if the harness allows | Saved position matches; a failed save shows the retry notice and keeps the position. |
| AC-06 Obsidian manual content | Export, edit text outside the managed region, export again | Outside text is preserved. |
| AC-07 Obsidian conflict | Edit inside the managed region, export again | Export refuses an unsafe merge with a conflict outcome and keeps both versions. |
| AC-08 mobile native export | Export through the native document picker, then cancel once | A written file is reported as saved; a cancel is reported as cancelled, not as success. |
| AC-14 malicious EPUB | Import each hostile fixture | Each is refused or isolated; no script, network or file access is observed. |

## Android installed scenarios

Prerequisites: JDK, Android SDK platform and build-tools, NDK, an emulator or device, adb, accepted licences.

Run every row of the iOS table with the Android picker, `adb` for install and relaunch, and an app-data check that the SQLite file holds the position. Record the same fields.

## Flatpak installed scenarios

Prerequisites: Fedora x86_64 host, Flatpak and Flatpak Builder, GNOME Platform and SDK with the required extensions, a disposable app profile.

Run every row of the iOS table through the desktop file portal. Additionally confirm the sandbox grants only the documented permissions and that an export outside the granted folder is refused.

## Owner prerequisites

None of these is available to an agent. Each is supplied by the owner before any scenario runs, and none is recorded in the repository:

- hosts: a macOS Apple Silicon host for iOS, a host with the Android SDK and NDK, and a Fedora x86_64 host for Flatpak;
- device matrix: which physical devices, OS versions and WebView versions count for each lane;
- test accounts: a Dropbox test account and a WebDAV test server that the owner controls, never a personal account;
- app registration and redirect: the Dropbox app registration with its redirect for each platform;
- owned test folder: a new, empty folder that nothing else uses;
- `MINIMA_DROPBOX_APP_KEY`: the build-time key, supplied by the owner in the build environment. Never write its value in a record, a log or this repository.

## Milestone S scenarios (not run)

Every scenario below is blocked on the prerequisites above and has not been run. They add no row to the register and close no obligation.

| Scenario | Steps | Expected observation |
| --- | --- | --- |
| Settings: Removed books and Restore | Remove a book from the library, open Settings, Synchronization, Books in the cloud, choose Restore | The book returns with its highlights and notes; no remote object was deleted by the removal. |
| Settings: export sections | Choose a vault, type a folder and a template in Obsidian, Book map and Quote export, then restart the app | Each value is still there; an invalid one is named under its field and was not stored. |
| Book actions sheet on a local card | Open the sheet on a book held on this device | Local actions are offered; actions that do not apply are left out, not disabled. |
| Book actions sheet on a cloud card | Open the sheet on a cloud card | Only the actions that apply to a book not on this device are offered. |
| Single remote offer | Open a book that has one remote position on another device | One offer shows that position with a choice to use it, keep this device's position or start from the beginning. No auto-adopt: nothing changes until the reader chooses. |
| Cover sync | Synchronize two devices, one holding a book the other does not | The cloud card shows the cover without a download; a thumbnail the device already has is never replaced. |
| Build key hides the app-key field | Build with `MINIMA_DROPBOX_APP_KEY` set, then without it, and open the sync settings | With the key the app-key field is hidden; without it the field is offered. |

## Flatpak shell checks (not run)

On the installed Flatpak only: confirm the launcher icon shows in the desktop's application grid and launcher, and confirm the document-portal picker label names minima and shows no raw path. Record what is seen; an unobserved check stays `unknown: <reason>`.

## Device screen-reader walkthroughs

Record `m5-device-screen-reader`. For VoiceOver (iOS), TalkBack (Android) and Orca (Flatpak) walk: open the library, import, open a book, open and close each reader panel, read a saved and a retry notice, and export. Expected: every control has a name, focus moves into and back out of panels, notices are announced once, and no control is reachable only by pointer.

## Native publication isolation

Record `m5-native-publication-isolation`. On each installed runtime, open a publication whose chapter tries script execution, a remote fetch, a parent-frame access and a file read. Expected: none succeeds, and the same-origin frame note in `docs/architecture.md` still describes the observed isolation.

## Device measurements

Record `m5-device-measurements` with the `minima-measurement-v1` fields (import, open and reflow time, page-turn samples with p50 and p95) on a device. The figures the Linux Playwright run produced are proposed and non-device; they are not thresholds and do not satisfy this obligation.
