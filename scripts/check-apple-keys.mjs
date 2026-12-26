// SPDX-License-Identifier: MPL-2.0
/**
 * Checks in seconds that the Apple keys can sign and upload the app, because
 * xcodebuild answers a wrong value only at the end of the build and without
 * saying which one. Called by .github/workflows/store-release.yml and by
 * scripts/store-keys.sh.
 *
 *   node scripts/check-apple-keys.mjs <application id>
 *
 * It reads APP_STORE_CONNECT_KEY, APP_STORE_CONNECT_KEY_ID,
 * APP_STORE_CONNECT_ISSUER_ID and APPLE_TEAM_ID, prints none of them and
 * changes nothing at Apple.
 */
import { createPrivateKey, createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const API = 'https://api.appstoreconnect.apple.com/v1';

function shapeProblem({ privateKey, keyId, issuerId, teamId }) {
  if (!/^[A-Z0-9]{10}$/.test(teamId)) return 'APPLE_TEAM_ID is not a team id: 10 capital letters and digits.';
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(issuerId)) {
    return 'APP_STORE_CONNECT_ISSUER_ID is not an issuer id: a UUID, shown above the list of team keys.';
  }
  if (!/^[A-Z0-9]{10}$/.test(keyId)) return 'APP_STORE_CONNECT_KEY_ID is not a key id: 10 capital letters and digits.';
  try {
    createPrivateKey(privateKey);
  } catch {
    return 'APP_STORE_CONNECT_KEY is not the content of a .p8 file.';
  }
  return null;
}

function bearerToken({ privateKey, keyId, issuerId }) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuerId, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' };
  const unsigned = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode(claims)}`;
  const key = { key: privateKey, dsaEncoding: 'ieee-p1363' };
  return `${unsigned}.${createSign('SHA256').update(unsigned).sign(key, 'base64url')}`;
}

/**
 * Returns what to correct, or null when the keys can sign and upload `appId`.
 *
 * @throws when Apple's answer says nothing about the keys, as in an outage.
 */
export async function findProblem({ appId, keys, fetch }) {
  const malformed = shapeProblem(keys);
  if (malformed !== null) return malformed;

  const headers = { authorization: `Bearer ${bearerToken(keys)}` };
  const list = (resource, query) => fetch(`${API}/${resource}?${new URLSearchParams(query)}`, { headers });
  async function dataOf(resource, response) {
    if (!response.ok) throw new Error(`${resource}: HTTP ${response.status}`);
    return (await response.json()).data;
  }

  // Only an Admin may list the users, and only an Admin key may cloud-sign.
  const users = await list('users', { limit: '1' });
  if (users.status === 401) {
    return 'Apple does not recognise the key: the .p8 file, its key id and the issuer id do not belong together, or the key was revoked.';
  }
  if (users.status === 403) return 'The key has no Admin role, which signing needs. Create a team key with the Admin role.';
  await dataOf('users', users);

  const bundleIds = await dataOf('bundleIds', await list('bundleIds', { 'filter[identifier]': appId, limit: '200' }));
  const registered = bundleIds.find(({ attributes }) => attributes.identifier === appId);
  if (registered === undefined) return `The App ID ${appId} is not registered in the team of this key.`;
  if (registered.attributes.seedId !== keys.teamId) {
    return `APPLE_TEAM_ID is not the team that owns the key and the App ID ${appId}.`;
  }

  const apps = await dataOf('apps', await list('apps', { 'filter[bundleId]': appId }));
  if (!apps.some(({ attributes }) => attributes.bundleId === appId)) {
    return `App Store Connect has no app record for ${appId}: create it under Apps.`;
  }
  return null;
}

async function main() {
  const keys = {
    privateKey: process.env.APP_STORE_CONNECT_KEY ?? '',
    keyId: process.env.APP_STORE_CONNECT_KEY_ID ?? '',
    issuerId: process.env.APP_STORE_CONNECT_ISSUER_ID ?? '',
    teamId: process.env.APPLE_TEAM_ID ?? '',
  };
  const problem = await findProblem({ appId: process.argv[2], keys, fetch });
  if (problem === null) {
    console.log('The Apple keys are good to sign and upload.');
    return;
  }
  console.error(problem);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
