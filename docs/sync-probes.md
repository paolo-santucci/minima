# Sync provider spikes

Run only against a folder you own and explicitly choose for testing. The script creates one randomly named test file and deletes it on exit; if a connection fails after creation, inspect the printed path for leftovers. No existing files should be overwritten. Credentials stay in the local process environment, never in the repository. No automatic redirects. Python 3 standard library only.

## In-app verification gate and this manual probe

The application connects a provider from the transient settings panel, and that path is separate from these scripts. Dropbox uses the authorization code flow with PKCE S256 in the external browser and the fixed redirect `http://127.0.0.1:53682/callback` on desktop or `minima://oauth` on Android and iOS (register both in the Dropbox app console, under OAuth 2, Redirect URIs); the refresh token goes to the platform credential store and only a short-lived access token stays in memory. WebDAV first proves the folder with an authenticated `PROPFIND Depth: 0` that must answer 207, then writes the supplied Basic or Bearer credential straight to the secure store. Both kinds then run the native conditional-semantics probe against an isolated `minima-probe-<32 lowercase hex>` object and activate the provider only if create-only write, readback, strong validator, conditional update and stale-write rejection all pass. A failure persists `failed/inactive` and later requests are refused before any provider call.

The script below is a manual, owner-run tool and is not invoked by the application. It exists so an owner can inspect a folder independently before approving it in-app; it does not share the application's PKCE flow, credential store or verification state.

## Dropbox

Create a scoped Dropbox app with app-folder access; use a temporary token with files.content.read, files.content.write, files.metadata.read and files.metadata.write access as applicable. Set MINIMA_DROPBOX_TOKEN and optionally MINIMA_DROPBOX_FOLDER (existing folder; default app root). Run:

    python3 scripts/sync-probe.py dropbox

Checks upload/download, duplicate rejection, revision-conditional update, stale revision rejection and cursor continuation. The temporary account token belongs to this script only; the application's PKCE flow and refresh-token storage are implemented natively and never read this environment variable.

## WebDAV

Set MINIMA_WEBDAV_URL to an existing HTTPS test folder, MINIMA_WEBDAV_USER and MINIMA_WEBDAV_PASSWORD (prefer an app password). Run:

    python3 scripts/sync-probe.py webdav

Checks PROPFIND, create-only PUT, readback, strong ETag and stale-write rejection. Servers that ignore conditional headers fail the probe.

No live Dropbox or WebDAV probe was executed in this milestone. Both need owner-gated credentials and an owner-selected test folder, neither of which is available here, so every provider path is exercised only by injected, scripted and loopback-fixture senders. A real-provider confirmation remains pending; nothing in this document is a live result.
