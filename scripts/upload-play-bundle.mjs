// SPDX-License-Identifier: MPL-2.0
/**
 * Uploads a signed Android App Bundle to the internal testing track of Google
 * Play. Called by .github/workflows/store-release.yml; docs/store-release.md
 * explains the service account.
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
const TRACK = 'internal';

function signedAssertion(account) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 600 };
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url');
  return `${unsigned}.${signature}`;
}

/**
 * Publishes `bundle` in one edit, which Play applies only when it is committed,
 * and returns the version code Play read from it.
 *
 * @throws when a call is refused, naming the step and Google's message.
 */
export async function uploadBundle({ account, appId, bundle, status, fetch }) {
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

  const { id } = await call('open an edit', `${API}${edits}`, { method: 'POST', headers: json, body: '{}' });
  const { versionCode } = await call(
    'upload the bundle',
    `${API}/upload${edits}/${id}/bundles?uploadType=media`,
    { method: 'POST', headers: { authorization, 'content-type': 'application/octet-stream' }, body: bundle },
  );
  await call('assign the internal track', `${API}${edits}/${id}/tracks/${TRACK}`, {
    method: 'PUT',
    headers: json,
    body: JSON.stringify({ track: TRACK, releases: [{ versionCodes: [String(versionCode)], status }] }),
  });
  await call('commit the edit', `${API}${edits}/${id}:commit`, { method: 'POST', headers: json });
  return versionCode;
}

async function main() {
  const [appId, bundlePath, status] = process.argv.slice(2);
  if (!appId || !bundlePath || !['completed', 'draft'].includes(status)) {
    throw new Error('usage: upload-play-bundle.mjs <application id> <bundle.aab> <completed|draft>');
  }
  const account = JSON.parse(process.env.PLAY_SERVICE_ACCOUNT);
  const bundle = readFileSync(bundlePath);
  const versionCode = await uploadBundle({ account, appId, bundle, status, fetch });
  console.log(`Version code ${versionCode} is on the ${TRACK} track as ${status}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
