/* SPDX-License-Identifier: MPL-2.0 */
//
// Checker for the recorded native trust-boundary baseline (FR-26): the CSP
// directive set, the `default` capability, the sandbox attribute of the vendored
// foliate frames and the app command allowlist (NFR-02). It records the CURRENT design as a regression guard.
// It does not close NFR-02 and does not fix the same-origin frame design gap
// (OQ-09): 'allow-same-origin allow-scripts' is the recorded state, not an
// endorsement. Each check returns a list of human-readable problems; an empty
// list means the input matches the baseline. Only the read functions touch disk.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Directive name to the exact ordered source list currently shipped. */
export const EXPECTED_CSP = Object.freeze({
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'", 'blob:'],
  'img-src': ["'self'", 'blob:', 'data:'],
  'font-src': ["'self'", 'blob:', 'data:'],
  'frame-src': ['blob:'],
  'media-src': ['blob:', 'data:'],
  'connect-src': ["'self'", 'ipc:', 'http://ipc.localhost'],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
});

export const EXPECTED_FRAME_SANDBOX = 'allow-same-origin allow-scripts';

const SANDBOX_ASSIGNMENT = /setAttribute\(\s*'sandbox'\s*,\s*'([^']*)'\s*\)/g;

function parseCsp(csp) {
  const directives = new Map();
  const problems = [];
  for (const part of csp.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (!name) continue;
    if (directives.has(name)) problems.push(`CSP: duplicate directive ${name}`);
    directives.set(name, sources);
  }
  return { directives, problems };
}

/** Compare a CSP string with the recorded directive set, exactly and in order. */
export function checkCsp(csp) {
  const { directives, problems } = parseCsp(csp);
  for (const [name, expected] of Object.entries(EXPECTED_CSP)) {
    const actual = directives.get(name);
    if (!actual) {
      problems.push(`CSP: directive ${name} is missing`);
    } else if (actual.join(' ') !== expected.join(' ')) {
      problems.push(`CSP: ${name} is "${actual.join(' ')}", expected "${expected.join(' ')}"`);
    }
  }
  for (const name of directives.keys()) {
    if (!(name in EXPECTED_CSP)) problems.push(`CSP: unexpected directive ${name}`);
  }
  return problems;
}

const allowIdentifier = (command) => `allow-${command.replaceAll('_', '-')}`;

/** The `default` capability: `core:default`, then one `allow-*` per command, window `main`. */
export function expectedCapability(commands) {
  return {
    identifier: 'default',
    windows: ['main'],
    permissions: ['core:default', ...commands.map(allowIdentifier)],
  };
}

/** Compare the capability with the one derived from the command list. */
export function checkCapability(capability, commands) {
  const expected = expectedCapability(commands);
  const problems = [];
  if (capability.identifier !== expected.identifier) {
    problems.push(`capability: identifier is ${JSON.stringify(capability.identifier)}`);
  }
  if (JSON.stringify(capability.windows) !== JSON.stringify(expected.windows)) {
    problems.push(`capability: windows is ${JSON.stringify(capability.windows)}, expected ["main"]`);
  }
  if ('platforms' in capability) {
    problems.push('capability: the platforms key must be absent');
  }
  const permissions = capability.permissions ?? [];
  if (permissions[0] !== 'core:default') {
    problems.push('capability: core:default must be the first permission');
  }
  problems.push(...listProblems('capability permissions', permissions, expected.permissions));
  return problems;
}

/** Name every duplicated, missing and unexpected entry of `actual` against `expected`. */
function listProblems(label, actual, expected) {
  const duplicates = actual.filter((name, index) => actual.indexOf(name) !== index);
  return [
    ...duplicates.map((name) => `${label}: ${name} appears twice`),
    ...expected.filter((name) => !actual.includes(name)).map((name) => `${label}: missing ${name}`),
    ...actual.filter((name) => !expected.includes(name)).map((name) => `${label}: unexpected ${name}`),
  ];
}

/**
 * Commands that must never come back: the ones that fed the removed IndexedDB
 * migration, and the unleased whole-state read and write.
 */
const REMOVED_COMMANDS = [
  'migrate_reading_state',
  'import_publication',
  'read_reading_state',
  'write_reading_state',
];

const COMMANDS_LITERAL = /const\s+COMMANDS\s*:\s*&\[\s*&str\s*\]\s*=\s*&\[([^\]]*)\]\s*;/;
const INVOKE_LITERAL = /\binvoke\s*(?:<[^()]*>)?\(\s*(['"`])([^'"`]+)\1/g;
// These modules pass command names through local wrappers, so every quoted
// snake_case string in them is treated as a command name.
const INDIRECT_INVOKE_FILES = ['src/lib/sync/provider-session.ts', 'src/lib/sync/native-repository.ts'];
const COMMAND_STRING = /'([a-z0-9]+(?:_[a-z0-9]+)+)'/g;

/** The `COMMANDS` array of `build.rs`, or `null` when it cannot be found. */
function buildCommands(source) {
  const literal = COMMANDS_LITERAL.exec(source.replace(/\/\/.*$/gm, ''));
  return literal === null ? null : [...literal[1].matchAll(/"([^"]*)"/g)].map((match) => match[1]);
}

const MANIFEST_CALL =
  /\.app_manifest\(\s*(?:tauri_build::)?AppManifest::new\(\)\s*\.commands\(\s*COMMANDS\s*,?\s*\)/;

/** Whether `build.rs` hands `COMMANDS` to the AppManifest it attaches to the build. */
function passesCommandsToManifest(source) {
  return MANIFEST_CALL.test(source.replace(/\/\/.*$/gm, ''));
}

/** Production half of `lib.rs`, cut at the test module so test literals cannot self-inflate scans. */
function productionSource(source) {
  const marker = /\n#\[cfg\(test\)\]\nmod tests\b/.exec(source);
  if (marker === null) {
    throw new Error(
      'src-tauri/src/lib.rs: cannot isolate production code (missing #[cfg(test)] mod tests marker)',
    );
  }
  return source.slice(0, marker.index);
}

/** Command names registered by the single production `generate_handler!` invocation. */
export function handlerNames(source) {
  const production = productionSource(source);
  const matches = [...production.matchAll(/tauri::generate_handler!\[/g)];
  if (matches.length !== 1) {
    throw new Error(
      `src-tauri/src/lib.rs: expected exactly one generate_handler! in production code, found ${matches.length}`,
    );
  }
  const start = matches[0].index + matches[0][0].length;
  const end = production.indexOf(']', start);
  if (end === -1) throw new Error('src-tauri/src/lib.rs: generate_handler! list is not closed');
  return production
    .slice(start, end)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

/** Command names the production frontend under `src/` can invoke, with the naming file. */
function frontendInvocations(root) {
  return readdirSync(path.join(root, 'src'), { recursive: true })
    .map((entry) => path.posix.join('src', entry.split(path.sep).join('/')))
    .filter((file) => /\.(ts|svelte)$/.test(file) && !file.endsWith('.test.ts'))
    .sort()
    .flatMap((file) => {
      const text = readFileSync(path.join(root, file), 'utf8');
      const literals = [...text.matchAll(INVOKE_LITERAL)].map((match) => match[2]);
      const indirect = INDIRECT_INVOKE_FILES.includes(file)
        ? [...text.matchAll(COMMAND_STRING)].map((match) => match[1])
        : [];
      return [...literals, ...indirect].map((command) => ({ file, command }));
    });
}

/** Read the lists the allowlist contract compares from the tree at `root`. */
export function readCommandAllowlist(root) {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  const permissionDir = path.join(root, 'src-tauri/permissions/autogenerated');
  const build = read('src-tauri/build.rs');
  return {
    commands: buildCommands(build),
    manifestPassesCommands: passesCommandsToManifest(build),
    handlers: handlerNames(read('src-tauri/src/lib.rs')),
    capability: JSON.parse(read('src-tauri/capabilities/default.json')),
    permissionFiles: existsSync(permissionDir) ? readdirSync(permissionDir) : [],
    invocations: frontendInvocations(root),
  };
}

/**
 * `build.rs` `COMMANDS` is the single source: the handler list, the capability
 * grants and the generated permission files must equal it, and the frontend
 * may invoke nothing outside it.
 */
export function checkCommandAllowlist({
  commands,
  manifestPassesCommands,
  handlers,
  capability,
  permissionFiles,
  invocations,
}) {
  if (commands === null) return ['build.rs: COMMANDS array not found'];
  const problems = [
    ...listProblems('build.rs COMMANDS', commands, handlers),
    ...listProblems('lib.rs generate_handler!', handlers, commands),
    ...checkCapability(capability, commands),
  ];
  if (!manifestPassesCommands) {
    problems.push('build.rs: COMMANDS is not passed to AppManifest::commands');
  }
  const expectedFiles = commands.map((command) => `${command}.toml`);
  for (const file of expectedFiles.filter((name) => !permissionFiles.includes(name))) {
    problems.push(`permissions/autogenerated: missing ${file}`);
  }
  for (const file of permissionFiles.filter((name) => !expectedFiles.includes(name))) {
    problems.push(`permissions/autogenerated: stale ${file}`);
  }
  for (const { file, command } of invocations) {
    if (!commands.includes(command)) {
      problems.push(`${file}: invokes ${command}, which is not in build.rs COMMANDS`);
    }
  }
  for (const command of REMOVED_COMMANDS.filter((name) => commands.includes(name))) {
    problems.push(`build.rs COMMANDS: contains the removed command ${command}`);
  }
  return problems;
}

/**
 * Every vendored frame source must assign the recorded sandbox string, and
 * only that string. `sources` is a list of `{ file, text }`.
 */
export function checkFrameSandboxes(sources) {
  const problems = [];
  for (const { file, text } of sources) {
    const values = [...text.matchAll(SANDBOX_ASSIGNMENT)].map((match) => match[1]);
    if (values.length === 0) problems.push(`${file}: no sandbox attribute assignment found`);
    for (const value of values) {
      if (value !== EXPECTED_FRAME_SANDBOX) {
        problems.push(`${file}: sandbox is "${value}", expected "${EXPECTED_FRAME_SANDBOX}"`);
      }
    }
  }
  return problems;
}
