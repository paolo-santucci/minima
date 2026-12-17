/* SPDX-License-Identifier: MPL-2.0 */
//
// Pure checker for the recorded native trust-boundary baseline (FR-26): the
// CSP directive set, the `default` capability and the sandbox attribute of the
// vendored foliate frames. It records the CURRENT design as a regression guard.
// It does not close NFR-02 and does not fix the same-origin frame design gap
// (OQ-09): 'allow-same-origin allow-scripts' is the recorded state, not an
// endorsement. Each check returns a list of human-readable problems; an empty
// list means the input matches the baseline.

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

export const EXPECTED_CAPABILITY = Object.freeze({
  identifier: 'default',
  windows: Object.freeze(['main']),
  permissions: Object.freeze(['core:default']),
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

/** The `default` capability must stay core:default for the main window only. */
export function checkCapability(capability) {
  const problems = [];
  const same = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
  if (capability.identifier !== EXPECTED_CAPABILITY.identifier) {
    problems.push(`capability: identifier is ${JSON.stringify(capability.identifier)}`);
  }
  if (!same(capability.windows, EXPECTED_CAPABILITY.windows)) {
    problems.push(`capability: windows is ${JSON.stringify(capability.windows)}, expected ["main"]`);
  }
  if (!same(capability.permissions, EXPECTED_CAPABILITY.permissions)) {
    problems.push(
      `capability: permissions is ${JSON.stringify(capability.permissions)}, expected ["core:default"]`,
    );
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
