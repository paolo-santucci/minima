/* SPDX-License-Identifier: MPL-2.0 */
//
// The checks of the Apple keys against a fake App Store Connect, a throwaway
// key and a made-up profile. What Apple really answers is seen only in a real
// run.
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import { findSigningProblem, findUploadProblem } from './check-apple-keys.mjs';

const APP_ID = 'app.id';
const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const KEYS = { privateKey, keyId: 'ABCDE12345', issuerId: '12345678-90ab-cdef-1234-567890abcdef' };

function signingProblem({ app = APP_ID, expires = '2027-06-01T00:00:00Z', extra = '' } = {}) {
  const profile = Buffer.concat([
    Buffer.from([0x30, 0x82, 0xff, 0x00]),
    Buffer.from(`<?xml version="1.0"?><plist version="1.0"><dict>
      <key>ExpirationDate</key>
      <date>${expires}</date>
      <key>Entitlements</key><dict>
        <key>application-identifier</key>
        <string>TEAM123456.${app}</string>
      </dict>${extra}</dict></plist>`),
    Buffer.from([0xa0, 0x82, 0x00]),
  ]);
  return findSigningProblem({ appId: APP_ID, profile, now: new Date('2027-01-01') });
}

/** Asks a fake App Store Connect that answers with these apps, or this status. */
async function uploadProblem({ apps = [APP_ID], status = 200, keys = {} } = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    const data = apps.map((bundleId) => ({ attributes: { bundleId } }));
    return new Response(JSON.stringify({ data }), { status });
  };
  return { problem: await findUploadProblem({ appId: APP_ID, keys: { ...KEYS, ...keys }, fetch }), calls };
}

test('a current App Store profile of the app is no problem', () => {
  assert.equal(signingProblem(), null);
});

test('any other profile is named', () => {
  assert.match(signingProblem({ app: 'other.app' }), /is for other\.app, not for app\.id/);
  assert.match(signingProblem({ expires: '2026-12-31T00:00:00Z' }), /expired on 2026-12-31/);
  assert.match(signingProblem({ extra: '<key>ProvisionedDevices</key><array/>' }), /not of the type/);
  assert.match(findSigningProblem({ appId: APP_ID, profile: Buffer.from('p12') }), /not a \.mobileprovision/);
});

test('a key that sees the app record is no problem', async () => {
  const { problem, calls } = await uploadProblem();
  assert.equal(problem, null);
  const [header, claims, signature] = calls[0].headers.authorization.replace('Bearer ', '').split('.');
  const verifier = createVerify('SHA256').update(`${header}.${claims}`);
  assert.ok(verifier.verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, signature, 'base64url'));
  assert.equal(JSON.parse(Buffer.from(header, 'base64url')).kid, KEYS.keyId);
  const { iss, aud, iat, exp } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.deepEqual([iss, aud], [KEYS.issuerId, 'appstoreconnect-v1']);
  assert.ok(exp - iat <= 1200);
});

test('a value of the wrong shape is named before Apple is asked', async () => {
  for (const [name, value, expected] of [
    ['issuerId', 'TEAM123456', /APP_STORE_CONNECT_ISSUER_ID/],
    ['keyId', 'AuthKey_X', /APP_STORE_CONNECT_KEY_ID/],
    ['privateKey', 'nonsense', /APP_STORE_CONNECT_KEY /],
  ]) {
    const { problem, calls } = await uploadProblem({ keys: { [name]: value } });
    assert.match(problem, expected);
    assert.equal(calls.length, 0);
  }
});

test('each refusal says what to correct', async () => {
  assert.match((await uploadProblem({ status: 401 })).problem, /does not recognise the key/);
  assert.match((await uploadProblem({ status: 403 })).problem, /App Manager role/);
  assert.match((await uploadProblem({ apps: ['app.id.other'] })).problem, /no app record/);
});

test('any other answer is an error, not a verdict on the key', async () => {
  await assert.rejects(uploadProblem({ status: 500 }), /HTTP 500/);
});
