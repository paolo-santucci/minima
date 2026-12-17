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
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXPECTED_CAPABILITY,
  EXPECTED_CSP,
  EXPECTED_FRAME_SANDBOX,
  checkCapability,
  checkCsp,
  checkFrameSandboxes,
} from './native-config-checker.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SRC_TAURI = path.join(ROOT, 'src-tauri');
const TAURI_CONFIG = path.join(SRC_TAURI, 'tauri.conf.json');
const IOS_PLIST = path.join(SRC_TAURI, 'Info.ios.plist');
const ANDROID_FRAGMENT = path.join(SRC_TAURI, 'mobile', 'android-intent-filter.xml');
const CARGO_MANIFEST = path.join(SRC_TAURI, 'Cargo.toml');
const CAPABILITY = path.join(SRC_TAURI, 'capabilities', 'default.json');
const APP_PERMISSIONS = path.join(SRC_TAURI, 'permissions');
const LIB_RS = path.join(SRC_TAURI, 'src', 'lib.rs');

// `tauri-plugin-deep-link` is valid only behind the mobile target predicate;
// declaring it unconditionally would drag Android/iOS support into desktop
// builds and register a scheme desktop builds must not have.
const MOBILE_ONLY_DEPENDENCY = 'tauri-plugin-deep-link';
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

/** The capability must grant core:default to `main` and nothing else. */
function assertCapabilityScope(capability) {
  assert.equal(
    capability.identifier,
    'default',
    'capabilities/default.json: identifier must stay "default"',
  );
  assert.deepEqual(
    capability.windows,
    ['main'],
    `capabilities/default.json: windows must be exactly ["main"], found ${JSON.stringify(
      capability.windows,
    )}; a capability scoped to another window (or unscoped) widens the ACL`,
  );
  assert.deepEqual(
    capability.permissions,
    ['core:default'],
    `capabilities/default.json: permissions must be exactly ["core:default"], found ${JSON.stringify(
      capability.permissions,
    )}; adding an app command permission would flip has_app_acl`,
  );
}

function assertNoAppPermissionsManifest() {
  assert.equal(
    existsSync(APP_PERMISSIONS),
    false,
    'src-tauri/permissions/ must not exist; an app-level permission manifest flips has_app_acl and would require granting every existing command at once',
  );
}

/** Production half of `lib.rs`, cut at the test module so test literals cannot self-inflate scans. */
function productionSource(source) {
  const marker = /\n#\[cfg\(test\)\]\nmod tests\b/.exec(source);
  assert.notEqual(
    marker,
    null,
    'src-tauri/src/lib.rs: cannot isolate production code (missing #[cfg(test)] mod tests marker)',
  );
  return source.slice(0, marker.index);
}

/** Command names registered by the single production `generate_handler!` invocation. */
function handlerNames(source) {
  const production = productionSource(source);
  const matches = [...production.matchAll(/tauri::generate_handler!\[/g)];
  assert.equal(
    matches.length,
    1,
    `src-tauri/src/lib.rs: expected exactly one generate_handler! in production code, found ${matches.length}`,
  );
  const start = matches[0].index + matches[0][0].length;
  const end = production.indexOf(']', start);
  assert.notEqual(end, -1, 'src-tauri/src/lib.rs: generate_handler! list is not closed');
  return production
    .slice(start, end)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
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
    `Cargo.toml: mobile-only dependency '${MOBILE_ONLY_DEPENDENCY}' must not be declared in [dependencies]; it belongs under the mobile target section so desktop builds do not pull Android/iOS support`,
  );
  const mobile = mobileOnlyDependencies(sections);
  assert.notEqual(
    mobile.get(MOBILE_ONLY_DEPENDENCY),
    undefined,
    `Cargo.toml: '${MOBILE_ONLY_DEPENDENCY}' must be declared under a mobile-only target section (cfg(any(target_os = "android", target_os = "ios")))`,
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

test('Android fragment declares exactly one minima VIEW/BROWSABLE intent filter', () => {
  const raw = readText('mobile/android-intent-filter.xml', ANDROID_FRAGMENT);
  assertSingleMinima('mobile/android-intent-filter.xml', raw);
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
  assert.equal(data.length, 1, 'mobile/android-intent-filter.xml: expected exactly one data element');
  assert.equal(data[0].attributes.scheme, 'minima');
  assert.equal(
    data[0].attributes.host,
    'oauth',
    'mobile/android-intent-filter.xml: the data element must constrain the host to "oauth" (minima://oauth); a scheme-only filter captures every minima:// link',
  );
});

test('tauri.conf.json keeps bundling disabled and registers no desktop deep-link scheme', () => {
  const raw = readText('tauri.conf.json', TAURI_CONFIG);
  const config = JSON.parse(raw);
  assertBundleInactive('tauri.conf.json', config);
  assertNoDesktopDeepLink('tauri.conf.json', config, raw);
});

test('capabilities/default.json scopes core:default to the main window', () => {
  const capability = readJson('capabilities/default.json', CAPABILITY);
  assertCapabilityScope(capability);
  const config = readJson('tauri.conf.json', TAURI_CONFIG);
  const labels = (config.app?.windows ?? [])
    .map((window) => window.label)
    .filter((label) => typeof label === 'string');
  assert.ok(
    labels.includes('main'),
    'tauri.conf.json: the capability targets the "main" window, which the app must define',
  );
});

test('no app-level permissions manifest flips has_app_acl', () => {
  assertNoAppPermissionsManifest();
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

test('drift: a capability for another window or without core:default fails naming the field', () => {
  assert.throws(
    () => assertCapabilityScope({ identifier: 'default', windows: ['reader'], permissions: ['core:default'] }),
    /capabilities\/default\.json: windows must be exactly \["main"\]/,
  );
  assert.throws(
    () => assertCapabilityScope({ identifier: 'default', windows: ['main'], permissions: [] }),
    /capabilities\/default\.json: permissions must be exactly \["core:default"\]/,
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
tauri-plugin-deep-link = "2"
`);
  assert.throws(
    () => assertNoUnconditionalMobileDependencies(drifted),
    /mobile-only dependency 'tauri-plugin-deep-link' must not be declared in \[dependencies\]/,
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

test('capabilities/default.json: core:default for window main only', () => {
  const capability = readJson('capability', CAPABILITY);
  assert.deepEqual(checkCapability(capability), []);
  assert.deepEqual(EXPECTED_CAPABILITY.permissions, ['core:default']);
  assert.deepEqual(EXPECTED_CAPABILITY.windows, ['main']);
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
  const real = readJson('capability', CAPABILITY);
  assert.notDeepEqual(
    checkCapability({ ...real, permissions: [...real.permissions, 'fs:default'] }),
    [],
  );
  assert.notDeepEqual(checkCapability({ ...real, windows: ['main', 'other'] }), []);
  assert.notDeepEqual(checkCapability({ ...real, windows: ['*'] }), []);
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
