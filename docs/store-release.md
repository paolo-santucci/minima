# Store release

The `Store release` workflow
([.github/workflows/store-release.yml](../.github/workflows/store-release.yml))
builds, signs and uploads minima to TestFlight and to the internal and
closed testing tracks of Google Play. It never submits the app for public release.

The application id is `io.github.paolosantucci.minima` in both stores (owner
decision, 2026-12-25). It cannot change after the first upload. The Flatpak has another one,
`io.github.paolo_santucci.minima`
([packaging/flatpak/README.md](../packaging/flatpak/README.md#application-id-rename)).

## What only the owner can do

- Open the two developer accounts and accept their agreements.
- Create the app record. Apple's API
  [does not create apps](https://developer.apple.com/documentation/appstoreconnectapi/apps.md),
  and Google's
  [only changes apps that already have a package](https://developers.google.com/android-publisher/edits/workflow).
- Upload the first Play bundle by hand, for the same reason. The workflow
  builds and signs it.
- Stand behind the encryption declaration below, which is a legal one.

## Encryption declaration

`src-tauri/Info.ios.plist` sets `ITSAppUsesNonExemptEncryption` to `false`, so
App Store Connect does not ask about encryption at every build. Apple
[asks for no document](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)
when an app uses only the encryption of its system, which is what minima does:

- HTTPS goes through Secure Transport (`reqwest` with `native-tls`) on iOS only;
  the other platforms keep `rustls`. Secure Transport stops at TLS 1.2, so a
  WebDAV server that accepts only TLS 1.3 cannot be reached from iOS.
- Credentials are in the Keychain, and hashes identify files.
- zip.js is built without its ciphers (`scripts/zip-without-encryption.mjs`).

The workflow stops if a known cipher library reaches the iOS crates. Before
adding one, change the declaration: Apple then wants a French declaration for an
app distributed in France.

## Keys

The keys are secrets of the GitHub environment `stores`, usable from `main`
only. [scripts/store-keys.sh](../scripts/store-keys.sh) sets them from your own
computer (it needs `gh`, Node.js, `openssl` and a JDK):

```sh
scripts/store-keys.sh environment
scripts/store-keys.sh apple ~/Downloads/AuthKey_XXXXXXXXXX.p8 <issuer-id>
scripts/store-keys.sh apple-signing <certificate.p12> <profile.mobileprovision>
scripts/store-keys.sh android
scripts/store-keys.sh play ~/Downloads/<service-account>.json
```

| Secret | Where it comes from |
| --- | --- |
| `APP_STORE_CONNECT_KEY` | App Store Connect, Users and Access, Integrations: a team key with the **App Manager** role. It only uploads. The `.p8` file downloads only once |
| `APP_STORE_CONNECT_KEY_ID` | The key's id, also in the file name |
| `APP_STORE_CONNECT_ISSUER_ID` | Above the list of keys on the same page |
| `IOS_P12_BASE64` | The team's Apple Distribution certificate with its private key, exported from Keychain Access as `.p12`. The same one signs every app of the team |
| `IOS_P12_PASSWORD` | The password chosen for that export; the script asks for it |
| `IOS_PROFILE_BASE64` | developer.apple.com, Profiles: a new profile of type App Store Connect for the application id, with that certificate |
| `ANDROID_UPLOAD_KEYSTORE` | Created by the script; Google keeps the app signing key (Play App Signing) |
| `ANDROID_UPLOAD_KEYSTORE_PASSWORD` | Created by the script |
| `PLAY_SERVICE_ACCOUNT` | JSON key of a Google Cloud service account, in a project with the Google Play Android Developer API enabled, invited in Play Console, Users and permissions, with the right to release to testing tracks |
| `MINIMA_DROPBOX_APP_KEY` | Already a repository secret, shared with the Flatpak build |

Both `apple` commands store nothing until `scripts/check-apple-keys.mjs` accepts
the values: it asks App Store Connect about the key and the app record, and
reads the profile's app, type and expiry. The workflow repeats the check before
it builds. It does not compare the certificate with the profile; Xcode does.

The certificate and the profile expire after a year. Create both again, then run
`apple-signing` again. Cloud signing would avoid them, but Apple allows it only
to a key with the Admin role.

## First run

1. **iOS.** Register the application id and create the app record, set the Apple
   keys, then run the workflow with target `ios`.
2. **Android.** Set the upload key, then run the workflow with target `android`
   and `upload` cleared. Download the bundle from the run's artifacts and upload
   it by hand to Internal testing in the Play Console.
3. Set the Play service account. Until the Play Console lets the app leave its
   draft state, choose `play_status` = `draft` and confirm each release there.
4. Set up Closed testing in the Play Console, on the track that is already there
   (`alpha` in the API), and release the first build on it by hand. Until then
   the upload stops after internal testing and says so.

Afterwards, one run uploads both:

```sh
gh workflow run store-release.yml -f target=both
```

## Rules

- Only a manual dispatch from `main` signs or uploads. Pull requests that change
  the lane build unsigned packages without the store keys.
- A failed publishing run is never rerun automatically
  ([development.md](development.md#runs-without-a-runner)).
- Every Android build goes to internal testing first, then to closed testing,
  where Google reviews it before the testers get it. If an earlier build is
  still in review, the new one replaces it. A failure at closed testing leaves
  the build on internal testing: promote it by hand in the Play Console.
- The build number is the workflow's run number. Renaming the workflow file
  restarts it, and the stores refuse a number they have seen. The visible
  version is `version` in `src-tauri/tauri.conf.json`.
- `src-tauri/mobile/PrivacyInfo.xcprivacy` is Apple's privacy manifest: update
  it when minima starts to collect data or to use another API from Apple's list.
  The build log lists the listed calls the binary contains. `statfs` is there
  and is not declared, because none of Apple's reasons describes a use we have
  confirmed; if Apple reports it after an upload, trace the caller first.
- An uploaded build is not installed smoke: [native-smoke.md](native-smoke.md)
  still needs an operator.
