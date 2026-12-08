# Sync provider spikes

Run only against a folder you own and explicitly choose for testing. The script creates one randomly named test file and deletes it on exit; if a connection fails after creation, inspect the printed path for leftovers. No existing files should be overwritten. Credentials stay in the local process environment, never in the repository. No automatic redirects. Python 3 standard library only.

## Dropbox

Create a scoped Dropbox app with app-folder access; use a temporary token with files.content.read, files.content.write, files.metadata.read and files.metadata.write access as applicable. Set MINIMA_DROPBOX_TOKEN and optionally MINIMA_DROPBOX_FOLDER (existing folder; default app root). Run:

    python3 scripts/sync-probe.py dropbox

Checks upload/download, duplicate rejection, revision-conditional update, stale revision rejection and cursor continuation. OAuth PKCE and refresh token storage are not implemented.

## WebDAV

Set MINIMA_WEBDAV_URL to an existing HTTPS test folder, MINIMA_WEBDAV_USER and MINIMA_WEBDAV_PASSWORD (prefer an app password). Run:

    python3 scripts/sync-probe.py webdav

Checks PROPFIND, create-only PUT, readback, strong ETag and stale-write rejection. Servers that ignore conditional headers fail the probe.

Neither provider is wired into the UI yet. No live credentials are configured and live tests have not run.
