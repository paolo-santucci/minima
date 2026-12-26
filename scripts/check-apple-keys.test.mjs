/* SPDX-License-Identifier: MPL-2.0 */
//
// The check of the Apple keys against a fake App Store Connect: no network and
// a throwaway key. What Apple really answers is seen only in a real run.
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import { findProblem } from './check-apple-keys.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const KEYS = {
  privateKey,
  keyId: 'ABCDE12345',
  issuerId: '12345678-90ab-cdef-1234-567890abcdef',
  teamId: 'TEAM123456',
};
const APP_ID = 'app.id';
const HEALTHY = {
  users: [{}],
  bundleIds: [
    { attributes: { identifier: 'app.id.other', seedId: 'OTHER' } },
    { attributes: { identifier: APP_ID, seedId: KEYS.teamId } },
  ],
  apps: [{ attributes: { bundleId: APP_ID } }],
};

/** Answers each resource with its list, or with a status when given a number. */
async function problemWith(answers = {}, keys = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: new URL(url), ...options });
    const answer = { ...HEALTHY, ...answers }[calls.at(-1).url.pathname.split('/').at(-1)];
    return typeof answer === 'number'
      ? new Response('{}', { status: answer })
      : new Response(JSON.stringify({ data: answer }));
  };
  const problem = await findProblem({ appId: APP_ID, keys: { ...KEYS, ...keys }, fetch });
  return { problem, calls };
}

test('matching keys, an Admin role and an app record are no problem', async () => {
  const { problem, calls } = await problemWith();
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
    ['teamId', 'Paolo', /APPLE_TEAM_ID/],
    ['issuerId', 'TEAM123456', /APP_STORE_CONNECT_ISSUER_ID/],
    ['keyId', 'AuthKey_X', /APP_STORE_CONNECT_KEY_ID/],
    ['privateKey', 'nonsense', /APP_STORE_CONNECT_KEY /],
  ]) {
    const { problem, calls } = await problemWith({}, { [name]: value });
    assert.match(problem, expected);
    assert.equal(calls.length, 0);
  }
});

test('each refusal says what to correct', async () => {
  for (const [answers, expected] of [
    [{ users: 401 }, /does not recognise the key/],
    [{ users: 403 }, /Admin role/],
    [{ bundleIds: [] }, /not registered/],
    [{ bundleIds: [{ attributes: { identifier: APP_ID, seedId: 'OTHERTEAM1' } }] }, /APPLE_TEAM_ID/],
    [{ apps: [] }, /no app record/],
  ]) {
    assert.match((await problemWith(answers)).problem, expected);
  }
});

test('any other answer is an error, not a verdict on the keys', async () => {
  await assert.rejects(problemWith({ users: 500 }), /users: HTTP 500/);
});
