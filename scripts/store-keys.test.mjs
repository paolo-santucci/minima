/* SPDX-License-Identifier: MPL-2.0 */
//
// scripts/store-keys.sh against fake `gh`, `keytool`, `openssl` and `node`: which
// secret receives which value, and that an upload key is never replaced.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('store-keys.sh', import.meta.url));
const FAKES = {
  gh: '#!/bin/sh\n[ "$1 $2 $4 $5" = "secret set --env stores" ] || exit 9\ncat > "$FAKE_DIR/secret.$3"\n',
  keytool: '#!/bin/sh\nprintf "store %s" "$(ls "$FAKE_DIR" | wc -l)" > "$3"\n',
  openssl: '#!/bin/sh\necho password\n',
  // Accepts one issuer and one profile, "profile" in base64.
  node: '#!/bin/sh\n[ "$2:$APP_STORE_CONNECT_ISSUER_ID$IOS_PROFILE_BASE64" = upload:issuer ] || [ "$2:$IOS_PROFILE_BASE64" = signing:cHJvZmlsZQ== ]\n',
};

function withFakes(run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'minima-store-keys-'));
  try {
    for (const [name, text] of Object.entries(FAKES)) {
      writeFileSync(path.join(dir, name), text);
      chmodSync(path.join(dir, name), 0o755);
    }
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: dir, MINIMA_KEYS_DIR: path.join(dir, 'keys') };
    const execute = (...args) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env, input: 'p12 password\n' });
    const secrets = () =>
      Object.fromEntries(
        readdirSync(dir)
          .filter((name) => name.startsWith('secret.'))
          .map((name) => [name.slice('secret.'.length), readFileSync(path.join(dir, name), 'utf8')]),
      );
    run({ dir, execute, secrets });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the Apple key id comes from the file name Apple gives it', () => {
  withFakes(({ dir, execute, secrets }) => {
    const key = path.join(dir, 'AuthKey_ABC123.p8');
    writeFileSync(key, 'private\n');
    assert.equal(execute('apple', key, 'issuer').status, 0);
    assert.deepEqual(secrets(), {
      APP_STORE_CONNECT_KEY: 'private\n',
      APP_STORE_CONNECT_KEY_ID: 'ABC123',
      APP_STORE_CONNECT_ISSUER_ID: 'issuer',
    });
  });
});

test('the signing files are stored with a password that is asked and not printed', () => {
  withFakes(({ dir, execute, secrets }) => {
    const [certificate, profile] = ['certificate', 'profile'].map((name) => {
      writeFileSync(path.join(dir, name), name);
      return path.join(dir, name);
    });
    const result = execute('apple-signing', certificate, profile);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /p12 password/);
    assert.deepEqual(secrets(), {
      IOS_P12_BASE64: Buffer.from('certificate').toString('base64'),
      IOS_P12_PASSWORD: 'p12 password',
      IOS_PROFILE_BASE64: Buffer.from('profile').toString('base64'),
    });
  });
});

test('values that fail the check are not stored', () => {
  withFakes(({ dir, execute, secrets }) => {
    const key = path.join(dir, 'AuthKey_ABC123.p8');
    writeFileSync(key, 'private\n');
    assert.notEqual(execute('apple', key, 'another-issuer').status, 0);
    assert.notEqual(execute('apple-signing', key, key).status, 0);
    assert.deepEqual(secrets(), {});
  });
});

test('the upload key is created once, reused afterwards and never printed', () => {
  withFakes(({ execute, secrets }) => {
    const first = execute('android');
    assert.equal(first.status, 0, first.stderr);
    const created = secrets();
    assert.match(Buffer.from(created.ANDROID_UPLOAD_KEYSTORE, 'base64').toString(), /^store /);
    assert.equal(created.ANDROID_UPLOAD_KEYSTORE_PASSWORD, 'password');
    assert.doesNotMatch(first.stdout + first.stderr, /password\n/);
    assert.equal(execute('android').status, 0);
    assert.deepEqual(secrets(), created);
  });
});

test('a wrong call sets nothing and shows the usage', () => {
  withFakes(({ execute, secrets }) => {
    for (const args of [[], ['apple', 'only-a-file'], ['play']]) {
      const result = execute(...args);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /store-keys\.sh environment/);
    }
    assert.deepEqual(secrets(), {});
  });
});
