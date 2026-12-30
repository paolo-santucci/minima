/* SPDX-License-Identifier: MPL-2.0 */
//
// The Play upload against a recorded fetch: no network and a throwaway key.
// That Google accepts the calls is proved only by a real "Store release" run.
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import { connectToPlay } from './upload-play-bundle.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const ACCOUNT = { client_email: 'ci@example.iam.gserviceaccount.com', private_key: privateKey };
const BUNDLE = Buffer.from('bundle');
const API = 'https://androidpublisher.googleapis.com';
const EDITS = '/androidpublisher/v3/applications/app.id/edits';

/** Answers the calls in order and records them. */
function recordedFetch(answers) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: String(url), ...options });
    const { status = 200, body = {} } = answers[calls.length - 1];
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetch };
}

const TOKEN = { body: { access_token: 'token' } };
const INTERNAL_ANSWERS = [TOKEN, { body: { id: 'edit1' } }, { body: { versionCode: 7 } }, {}, {}];

/** The answers to a closed testing release when `tracks` are the app's tracks. */
const closedAnswers = (tracks) => [TOKEN, { body: { id: 'edit2' } }, { body: { tracks } }, {}, {}];

function connect(fetch, status = 'completed') {
  return connectToPlay({ account: ACCOUNT, appId: 'app.id', status, fetch });
}

const requests = (calls) => calls.map(({ method = 'GET', url }) => `${method} ${url}`);

test('the bundle goes to the internal track in one committed edit', async () => {
  const { calls, fetch } = recordedFetch(INTERNAL_ANSWERS);
  assert.equal(await (await connect(fetch, 'draft')).uploadToInternal(BUNDLE), 7);
  assert.deepEqual(requests(calls), [
    'POST https://oauth2.googleapis.com/token',
    `POST ${API}${EDITS}`,
    `POST ${API}/upload${EDITS}/edit1/bundles?uploadType=media`,
    `PUT ${API}${EDITS}/edit1/tracks/internal`,
    `POST ${API}${EDITS}/edit1:commit`,
  ]);
  assert.equal(calls[2].body, BUNDLE);
  assert.deepEqual(JSON.parse(calls[3].body), {
    track: 'internal',
    releases: [{ versionCodes: ['7'], status: 'draft' }],
  });
  for (const call of calls.slice(1)) assert.equal(call.headers.authorization, 'Bearer token');
});

test('the uploaded build goes to the closed track in an edit of its own', async () => {
  const { calls, fetch } = recordedFetch(closedAnswers([{ track: 'alpha', releases: [{ versionCodes: ['6'] }] }]));
  await (await connect(fetch)).releaseToClosed(7);
  assert.deepEqual(requests(calls).slice(1), [
    `POST ${API}${EDITS}`,
    `GET ${API}${EDITS}/edit2/tracks`,
    `PUT ${API}${EDITS}/edit2/tracks/alpha`,
    `POST ${API}${EDITS}/edit2:commit`,
  ]);
  assert.deepEqual(JSON.parse(calls[3].body), {
    track: 'alpha',
    releases: [{ versionCodes: ['7'], status: 'completed' }],
  });
});

test('a closed track without a release is not used, and the ones in use are named', async () => {
  const tracks = [{ track: 'alpha' }, { track: 'Beta testers', releases: [{ versionCodes: ['6'] }] }];
  const { calls, fetch } = recordedFetch(closedAnswers(tracks));
  const play = await connect(fetch);
  await assert.rejects(play.releaseToClosed(7), /alpha track has no release; tracks with one: Beta testers/);
  assert.equal(calls.length, 3);
});

test('the service account signs a short-lived request for the publisher scope only', async () => {
  const { calls, fetch } = recordedFetch([TOKEN]);
  await connect(fetch);
  const [header, claims, signature] = calls[0].body.get('assertion').split('.');
  const verifier = createVerify('RSA-SHA256').update(`${header}.${claims}`);
  assert.ok(verifier.verify(publicKey, signature, 'base64url'));
  const { iss, scope, aud, iat, exp } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(iss, ACCOUNT.client_email);
  assert.equal(scope, 'https://www.googleapis.com/auth/androidpublisher');
  assert.equal(aud, 'https://oauth2.googleapis.com/token');
  assert.ok(exp - iat <= 3600);
});

test('a refused call stops before the commit and reports what Google said', async () => {
  const refusal = { status: 403, body: { error: { message: 'Version code 7 has already been used.' } } };
  const { calls, fetch } = recordedFetch([...INTERNAL_ANSWERS.slice(0, 2), refusal]);
  const play = await connect(fetch);
  await assert.rejects(play.uploadToInternal(BUNDLE), /upload the bundle: HTTP 403.*already been used/);
  assert.equal(calls.length, 3);
});
