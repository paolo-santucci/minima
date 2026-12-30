// SPDX-License-Identifier: MPL-2.0
/**
 * Uploads a signed Android App Bundle to the internal testing track of Google
 * Play, then releases the same build on the closed testing track. Called by
 * .github/workflows/store-release.yml; docs/store-release.md explains the
 * service account.
 *
 *   node scripts/upload-play-bundle.mjs <application id> <bundle.aab> <completed|draft>
 *
 * PLAY_SERVICE_ACCOUNT holds the service account's JSON key. Written against
 * the REST API so that no third-party action or package ever sees that key.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const API = 'https://androidpublisher.googleapis.com';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const INTERNAL = 'internal';
/** The API's name for the closed testing track that every app starts with. */
const CLOSED = 'alpha';

function signedAssertion(account) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 600 };
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url');
  return `${unsigned}.${signature}`;
}

/**
 * Signs in to Google Play as `account` and returns the two releases of a build.
 * They are separate edits, because Google reviews a closed testing release and
 * not an internal one: a problem with the first must not hold back the second.
 *
 * Every call throws when it is refused, naming the step and Google's message.
 */
export async function connectToPlay({ account, appId, status, fetch }) {
  async function call(step, url, options) {
    const response = await fetch(url, options);
    const text = await response.text();
    if (!response.ok) throw new Error(`${step}: HTTP ${response.status} ${text}`);
    return JSON.parse(text);
  }

  const { access_token: token } = await call('get an access token', TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signedAssertion(account),
    }),
  });
  const authorization = `Bearer ${token}`;
  const json = { authorization, 'content-type': 'application/json' };
  const edits = `/androidpublisher/v3/applications/${appId}/edits`;

  /** Runs `change` in an edit, which Play applies only when it is committed. */
  async function inEdit(change) {
    const { id } = await call('open an edit', `${API}${edits}`, { method: 'POST', headers: json, body: '{}' });
    const result = await change(id);
    await call('commit the edit', `${API}${edits}/${id}:commit`, { method: 'POST', headers: json });
    return result;
  }

  function assign(id, track, versionCode) {
    return call(`assign the ${track} track`, `${API}${edits}/${id}/tracks/${track}`, {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ track, releases: [{ versionCodes: [String(versionCode)], status }] }),
    });
  }

  /** @throws when testers do not use the closed track, so the build would reach nobody. */
  async function requireClosedRelease(id) {
    const { tracks = [] } = await call('list the tracks', `${API}${edits}/${id}/tracks`, { headers: json });
    const used = tracks.filter(({ releases }) => releases?.length).map(({ track }) => track);
    if (!used.includes(CLOSED)) {
      throw new Error(`the ${CLOSED} track has no release; tracks with one: ${used.join(', ') || 'none'}`);
    }
  }

  return {
    /** Uploads `bundle` to internal testing and returns the version code Play read from it. */
    uploadToInternal: (bundle) =>
      inEdit(async (id) => {
        const { versionCode } = await call(
          'upload the bundle',
          `${API}/upload${edits}/${id}/bundles?uploadType=media`,
          { method: 'POST', headers: { authorization, 'content-type': 'application/octet-stream' }, body: bundle },
        );
        await assign(id, INTERNAL, versionCode);
        return versionCode;
      }),

    /** Releases an uploaded build on closed testing, which sends it to Google for review. */
    releaseToClosed: (versionCode) =>
      inEdit(async (id) => {
        await requireClosedRelease(id);
        await assign(id, CLOSED, versionCode);
      }),
  };
}

async function main() {
  const [appId, bundlePath, status] = process.argv.slice(2);
  if (!appId || !bundlePath || !['completed', 'draft'].includes(status)) {
    throw new Error('usage: upload-play-bundle.mjs <application id> <bundle.aab> <completed|draft>');
  }
  const account = JSON.parse(process.env.PLAY_SERVICE_ACCOUNT);
  const bundle = readFileSync(bundlePath);
  const play = await connectToPlay({ account, appId, status, fetch });
  const versionCode = await play.uploadToInternal(bundle);
  console.log(`Version code ${versionCode} is on the ${INTERNAL} track as ${status}.`);
  await play.releaseToClosed(versionCode);
  console.log(`Version code ${versionCode} is on the ${CLOSED} track as ${status}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
