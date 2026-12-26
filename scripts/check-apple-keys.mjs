// SPDX-License-Identifier: MPL-2.0
/**
 * Checks in seconds that the Apple keys fit the app, because a wrong value
 * otherwise shows only minutes into the build, or after it. Called by
 * .github/workflows/store-release.yml and by scripts/store-keys.sh.
 *
 *   node scripts/check-apple-keys.mjs signing <application id>
 *   node scripts/check-apple-keys.mjs upload <application id>
 *
 * `signing` reads IOS_PROFILE_BASE64. `upload` reads APP_STORE_CONNECT_KEY,
 * APP_STORE_CONNECT_KEY_ID and APP_STORE_CONNECT_ISSUER_ID, and asks App Store
 * Connect. No value is printed and nothing changes at Apple.
 */
import { createPrivateKey, createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const APPS = 'https://api.appstoreconnect.apple.com/v1/apps';

/** Returns what is wrong with a provisioning profile, or null. */
export function findSigningProblem({ appId, profile, now = new Date() }) {
  // The profile is a signed envelope around a plain-text property list.
  const plist = /<plist[\s\S]*<\/plist>/.exec(profile.toString('latin1'))?.[0];
  if (plist === undefined) return 'IOS_PROFILE_BASE64 is not a .mobileprovision file.';

  const valueOf = (key) => new RegExp(`<key>${key}</key>\\s*<(?:string|date)>([^<]*)<`).exec(plist)?.[1];
  // The identifier starts with the team id: TEAM123456.app.id
  const profileApp = valueOf('application-identifier')?.replace(/^[^.]*\./, '');
  if (profileApp !== appId) return `The profile is for ${profileApp}, not for ${appId}.`;
  if (/<key>(?:ProvisionedDevices|ProvisionsAllDevices)<\/key>/.test(plist)) {
    return 'The profile is not of the type App Store Connect.';
  }
  const expiration = valueOf('ExpirationDate');
  if (!(new Date(expiration) > now)) return `The profile expired on ${expiration}. Create a new one.`;
  return null;
}

function shapeProblem({ privateKey, keyId, issuerId }) {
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
 * Returns why the key cannot upload `appId`, or null.
 *
 * @throws when Apple's answer says nothing about the key, as in an outage.
 */
export async function findUploadProblem({ appId, keys, fetch }) {
  const malformed = shapeProblem(keys);
  if (malformed !== null) return malformed;

  const response = await fetch(`${APPS}?${new URLSearchParams({ 'filter[bundleId]': appId })}`, {
    headers: { authorization: `Bearer ${bearerToken(keys)}` },
  });
  if (response.status === 401) {
    return 'Apple does not recognise the key: the .p8 file, its key id and the issuer id do not belong together, or the key was revoked.';
  }
  if (response.status === 403) return 'The key may not read the apps. It needs the App Manager role.';
  if (!response.ok) throw new Error(`App Store Connect: HTTP ${response.status}`);

  const { data } = await response.json();
  if (!data.some(({ attributes }) => attributes.bundleId === appId)) {
    return `App Store Connect has no app record for ${appId}: create it under Apps.`;
  }
  return null;
}

const CHECKS = {
  signing: (appId, env) =>
    findSigningProblem({ appId, profile: Buffer.from(env.IOS_PROFILE_BASE64 ?? '', 'base64') }),
  upload: (appId, env) =>
    findUploadProblem({
      appId,
      keys: {
        privateKey: env.APP_STORE_CONNECT_KEY ?? '',
        keyId: env.APP_STORE_CONNECT_KEY_ID ?? '',
        issuerId: env.APP_STORE_CONNECT_ISSUER_ID ?? '',
      },
      fetch,
    }),
};

async function main() {
  const [kind, appId] = process.argv.slice(2);
  const problem = await CHECKS[kind](appId, process.env);
  if (problem === null) {
    console.log(`Apple ${kind}: the values fit ${appId}.`);
    return;
  }
  console.error(problem);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
