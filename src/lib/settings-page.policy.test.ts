/* SPDX-License-Identifier: MPL-2.0 */
// Source-policy checks for the Settings page structure (spec sp-20261223 section 7.1). The harness has no DOM,
// so each rule is a pure checker over source text, proven by a one-line fixture and then run on the real tree.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETTINGS_CATALOG } from './strings';

const ROOT = join(__dirname, '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

type Checker = (source: string) => string[];

const forbid = (label: string, pattern: RegExp): Checker => (source) =>
  pattern.test(source) ? [label] : [];

/** The body of `function name(...) {...}`, found by brace matching; empty when the function is absent. */
const functionBody = (source: string, name: string): string => {
  const start = source.search(new RegExp(`function\\s+${name}\\s*\\(`));
  const open = start < 0 ? -1 : source.indexOf('{', start);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}' && (depth -= 1) === 0) return source.slice(open, i + 1);
  }
  return '';
};
/** goBack must walk the explicit layer state, not the DOM order of open dialogs (assessment finding 1). */
const checkGoBackDoesNotQueryDialogs: Checker = (source) =>
  /dialog\[open\]/.test(functionBody(source, 'goBack')) ? ['dialog[open] query in goBack'] : [];
const checkNoSvelteWindow = forbid('svelte:window', /svelte:window/);
const checkNoOpenToggleExport = forbid('open/toggle export', /export\s+(?:async\s+)?(?:function|const|let)\s+(?:open|toggle)\b/);
const checkNoSettingsRead = forbid('syncSettings.read(', /syncSettings\.read\(/);
const checkNoCanonGap = forbid('CANON GAP', /CANON GAP/);

/** Lines as an editor counts them: a trailing newline does not start a new line. */
const lineCount = (source: string): number => source.replace(/\n$/, '').split('\n').length;
const MAX_SYNC_SETTINGS_LINES = 350;
const checkLineBudget: Checker = (source) =>
  lineCount(source) > MAX_SYNC_SETTINGS_LINES ? [`more than ${MAX_SYNC_SETTINGS_LINES} lines`] : [];

/** The SyncStatus prop list lives in one snippet; a second element would be a copied prop list. */
const checkSyncStatusWrittenOnce: Checker = (source) =>
  (source.match(/<SyncStatus\b/g) ?? []).length > 1 ? ['SyncStatus element written more than once'] : [];

/** Quoted or text-node occurrences of the plain catalog strings; function-valued keys have no literal. */
const MIN_LITERAL_LENGTH = 8;
const catalogLiterals = (): string[] =>
  Object.values(SETTINGS_CATALOG).flatMap((catalog) =>
    Object.values(catalog).filter((v): v is string => typeof v === 'string' && v.length >= MIN_LITERAL_LENGTH));
const stripComments = (source: string): string =>
  source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
const checkNoCatalogLiteral = (literals: readonly string[]): Checker => (raw) => {
  const source = stripComments(raw);
  return literals.filter((text) => [`'${text}'`, `"${text}"`, `\`${text}\``, `>${text}<`].some((form) => source.includes(form)))
    .map((text) => `catalog literal: ${text}`);
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    return statSync(join(ROOT, path)).isDirectory() ? sourceFiles(path) : [path];
  });

/** Call sites of syncSettings.read( outside provider-session.ts and tests. */
const readCallSites = (files: Record<string, string>): string[] =>
  Object.entries(files)
    .filter(([path]) => !/provider-session\.ts$/.test(path) && !/\.test\.ts$/.test(path))
    .flatMap(([path, source]) => (source.match(/syncSettings\.read\(/g) ?? []).map(() => path));

describe('settings page source policy: checkers fail on a one-line fixture', () => {
  it.each([
    ['dialog[open] query', checkGoBackDoesNotQueryDialogs, "function goBack() { document.querySelector('dialog[open]'); }"],
    ['dialog[open] query behind a comment', checkGoBackDoesNotQueryDialogs, "function goBack() { /* x */ if (a) { b(); } document.querySelector('dialog[open]'); }"],
    ['svelte:window', checkNoSvelteWindow, '<svelte:window onkeydown={f} />'],
    ['open export', checkNoOpenToggleExport, 'export function open() {}'],
    ['toggle export', checkNoOpenToggleExport, 'export const toggle = () => {};'],
    ['syncSettings.read(', checkNoSettingsRead, 'await syncSettings.read();'],
    ['CANON GAP', checkNoCanonGap, '<!-- CANON GAP: x -->'],
    ['line budget', checkLineBudget, 'x\n'.repeat(MAX_SYNC_SETTINGS_LINES + 1)],
    ['SyncStatus copy', checkSyncStatusWrittenOnce, '<SyncStatus a={1} /><SyncStatus a={1} />'],
    ['catalog literal', checkNoCatalogLiteral(['Not connected']), "const t = 'Not connected';"],
    ['catalog text node', checkNoCatalogLiteral(['Not connected']), '<p>Not connected</p>'],
  ])('%s', (_label, checker, fixture) => {
    expect(checker(fixture)).not.toEqual([]);
  });

  it('accepts clean fixtures at the boundaries', () => {
    expect(checkLineBudget('x\n'.repeat(MAX_SYNC_SETTINGS_LINES))).toEqual([]);
    expect(checkSyncStatusWrittenOnce('<SyncStatus a={1} />')).toEqual([]);
    expect(checkNoOpenToggleExport('export function escapeInner() {}')).toEqual([]);
    expect(checkNoCatalogLiteral(['Not connected'])('const t = strings.none;')).toEqual([]);
    expect(checkNoCatalogLiteral(['Not connected'])('/** `Not connected` */ <!-- "Not connected" -->')).toEqual([]);
    expect(checkGoBackDoesNotQueryDialogs("function other() { q('dialog[open]'); } function goBack() { x(); }")).toEqual([]);
  });

  it('counts a syncSettings.read( call site outside the allowed files', () => {
    expect(readCallSites({ 'src/A.svelte': 'syncSettings.read()', 'src/B.svelte': 'syncSettings.read()' })).toHaveLength(2);
    expect(readCallSites({
      'src/lib/sync/provider-session.ts': 'syncSettings.read()',
      'src/lib/sync/x.test.ts': 'syncSettings.read()',
    })).toEqual([]);
  });
});

describe('settings page source policy: real tree', () => {
  it('App.svelte has no dialog[open] query', () => {
    expect(checkGoBackDoesNotQueryDialogs(read('src/App.svelte'))).toEqual([]);
  });

  it('SyncSettings hides the Dropbox app key field when a build key is configured', () => {
    expect(read('src/SyncSettings.svelte')).toMatch(
      /\{#if !BUILT_IN_DROPBOX_APP_KEY\}\s*<label for="sync-app-key">Dropbox app key<\/label>\s*<input id="sync-app-key"/,
    );
  });

  it('SyncSettings.svelte has no svelte:window, open/toggle export, settings read or CANON GAP, and fits the budget', () => {
    const source = read('src/SyncSettings.svelte');
    expect([
      ...checkNoSvelteWindow(source), ...checkNoOpenToggleExport(source), ...checkNoSettingsRead(source),
      ...checkNoCanonGap(source), ...checkLineBudget(source),
    ]).toEqual([]);
  });

  it('syncSettings.read( has exactly one call site, in App.svelte', () => {
    const files = Object.fromEntries(
      sourceFiles('src').filter((p) => /\.(ts|svelte)$/.test(p)).map((p) => [p, read(p)]));
    expect(readCallSites(files)).toEqual([join('src', 'App.svelte')]);
  });

  it('the SyncStatus prop list is written once in App.svelte and nowhere else', () => {
    expect(checkSyncStatusWrittenOnce(read('src/App.svelte'))).toEqual([]);
    const others = sourceFiles('src').filter((p) => /\.svelte$/.test(p) && !p.endsWith('App.svelte') && !p.endsWith('SyncStatus.svelte'));
    expect(others.filter((p) => /<SyncStatus\b/.test(read(p)))).toEqual([]);
  });

  it('SettingsPage and SyncSettings hold no literal of the settings catalog', () => {
    const check = checkNoCatalogLiteral(catalogLiterals());
    expect(check(read('src/SettingsPage.svelte'))).toEqual([]);
    expect(check(read('src/SyncSettings.svelte'))).toEqual([]);
  });

  it('SyncSettings, SyncStatus and RemoteCatalog carry no CANON GAP', () => {
    for (const file of ['SyncSettings', 'SyncStatus', 'RemoteCatalog']) {
      expect(checkNoCanonGap(read(`src/${file}.svelte`)), file).toEqual([]);
    }
  });
});
