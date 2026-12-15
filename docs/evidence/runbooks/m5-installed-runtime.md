# M5 installed-runtime runbook

Status: open obligations. Nothing in this runbook has been executed. No installed iOS, Android or Flatpak run has passed, no device screen-reader walkthrough has been performed and no device measurement has been taken. The register records every scenario below as `blocked` (records `m5-installed-ios-runbook`, `m5-installed-android-runbook`, `m5-installed-flatpak-runbook`, `m5-device-screen-reader`, `m5-native-publication-isolation` and `m5-device-measurements` in [`register.json`](../register.json)).

The Linux lane (cargo library tests, Vitest and mocked Playwright) is recorded separately as supporting evidence only. It does not close any scenario here.

## Rules for whoever executes this runbook

- Run on the installed package, never on the browser preview, and bind the record to the exact commit that was built.
- Record the package digest, the runtime (OS, version, architecture, device class, WebView) and the fixture digest. Unobserved fields stay `unknown: <reason>`.
- Change a record from `blocked` to `pass` only with the verified-release tier and the release environment, after a reviewed run. A browser, simulator-less or Linux result never promotes an installed record.
- Use no real credentials and no live provider. Provider validation belongs to a separate approved probe.
- Record a failed or partial scenario as `fail` with the observed step. Do not retry silently.

## Shared fixture

Use the deterministic EPUB fixture and its digest from `docs/evidence/native/` and the malicious-EPUB fixtures from the preflight corpus. Import by the platform file picker only; the WebView must not receive a path.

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

## Device screen-reader walkthroughs

Record `m5-device-screen-reader`. For VoiceOver (iOS), TalkBack (Android) and Orca (Flatpak) walk: open the library, import, open a book, open and close each reader panel, read a saved and a retry notice, and export. Expected: every control has a name, focus moves into and back out of panels, notices are announced once, and no control is reachable only by pointer.

## Native publication isolation

Record `m5-native-publication-isolation`. On each installed runtime, open a publication whose chapter tries script execution, a remote fetch, a parent-frame access and a file read. Expected: none succeeds, and the same-origin frame note in `docs/architecture.md` still describes the observed isolation.

## Device measurements

Record `m5-device-measurements` with the `minima-measurement-v1` fields (import, open and reflow time, page-turn samples with p50 and p95) on a device. The figures the Linux Playwright run produced are proposed and non-device; they are not thresholds and do not satisfy this obligation.
