/* SPDX-License-Identifier: MPL-2.0 */
//
// L0/L1 consistency checks for the native trust-boundary configuration
// (FR-33, FR-35, EC-23, S10).
//
// The unit under test is the tracked configuration tree: `tauri.conf.json`, the
// authored iOS plist and Android fragment, `Cargo.toml`, the capability file
// and the compiled handler list in `lib.rs`. These checks are static and host
// independent: they run under `npm run test:tooling` on any machine and never
// build a mobile package. A static pass proves only that the tracked wiring is
// internally consistent; it never proves that a mobile build compiled or ran.
//
// The iOS plist and Android fragment are parsed by `python3` (a documented
// container base tool) with `plistlib`/`ElementTree`, matching the sibling
// `scripts/native/android.test.mjs`, so the assertions inspect real nodes
// instead of regex-shaped guesses.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXPECTED_CSP,
  EXPECTED_FRAME_SANDBOX,
  checkCapability,
  checkCommandAllowlist,
  checkCsp,
  checkFrameSandboxes,
  expectedCapability,
  handlerNames,
  readCommandAllowlist,
} from './native-config-checker.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SRC_TAURI = path.join(ROOT, 'src-tauri');
const TAURI_CONFIG = path.join(SRC_TAURI, 'tauri.conf.json');
const FLATPAK_MANIFEST = path.join(ROOT, 'packaging', 'flatpak', 'io.github.paolo_santucci.minima.yml');
const IOS_PLIST = path.join(SRC_TAURI, 'Info.ios.plist');
const ANDROID_FRAGMENT = path.join(SRC_TAURI, 'mobile', 'android-intent-filter.xml');
const CARGO_MANIFEST = path.join(SRC_TAURI, 'Cargo.toml');
const CAPABILITY = path.join(SRC_TAURI, 'capabilities', 'default.json');
const LIB_RS = path.join(SRC_TAURI, 'src', 'lib.rs');

// The Android credential backend is valid only behind the mobile target
// predicate; declaring it unconditionally would drag JNI into desktop builds.
const MOBILE_ONLY_DEPENDENCY = 'android-native-keyring-store';
// A Dropbox client secret must never be authored: the flow is PKCE-only.
const SECRET_FIELD = /client[_-]?secret/i;
// No command crossing IPC may be named after a credential-bearing concept.
const SECRET_COMMAND = /secret|token|credential|password|authorization/i;

const PLIST_DUMP = `
import json, plistlib, sys
with open(sys.argv[1], "rb") as handle:
    data = plistlib.load(handle)
print(json.dumps(data))
`;

const XML_DUMP = `
import json, sys, xml.etree.ElementTree as ET
ANDROID = "{http://schemas.android.com/apk/res/android}"
def walk(element):
    attributes = {
        (key[len(ANDROID):] if key.startswith(ANDROID) else key): value
        for key, value in element.attrib.items()
    }
    return {
        "tag": element.tag,
        "attributes": attributes,
        "children": [walk(child) for child in element],
    }
print(json.dumps(walk(ET.parse(sys.argv[1]).getroot())))
`;

function pythonJson(source, file) {
  const result = spawnSync('python3', ['-c', source, file], { encoding: 'utf8' });
  assert.equal(result.status, 0, `python3 could not parse ${file}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function countTag(node, tag) {
  return (
    (node.tag === tag ? 1 : 0) +
    node.children.reduce((total, child) => total + countTag(child, tag), 0)
  );
}

/** Read a tracked configuration file, naming the missing file as the inconsistency. */
function readText(label, file) {
  assert.ok(
    existsSync(file),
    `${label}: file is absent at ${path.relative(ROOT, file)}; the native trust-boundary wiring is incomplete`,
  );
  return readFileSync(file, 'utf8');
}

function readJson(label, file) {
  return JSON.parse(readText(label, file));
}

/**
 * One `minima` scheme occurrence per platform file. A duplicate scheme or a
 * missing one both drift the deep-link registration owned by that file.
 */
function assertSingleMinima(label, raw) {
  const found = raw.match(/minima/g) ?? [];
  assert.equal(
    found.length,
    1,
    `${label}: expected exactly one 'minima' scheme occurrence, found ${found.length}; a duplicate or missing scheme drifts the deep-link registration`,
  );
}

function assertNoClientSecret(label, raw) {
  const match = SECRET_FIELD.exec(raw);
  assert.equal(
    match,
    null,
    `${label}: must not declare a client secret (${match?.[0]}); the Dropbox PKCE flow has no client secret`,
  );
}

function assertBundleInactive(label, config) {
  assert.equal(
    config.bundle?.active,
    false,
    `${label}: bundle.active must stay false; enabling bundling in this milestone ships an unreviewed package`,
  );
}

function assertNoDesktopDeepLink(label, config, raw) {
  const plugins = Object.keys(config.plugins ?? {}).filter((name) => /deep[-_]?link/i.test(name));
  assert.deepEqual(
    plugins,
    [],
    `${label}: desktop config must not register a deep-link plugin (${plugins.join(', ')}); only mobile builds deep-link`,
  );
  assert.doesNotMatch(
    raw,
    /deep[-_]?link/i,
    `${label}: desktop config must not mention a deep-link plugin; only mobile builds deep-link`,
  );
  assert.doesNotMatch(
    raw,
    /minima:\/\//i,
    `${label}: desktop config must not register the minima:// scheme; only mobile builds deep-link`,
  );
}

function assertNoSecretCommand(names) {
  const offenders = names.filter((name) => SECRET_COMMAND.test(name));
  assert.deepEqual(
    offenders,
    [],
    `src-tauri/src/lib.rs: generate_handler! must not expose a secret-bearing command (${offenders.join(
      ', ',
    )}); credentials stay in native state and never cross IPC`,
  );
}

/** Parse `[section]` headers and their `name = value` entries from a Cargo manifest. */
function cargoSections(source) {
  const sections = new Map();
  let current = null;
  for (const line of source.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const header = /^\[([^\]]+)\]$/.exec(trimmed);
    if (header !== null) {
      current = { header: header[1], dependencies: new Map() };
      sections.set(current.header, current);
      continue;
    }
    if (current === null) continue;
    const entry = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed);
    if (entry !== null) current.dependencies.set(entry[1], entry[2].trim());
  }
  return sections;
}

/**
 * Dependencies declared under a target section whose predicate names only
 * mobile operating systems. A negated predicate (`not(any(...))`) is the
 * desktop complement and is skipped.
 */
function mobileOnlyDependencies(sections) {
  const mobile = new Map();
  for (const section of sections.values()) {
    if (!section.header.startsWith('target.')) continue;
    if (/\bnot\s*\(/.test(section.header)) continue;
    const operatingSystems = [...section.header.matchAll(/target_os\s*=\s*"([a-z]+)"/g)].map(
      (match) => match[1],
    );
    if (
      operatingSystems.length === 0 ||
      !operatingSystems.every((operatingSystem) => operatingSystem === 'android' || operatingSystem === 'ios')
    ) {
      continue;
    }
    for (const name of section.dependencies.keys()) mobile.set(name, section.header);
  }
  return mobile;
}

function assertNoUnconditionalMobileDependencies(sections) {
  const unconditional = sections.get('dependencies')?.dependencies ?? new Map();
  assert.equal(
    unconditional.has(MOBILE_ONLY_DEPENDENCY),
    false,
    `Cargo.toml: mobile-only dependency '${MOBILE_ONLY_DEPENDENCY}' must not be declared in [dependencies]; it belongs under its mobile target section so desktop builds do not pull Android support`,
  );
  const mobile = mobileOnlyDependencies(sections);
  assert.notEqual(
    mobile.get(MOBILE_ONLY_DEPENDENCY),
    undefined,
    `Cargo.toml: '${MOBILE_ONLY_DEPENDENCY}' must be declared under a mobile-only target section (cfg(target_os = "android"))`,
  );
  for (const [name, header] of mobile) {
    assert.equal(
      unconditional.has(name),
      false,
      `Cargo.toml: mobile-only dependency '${name}' declared under ${header} must not also be unconditional in [dependencies]`,
    );
  }
}

test('iOS plist declares exactly one minima URL scheme', () => {
  const raw = readText('Info.ios.plist', IOS_PLIST);
  assertSingleMinima('Info.ios.plist', raw);
  const plist = pythonJson(PLIST_DUMP, IOS_PLIST);
  assert.ok(Array.isArray(plist.CFBundleURLTypes), 'Info.ios.plist: CFBundleURLTypes must be an array');
  assert.equal(
    plist.CFBundleURLTypes.length,
    1,
    `Info.ios.plist: expected exactly one CFBundleURLTypes entry, found ${plist.CFBundleURLTypes.length}; a second entry registers a second callback scheme`,
  );
  assert.deepEqual(
    plist.CFBundleURLTypes[0].CFBundleURLSchemes,
    ['minima'],
    'Info.ios.plist: CFBundleURLSchemes must be exactly ["minima"]',
  );
});

test('iOS plist declares the languages of the interface', () => {
  assert.deepEqual(pythonJson(PLIST_DUMP, IOS_PLIST).CFBundleLocalizations, ['en', 'it']);
});

// The declaration is the owner's, made to Apple: it holds only while the app uses
// the encryption of iOS alone. The ciphers of zip.js are left out by
// zip-without-encryption.mjs, and store-release.yml checks the whole crate tree.
test('iOS declares no encryption of its own and takes TLS from the system', () => {
  assert.equal(pythonJson(PLIST_DUMP, IOS_PLIST).ITSAppUsesNonExemptEncryption, false);
  const sections = cargoSections(readText('Cargo.toml', CARGO_MANIFEST));
  assert.equal(sections.get('dependencies').dependencies.has('reqwest'), false);
  const ios = sections.get(`target.'cfg(target_os = "ios")'.dependencies`).dependencies.get('reqwest');
  assert.match(ios, /default-features = false, features = \["native-tls"\]/);
});

test('Android fragment declares one VIEW/BROWSABLE intent filter for the two minima hosts', () => {
  const raw = readText('mobile/android-intent-filter.xml', ANDROID_FRAGMENT);
  const fragment = pythonJson(XML_DUMP, ANDROID_FRAGMENT);
  assert.equal(
    countTag(fragment, 'intent-filter'),
    1,
    'mobile/android-intent-filter.xml: expected exactly one intent-filter; a second filter registers a second callback target',
  );
  const actions = fragment.children.filter((child) => child.tag === 'action');
  const categories = fragment.children.filter((child) => child.tag === 'category');
  const data = fragment.children.filter((child) => child.tag === 'data');
  assert.equal(actions.length, 1, 'mobile/android-intent-filter.xml: expected exactly one action');
  assert.equal(actions[0].attributes.name, 'android.intent.action.VIEW');
  assert.deepEqual(
    categories.map((category) => category.attributes.name).sort(),
    ['android.intent.category.BROWSABLE', 'android.intent.category.DEFAULT'],
    'mobile/android-intent-filter.xml: expected BROWSABLE + DEFAULT categories only',
  );
  assert.deepEqual(
    data.map((element) => element.attributes),
    [{ scheme: 'minima', host: 'oauth' }, { scheme: 'minima', host: 'highlight' }],
    'mobile/android-intent-filter.xml: each data element must constrain the host; a scheme-only filter captures every minima:// link',
  );
});

test('tauri.conf.json keeps bundling disabled and registers no desktop deep-link scheme', () => {
  const raw = readText('tauri.conf.json', TAURI_CONFIG);
  const config = JSON.parse(raw);
  assertBundleInactive('tauri.conf.json', config);
  assertNoDesktopDeepLink('tauri.conf.json', config, raw);
});

// Flathub derives the id from the GitHub account, with an underscore for its
// hyphen. The Tauri CLI refuses an underscore in `identifier`, and the stores
// can no longer change theirs, so the two ids differ.
test('the Flatpak has the Flathub id while the identifier stays the store one', () => {
  const manifest = readText('Flatpak manifest', FLATPAK_MANIFEST);
  assert.equal(manifest.match(/^id: (\S+)$/m)?.[1], 'io.github.paolo_santucci.minima');
  assert.equal(readJson('tauri.conf.json', TAURI_CONFIG).identifier, 'io.github.paolosantucci.minima');
});

// The name on the session bus hands an opened link to the running application;
// a sandbox may own only names under its own id.
test('the running application is found under the Flatpak id', () => {
  const manifest = readText('Flatpak manifest', FLATPAK_MANIFEST);
  const source = readText('src-tauri/src/lib.rs', LIB_RS);
  const name = source.match(/const FLATPAK_ID: &str = "([^"]+)";/)?.[1];
  assert.equal(name, manifest.match(/^id: (\S+)$/m)?.[1]);
  assert.match(source, /\.dbus_id\(FLATPAK_ID\)/);
});

test('the capability targets a window the app defines', () => {
  const capability = readJson('capabilities/default.json', CAPABILITY);
  const config = readJson('tauri.conf.json', TAURI_CONFIG);
  const labels = (config.app?.windows ?? [])
    .map((window) => window.label)
    .filter((label) => typeof label === 'string');
  assert.deepEqual(capability.windows, ['main']);
  assert.ok(
    labels.includes('main'),
    'tauri.conf.json: the capability targets the "main" window, which the app must define',
  );
});

test('no parsed configuration declares a Dropbox client secret', () => {
  for (const [label, file] of [
    ['tauri.conf.json', TAURI_CONFIG],
    ['Info.ios.plist', IOS_PLIST],
    ['mobile/android-intent-filter.xml', ANDROID_FRAGMENT],
    ['Cargo.toml', CARGO_MANIFEST],
    ['capabilities/default.json', CAPABILITY],
  ]) {
    assertNoClientSecret(label, readText(label, file));
  }
});

test('the handler list exposes no secret-bearing command to the WebView', () => {
  const names = handlerNames(readText('src-tauri/src/lib.rs', LIB_RS));
  assert.ok(names.length > 0, 'src-tauri/src/lib.rs: generate_handler! list is empty');
  assertNoSecretCommand(names);
});

test('Cargo.toml keeps mobile-only dependencies target-scoped', () => {
  assertNoUnconditionalMobileDependencies(cargoSections(readText('Cargo.toml', CARGO_MANIFEST)));
});

test('drift: a duplicated minima scheme fails naming the platform file', () => {
  const raw = `${readText('Info.ios.plist', IOS_PLIST)}
<key>CFBundleURLSchemes</key>
<string>minima</string>
`;
  assert.throws(
    () => assertSingleMinima('Info.ios.plist', raw),
    /Info\.ios\.plist: expected exactly one 'minima' scheme occurrence, found 2/,
  );
});

test('drift: bundle.active=true fails naming tauri.conf.json', () => {
  const config = JSON.parse(readText('tauri.conf.json', TAURI_CONFIG));
  const drifted = { ...config, bundle: { ...config.bundle, active: true } };
  assert.throws(
    () => assertBundleInactive('tauri.conf.json', drifted),
    /tauri\.conf\.json: bundle\.active must stay false/,
  );
});

test('drift: a secret-bearing command name fails naming the command', () => {
  assert.throws(
    () => assertNoSecretCommand(['read_sync_settings', 'write_auth_token']),
    /must not expose a secret-bearing command \(write_auth_token\)/,
  );
});

test('drift: a client secret field fails naming the file', () => {
  assert.throws(
    () => assertNoClientSecret('fixture.json', '{"clientSecret":"abc"}'),
    /fixture\.json: must not declare a client secret \(clientSecret\)/,
  );
});

test('drift: an unconditional mobile-only dependency fails naming it', () => {
  const drifted = cargoSections(`[dependencies]
android-native-keyring-store = "2"
`);
  assert.throws(
    () => assertNoUnconditionalMobileDependencies(drifted),
    /mobile-only dependency 'android-native-keyring-store' must not be declared in \[dependencies\]/,
  );
});

// FR-26 regression guard: the current CSP, capability and frame-sandbox state.
// This records the present design; it does not close NFR-02 and does not fix
// the same-origin frame gap (OQ-09) that 'allow-same-origin allow-scripts' keeps.
const FOLIATE_FRAME_FILES = [
  path.join(ROOT, 'vendor', 'foliate-js', 'paginator.js'),
  path.join(ROOT, 'vendor', 'foliate-js', 'fixed-layout.js'),
];

function frameSources() {
  return FOLIATE_FRAME_FILES.map((file) => ({
    file: path.relative(ROOT, file),
    text: readText('vendored foliate', file),
  }));
}

test('real tauri.conf.json: CSP directives equal the recorded expected set', () => {
  const config = readJson('tauri.conf.json', TAURI_CONFIG);
  assert.deepEqual(checkCsp(config.app.security.csp), []);
  assert.equal(Object.keys(EXPECTED_CSP).length, 11);
});

test('real tree: build.rs, handler list, capability, permission files and frontend agree', () => {
  assert.deepEqual(checkCommandAllowlist(readCommandAllowlist(ROOT)), []);
});

// The object transfer and cancel commands are reached through a local
// wrapper in remote-library.ts, so the frontend scan above cannot see them.
test('real tree: the object transfer and cancel commands are registered', () => {
  const { commands } = readCommandAllowlist(ROOT);
  const missing = [
    'download_remote_object',
    'cancel_remote_download',
  ].filter((name) => !commands.includes(name));
  assert.deepEqual(missing, [], `build.rs COMMANDS: missing ${missing.join(', ')}`);
});

test('vendored foliate frame sandbox strings equal the recorded set', () => {
  assert.deepEqual(checkFrameSandboxes(frameSources()), []);
  assert.equal(EXPECTED_FRAME_SANDBOX, 'allow-same-origin allow-scripts');
});

test('weakened CSP fixtures fail', () => {
  const real = readJson('tauri.conf.json', TAURI_CONFIG).app.security.csp;
  const unsafeEval = real.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'");
  const wildcard = real.replace("connect-src 'self'", "connect-src * 'self'");
  const missing = real.replace("; object-src 'none'", '');
  for (const weakened of [unsafeEval, wildcard, missing]) {
    assert.notEqual(weakened, real);
    assert.notDeepEqual(checkCsp(weakened), []);
  }
  assert.match(checkCsp(unsafeEval).join('\n'), /script-src/);
  assert.match(checkCsp(wildcard).join('\n'), /connect-src/);
});

test('weakened capability fixtures fail', () => {
  const commands = ['a_b', 'c_d'];
  const good = expectedCapability(commands);
  assert.deepEqual(checkCapability(good, commands), []);
  for (const weakened of [
    { ...good, identifier: 'other' },
    { ...good, permissions: [...good.permissions, 'fs:default'] },
    { ...good, permissions: [...good.permissions, 'allow-a-b'] },
    { ...good, windows: ['main', 'other'] },
    { ...good, windows: ['*'] },
  ]) {
    assert.notDeepEqual(checkCapability(weakened, commands), []);
  }
});

test('weakened frame sandbox fixtures fail', () => {
  const sources = frameSources();
  const removed = sources.map((s) => ({
    ...s,
    text: s.text.replace(" allow-scripts'", "'"),
  }));
  const dropped = sources.map((s) => ({
    ...s,
    text: s.text.replace(/.*setAttribute\('sandbox'.*\n/, ''),
  }));
  assert.notDeepEqual(checkFrameSandboxes(removed), []);
  assert.notDeepEqual(checkFrameSandboxes(dropped), []);
});

// NFR-02 command allowlist drift fixtures. Each builds a minimal temp tree with
// two commands, breaks exactly one rule and expects a problem naming the item.
function fixtureTree() {
  return {
    'src-tauri/build.rs':
      'const COMMANDS: &[&str] = &[\n    "a_b",\n    "c_d",\n];\n' +
      'fn main() {\n    tauri_build::try_build(tauri_build::Attributes::new()\n' +
      '        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)));\n}\n',
    'src-tauri/src/lib.rs':
      'fn run() { tauri::generate_handler![\n  a_b,\n  c_d\n]; }\n#[cfg(test)]\nmod tests {}\n',
    'src-tauri/capabilities/default.json': JSON.stringify({
      identifier: 'default',
      windows: ['main'],
      permissions: ['core:default', 'allow-a-b', 'allow-c-d'],
    }),
    'src-tauri/permissions/autogenerated/a_b.toml': '',
    'src-tauri/permissions/autogenerated/c_d.toml': '',
    'src/lib/native.ts': "await invoke<Array<string> | null>(\n  'a_b', { id });\n",
    'src/lib/native.test.ts': "invoke('test_only_command');\n",
    'src/lib/sync/provider-session.ts': "invokeSettings('c_d', decode);\n",
    'src/lib/sync/native-repository.ts': "outcomeCommand('a_b', encode, input);\n",
  };
}

function allowlistProblems(t, tree) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minima-allowlist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relative, text] of Object.entries(tree)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), text);
  }
  return checkCommandAllowlist(readCommandAllowlist(root)).join('\n');
}

const replaceIn = (file, from, to) => (tree) => {
  assert.ok(tree[file].includes(from), `fixture ${file} does not contain ${from}`);
  tree[file] = tree[file].replace(from, to);
};
const editCapability = (change) => (tree) => {
  const file = 'src-tauri/capabilities/default.json';
  const capability = JSON.parse(tree[file]);
  change(capability);
  tree[file] = JSON.stringify(capability);
};
const BUILD = 'src-tauri/build.rs';
const LIB = 'src-tauri/src/lib.rs';
const TOML = 'src-tauri/permissions/autogenerated';

test('a consistent two-command tree passes the allowlist checker', (t) => {
  assert.equal(allowlistProblems(t, fixtureTree()), '');
});

for (const [name, mutate, expected] of [
  ['build.rs command without handler', replaceIn(LIB, ',\n  c_d', ''), /generate_handler!: missing c_d/],
  ['handler without build.rs entry', replaceIn(LIB, 'c_d', 'c_d,\n  e_f'), /COMMANDS: missing e_f/],
  ['handler registered twice', replaceIn(LIB, 'c_d', 'c_d,\n  c_d'), /generate_handler.*c_d.*twice/],
  ['command listed twice', replaceIn(BUILD, '"c_d",', '"c_d", "c_d",'), /COMMANDS.*c_d.*twice/],
  ...[
    ['another list passed to AppManifest::commands', '.commands(COMMANDS)', '.commands(&["a_b"])'],
    ['no AppManifest attached to the build', '.app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))', ''],
    ['the AppManifest call commented out', '        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))', '        // .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))\n'],
  ].map(([name, from, to]) => [
    name,
    replaceIn(BUILD, from, to),
    /build\.rs: COMMANDS is not passed to AppManifest::commands/,
  ]),
  ['COMMANDS array missing', replaceIn(BUILD, 'COMMANDS', 'OTHER'), /COMMANDS.*not found/],
  [
    'handler without allow-* grant',
    editCapability((c) => c.permissions.pop()),
    /missing.*allow-c-d/,
  ],
  [
    'allow-* grant without handler',
    editCapability((c) => c.permissions.push('allow-e-f')),
    /unexpected.*allow-e-f/,
  ],
  ['deny-* present', editCapability((c) => c.permissions.push('deny-a-b')), /deny-a-b/],
  [
    'core:default missing',
    editCapability((c) => c.permissions.shift()),
    /core:default.*first/,
  ],
  [
    'core:default not first',
    editCapability((c) => c.permissions.reverse()),
    /core:default.*first/,
  ],
  ['windows other than main', editCapability((c) => c.windows.push('reader')), /windows.*reader/],
  ['platforms key present', editCapability((c) => (c.platforms = ['linux'])), /platforms/],
  [
    'stale toml for a removed command',
    (tree) => (tree[`${TOML}/old_command.toml`] = ''),
    /stale.*old_command\.toml/,
  ],
  ['missing toml', (tree) => delete tree[`${TOML}/c_d.toml`], /missing.*c_d\.toml/],
  [
    'literal invoke of an unlisted command',
    (tree) => (tree['src/lib/native.ts'] += 'invoke("x_y");\n'),
    /src\/lib\/native\.ts.*x_y/,
  ],
  [
    'literal invoke in a Svelte component',
    (tree) => (tree['src/App.svelte'] = "<script>invoke('word');</script>\n"),
    /src\/App\.svelte.*word/,
  ],
  [
    'provider-session command string',
    replaceIn('src/lib/sync/provider-session.ts', 'c_d', 'x_y'),
    /provider-session\.ts.*x_y/,
  ],
  [
    'native-repository command string',
    replaceIn('src/lib/sync/native-repository.ts', 'a_b', 'x_y'),
    /native-repository\.ts.*x_y/,
  ],
  ...[
    'migrate_reading_state',
    'import_publication',
    'read_reading_state',
    'write_reading_state',
  ].map((command) => [
    `COMMANDS containing ${command}`,
    replaceIn(BUILD, '"c_d",', `"c_d", "${command}",`),
    new RegExp(`removed command ${command}`),
  ]),
]) {
  test(`drift: ${name} fails naming it`, (t) => {
    const tree = fixtureTree();
    mutate(tree);
    assert.match(allowlistProblems(t, tree), expected);
  });
}
