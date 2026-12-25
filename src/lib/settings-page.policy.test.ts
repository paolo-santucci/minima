/* SPDX-License-Identifier: MPL-2.0 */
// Source-policy checks for the Settings page structure (spec sp-20261223 section 7.1). The harness has no DOM,
// so each rule is a pure checker over source text, proven by a one-line fixture and then run on the real tree.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATALOG, SETTINGS_CATALOG } from './strings';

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

/** The shared sheet takes an optional subtitle, shows it under the title and describes the dialog with it. */
const checkSheetSubtitle: Checker = (source) => {
  const problems: string[] = [];
  if (!/subtitle\?:\s*string\s*\|\s*null/.test(source)) problems.push('no optional subtitle prop');
  if (!/aria-describedby=\{subtitle\s*\?[^}]*:\s*undefined\}/.test(source)) problems.push('the subtitle is not the only description');
  if (!/<p\b[^>]*id=\{subtitleId\}/.test(source)) problems.push('the subtitle is not the described element');
  const title = source.indexOf('{title}');
  const subtitle = source.indexOf('{subtitle}');
  if (title < 0 || subtitle < 0 || subtitle < title) problems.push('the subtitle is not rendered under the title');
  return problems;
};

/** The View sheet keeps its props and its call: the shared subtitle is optional and it does not pass one. */
const checkViewSheetUnchanged: Checker = (source) => {
  const problems: string[] = [];
  if (/\bsubtitle\b/.test(source)) problems.push('the View sheet gained a subtitle prop');
  if (!/<Sheet\b[^>]*title=\{strings\.view\}[^>]*closeLabel=\{strings\.close\}[^>]*\{\s*onclose\s*\}/.test(source)) {
    problems.push('the View sheet no longer opens the shared sheet with its title, its close label and its close');
  }
  return problems;
};

/** The confirmation names its title and its body, so the dialog is read as a whole. */
const checkConfirmLabelled: Checker = (source) => {
  const problems: string[] = [];
  if (!/aria-labelledby=\{[^}]+\}/.test(source)) problems.push('no aria-labelledby');
  if (!/aria-describedby=\{[^}]+\}/.test(source)) problems.push('no aria-describedby');
  return problems;
};

/** While the action is pending the dialog holds: Escape, the native cancel, the close and a repeat confirm do nothing. */
const checkConfirmPending: Checker = (source) => {
  const problems: string[] = [];
  if (!/pending\?:\s*boolean/.test(source)) problems.push('no optional pending prop');
  const keydown = functionBody(source, 'onkeydown');
  if (!/stopPropagation\(\)/.test(keydown)) problems.push('Escape does not stop propagation');
  if (!/preventDefault\(\)/.test(keydown)) problems.push('Escape is not prevented while pending');
  if (!/preventDefault\(\)/.test(functionBody(source, 'nativeCancel'))) problems.push('the native cancel is not prevented while pending');
  if (!/if\s*\(\s*pending\s*\)\s*return/.test(functionBody(source, 'cancel'))) problems.push('the close is not held while pending');
  if (!/if\s*\(\s*pending\s*\)\s*return/.test(functionBody(source, 'confirm'))) problems.push('a repeat confirm is not blocked while pending');
  return problems;
};

/** The destructive verb wears the danger colour; a plain confirmation does not (bible §6.7). */
const checkConfirmTone: Checker = (source) => {
  const problems: string[] = [];
  if (!/tone\?:\s*'danger'\s*\|\s*'primary'/.test(source)) problems.push('no optional tone prop');
  if (!/tone\s*=\s*'danger'/.test(source)) problems.push('the tone does not default to danger');
  if (!/class:confirm-destructive=\{tone\s*===\s*'danger'\}/.test(source)) problems.push('the danger colour is not bound to the tone');
  return problems;
};

/** Cancel comes first in the DOM and takes the focus; the confirming verb follows it. */
const checkConfirmOrder: Checker = (source) => {
  const cancel = source.indexOf('confirm-cancel');
  const confirm = source.indexOf('confirm-destructive');
  return cancel >= 0 && confirm > cancel ? [] : ['Cancel is not before the confirming button'];
};

/** The shared review dialog is a modal titled dialog whose dismissal happens exactly once. */
const checkReviewDialog: Checker = (source) => {
  const problems: string[] = [];
  if (!/<dialog\b/.test(source)) problems.push('no dialog element');
  if (!/showModal\(\)/.test(source)) problems.push('the dialog is not modal');
  if (!/aria-labelledby=\{titleId\}/.test(source)) problems.push('the dialog has no labelled heading');
  if (!/<h2\b[^>]*id=\{titleId\}/.test(source)) problems.push('the heading is not the labelled element');
  if (!/role="status"/.test(source)) problems.push('the status message is not a live region');
  if (!/pending\?:\s*boolean/.test(source)) problems.push('no optional pending prop');
  const keydown = functionBody(source, 'onkeydown');
  if (!/stopPropagation\(\)/.test(keydown)) problems.push('Escape does not stop propagation');
  if (!/preventDefault\(\)/.test(keydown)) problems.push('Escape is not prevented while pending');
  if (!/preventDefault\(\)/.test(functionBody(source, 'nativeCancel'))) problems.push('the native cancel is not prevented while pending');
  if (!/if\s*\(\s*dismissed\s*\|\|\s*pending\s*\)\s*return/.test(functionBody(source, 'dismiss'))) problems.push('the dismissal is not held and guarded');
  if (!/if\s*\(\s*dismissed\s*\)\s*return/.test(functionBody(source, 'dialogClosed'))) problems.push('the dismissal can fire twice');
  if (!/ondismiss\(\)/.test(source)) problems.push('the owner is never told of the dismissal');
  return problems;
};

/** The shared review dialog owns the E-ink edge, so there is one place that draws it (bible §8). */
const checkEinkDialogEdge: Checker = (source) =>
  /main\[data-appearance="eink"\][^{}]*\.review-dialog\b[^{}]*\{[^{}]*--page-edge/.test(source)
    ? []
    : ['the shared review dialog has no E-ink edge'];

/** A review-panel-only E-ink edge would duplicate the shared review dialog edge. */
const checkNoReviewPanelOnlyEdge: Checker = (source) =>
  /main\[data-appearance="eink"\][^{}]*\.review-panel\b[^{}]*\{[^{}]*--page-edge/.test(source)
    ? ['a review-panel-only E-ink edge duplicates the shared review dialog edge']
    : [];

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

describe('shared dialog source policy: checkers fail on a one-line fixture', () => {
  it.each([
    ['sheet subtitle', checkSheetSubtitle, '<dialog class="sheet" aria-labelledby={titleId}><h2 id={titleId}>{title}</h2></dialog>'],
    ['view sheet subtitle', checkViewSheetUnchanged, '<Sheet title={strings.view} closeLabel={strings.close} {onclose} subtitle={strings.author} />'],
    ['confirm labelling', checkConfirmLabelled, '<dialog class="confirm-dialog" />'],
    ['confirm pending', checkConfirmPending, '<dialog class="confirm-dialog" />'],
    ['confirm tone', checkConfirmTone, '<dialog class="confirm-dialog" />'],
    ['confirm order', checkConfirmOrder, '<button class="filled-button confirm-destructive">Clear</button><button class="confirm-cancel">Cancel</button>'],
    ['review dialog', checkReviewDialog, '<section class="review-panel"><h3>Resume reading</h3></section>'],
    ['eink dialog edge', checkEinkDialogEdge, '.confirm-dialog { border: 1px solid var(--page-rule); }'],
    ['review panel edge', checkNoReviewPanelOnlyEdge, 'main[data-appearance="eink"] .review-panel { border: var(--page-edge); }'],
  ])('%s', (_label, checker, fixture) => {
    expect(checker(fixture)).not.toEqual([]);
  });

  it('accepts clean fixtures at the boundaries', () => {
    const sheet = [
      'let { subtitle }: { subtitle?: string | null } = $props();',
      '<dialog aria-describedby={subtitle ? subtitleId : undefined}>',
      '  <h2 id={titleId}>{title}</h2>',
      '  <p id={subtitleId}>{subtitle}</p>',
      '</dialog>',
    ].join('\n');
    expect(checkSheetSubtitle(sheet)).toEqual([]);
    expect(checkViewSheetUnchanged('<Sheet title={strings.view} closeLabel={strings.close} {onclose}>')).toEqual([]);
    expect(checkConfirmLabelled("<dialog aria-labelledby={id + '-title'} aria-describedby={id + '-body'}></dialog>")).toEqual([]);
    expect(checkConfirmOrder('<button class="confirm-cancel">Cancel</button><button class="filled-button confirm-destructive">Clear</button>')).toEqual([]);
    expect(checkNoReviewPanelOnlyEdge('.review-panel { border: var(--page-rule); }')).toEqual([]);
  });
});

describe('shared dialog source policy: real tree', () => {
  it('the shared sheet takes an optional subtitle and describes the dialog with it', () => {
    expect(checkSheetSubtitle(read('src/Sheet.svelte'))).toEqual([]);
  });

  it('the View sheet keeps its props and its call', () => {
    expect(checkViewSheetUnchanged(read('src/ViewSheet.svelte'))).toEqual([]);
  });

  it('the confirmation names its title and body, holds while pending and puts Cancel first', () => {
    const source = read('src/ConfirmDialog.svelte');
    expect(checkConfirmLabelled(source)).toEqual([]);
    expect(checkConfirmPending(source)).toEqual([]);
    expect(checkConfirmTone(source)).toEqual([]);
    expect(checkConfirmOrder(source)).toEqual([]);
    expect(checkNoCanonGap(source)).toEqual([]);
  });

  it('the shared review dialog exists and is a modal titled dialog that dismisses once', () => {
    expect(existsSync(join(ROOT, 'src/ReviewDialog.svelte'))).toBe(true);
    expect(checkReviewDialog(read('src/ReviewDialog.svelte'))).toEqual([]);
  });

  it('the shared review dialog owns the E-ink edge and no review-panel rule duplicates it', () => {
    const css = read('src/style.css');
    expect(checkEinkDialogEdge(css)).toEqual([]);
    expect(checkNoReviewPanelOnlyEdge(css)).toEqual([]);
  });
});

// ---- Settings levels, Removed books and the inert export sections (spec sp-20261223 5.1.5, TASK-17) ----

/** How many Svelte blocks are open at `index`: equal depth means the same nesting, whatever the branch. */
const blockDepthAt = (source: string, index: number): number => {
  const before = source.slice(0, index);
  return (before.match(/\{#(?:if|each|snippet|await|key)\b/g) ?? []).length
    - (before.match(/\{\/(?:if|each|snippet|await|key)\}/g) ?? []).length;
};

/** Every level is its own branch: no `{:else}` can swallow a level that was added later (bible §6.8). */
const checkSettingsLevels: Checker = (source) => {
  const problems: string[] = [];
  for (const level of ['page', 'sync-setup', 'removed-books']) {
    const opener = level === 'page' ? '{#if level === \'page\'}' : `{:else if level === '${level}'}`;
    if (!source.includes(opener)) problems.push(`no explicit branch for the ${level} level`);
  }
  if (!/level\s*=\s*\$state<'page'\s*\|\s*'sync-setup'\s*\|\s*'removed-books'>/.test(source)) problems.push('level is not the three-level union');
  if (!/confirming\s*=\s*\$state<'disconnect'\s*\|\s*null>\(null\)/.test(source)) problems.push('confirming is not typed disconnect | null');
  if (!/restoringId\s*=\s*\$state<string\s*\|\s*null>\(null\)/.test(source)) problems.push('the page does not own restoringId');
  if (!/settingsBack\(\{[^}]*restoring:/.test(source)) problems.push('settingsBack is not given the restore state');
  if (!/<RemovedBooks\b/.test(source)) problems.push('the Removed books level is not rendered');
  return problems;
};

/** The Removed books Row follows Last synchronized and precedes Disconnect, outside the snapshot branches. */
const checkRemovedRow: Checker = (source) => {
  const label = source.indexOf('{strings.syncSection}');
  const last = source.indexOf('data-last-synchronized');
  const removed = source.indexOf('{strings.removedBooks}');
  const disconnect = source.indexOf('{strings.disconnect}</button>');
  if (label < 0 || last < 0 || removed < 0 || disconnect < 0) return ['the Removed books Row, Last synchronized or Disconnect is missing'];
  const problems: string[] = [];
  if (!(last < removed && removed < disconnect)) problems.push('the Removed books Row is not between Last synchronized and Disconnect');
  if (blockDepthAt(source, removed) !== blockDepthAt(source, label)) {
    problems.push('the Removed books Row sits inside the preview, snapshot or unreadable branch');
  }
  if (!/strings\.removedBookCount\(/.test(source)) problems.push('the Row detail does not use the count string');
  if (!/<Icon name="forward"/.test(source.slice(removed, disconnect))) problems.push('the Removed books Row has no forward chevron');
  return problems;
};

/** The Obsidian section is the application's snippet; the other export sections are two inert, catalog-driven headings and notes, after Synchronization, in order. */
const checkInertPlaceholders: Checker = (source) => {
  const problems: string[] = [];
  const order = /\$derived\(\[\s*strings\.placeholderBookMap,\s*strings\.placeholderQuoteExport\s*\]\)/;
  if (!order.test(source)) problems.push('the two placeholders are not Book map, Quote export in that order');
  const block = source.match(/\{#each\s+placeholders[\s\S]*?\{\/each\}/)?.[0] ?? '';
  if (block === '') return [...problems, 'no placeholder block'];
  if (!/<h3 class="settings-section-label"/.test(block)) problems.push('a placeholder has no section label');
  if (!/<p class="settings-note">\{strings\.placeholderNote\}<\/p>/.test(block)) problems.push('a placeholder has no muted note');
  if (/<(?:button|input|a|select|textarea|details|summary)\b|tabindex|\bon[a-z]+=|role="(?:button|link)"/.test(block)) {
    problems.push('a placeholder holds an interactive or focusable element');
  }
  const at = source.indexOf(block);
  const obsidian = source.indexOf('{@render obsidian()}');
  if (obsidian < source.indexOf('{strings.disconnect}</button>') || obsidian > at) problems.push('the Obsidian section is not between Synchronization and the placeholders');
  if (at < source.indexOf('{strings.disconnect}</button>')) problems.push('the placeholders do not follow Synchronization');
  if (blockDepthAt(source, at) !== blockDepthAt(source, source.indexOf('{strings.syncSection}'))) {
    problems.push('the placeholders are not sections of the page level beside Synchronization');
  }
  if (/lib\/settings['"]/.test(source)) problems.push('the page imports lib/settings');
  if (/settings_(?:load|save|reset)/.test(source)) problems.push('the page calls a settings command');
  return problems;
};

/** The list is built from rows it is given: no dialog, no read, no provider or native import. */
const checkRemovedBooksComponent: Checker = (source) => {
  const problems: string[] = [];
  const back = source.indexOf('folder-back');
  const list = source.indexOf('{#each rows');
  if (back < 0 || list < 0 || back > list) problems.push('Back is not the first control, before the list');
  if (!/<h2 id=\{titleId\}>\{strings\.removedBooks\}<\/h2>/.test(source)) problems.push('the level has no labelled heading');
  if (!/\{strings\.restore\}/.test(source)) problems.push('no Restore control');
  if (!/class="text-button"[^>]*disabled=\{restoringId !== null\}|disabled=\{restoringId !== null\}[^>]*class="text-button"/.test(source)) {
    problems.push('Restore is not a held 48 px text button');
  }
  if (!/\{strings\.removedBooksEmpty\}/.test(source)) problems.push('no empty note');
  if (!/role="status"/.test(source) || !/role="alert"/.test(source)) problems.push('the notice has no status and alert');
  if (/<dialog\b|showModal\(|<ConfirmDialog|<ReviewDialog/.test(source)) problems.push('a nested dialog');
  if (/<(?:ul|ol)\b/.test(source)) problems.push('a bare list would show bullets: no list reset class exists');
  if (/\bimport\b[^;]*(?:@tauri-apps|lib\/storage|lib\/sync\/(?:provider-session|native)|lib\/settings['"])|syncSettings|\bfetch\(|invoke\(/.test(source)) {
    problems.push('the component reads or calls something beyond its props');
  }
  return problems;
};

const SETTINGS_FIXTURE = [
  '<script lang="ts">',
  "  let level = $state<'page' | 'sync-setup' | 'removed-books'>('page');",
  "  let confirming = $state<'disconnect' | null>(null);",
  '  let restoringId = $state<string | null>(null);',
  '  const placeholders = $derived([strings.placeholderBookMap, strings.placeholderQuoteExport]);',
  '  settingsBack({ level, confirming, transition: false, restoring: restoringId !== null });',
  '</script>',
  "{#if level === 'page'}",
  '  <h3 class="settings-section-label">{strings.syncSection}</h3>',
  '  {#if preview}<p>x</p>{:else if row}',
  '    <div data-last-synchronized></div>',
  '  {/if}',
  '  <button class="settings-row"><span>{strings.removedBooks}</span><span>{strings.removedBookCount(removed.length)}</span><Icon name="forward" /></button>',
  '  <button class="settings-danger">{strings.disconnect}</button>',
  '  {@render obsidian()}',
  '  {#each placeholders as name}',
  '    <section class="settings-section"><h3 class="settings-section-label">{name}</h3><p class="settings-note">{strings.placeholderNote}</p></section>',
  '  {/each}',
  "{:else if level === 'sync-setup'}",
  '{:else if level === \'removed-books\'}',
  '  <RemovedBooks />',
  '{/if}',
].join('\n');

const REMOVED_FIXTURE = [
  '<button class="icon-button folder-back" aria-label={strings.back}></button>',
  '<h2 id={titleId}>{strings.removedBooks}</h2>',
  '<div role="status"></div>{#if notice}<p role="alert"></p>{/if}',
  '{#if rows.length === 0}<p>{strings.removedBooksEmpty}</p>{/if}',
  '{#each rows as row}<button class="text-button" disabled={restoringId !== null}>{strings.restore}</button>{/each}',
].join('\n');

describe('settings levels source policy: checkers fail on a seeded violation', () => {
  it('the clean fixtures pass', () => {
    expect(checkSettingsLevels(SETTINGS_FIXTURE)).toEqual([]);
    expect(checkRemovedRow(SETTINGS_FIXTURE)).toEqual([]);
    expect(checkInertPlaceholders(SETTINGS_FIXTURE)).toEqual([]);
    expect(checkRemovedBooksComponent(REMOVED_FIXTURE)).toEqual([]);
  });

  it.each([
    ['a removed-books fallthrough', checkSettingsLevels, SETTINGS_FIXTURE.replace("{:else if level === 'removed-books'}", '{:else}')],
    ['a boolean confirming', checkSettingsLevels, SETTINGS_FIXTURE.replace("$state<'disconnect' | null>(null)", '$state(false)')],
    ['no restore state for settingsBack', checkSettingsLevels, SETTINGS_FIXTURE.replace('restoring: restoringId !== null', 'x: 1')],
    ['a Row behind the snapshot', checkRemovedRow, SETTINGS_FIXTURE.replace('{:else if row}', '{:else if row}<b>{strings.removedBooks}</b>').replace(/<button class="settings-row">[\s\S]*?<\/button>\n/, '')],
    ['a Row after Disconnect', checkRemovedRow, SETTINGS_FIXTURE.replace(/<button class="settings-row">[\s\S]*?<\/button>\n/, '').replace('<button class="settings-danger">{strings.disconnect}</button>', '<button class="settings-danger">{strings.disconnect}</button><b>{strings.removedBooks}</b>')],
    ['a Row without the count', checkRemovedRow, SETTINGS_FIXTURE.replace('strings.removedBookCount(', 'String(')],
    ['a placeholder button', checkInertPlaceholders, SETTINGS_FIXTURE.replace('<p class="settings-note">', '<button>x</button><p class="settings-note">')],
    ['a placeholder tabindex', checkInertPlaceholders, SETTINGS_FIXTURE.replace('<section class="settings-section">', '<section class="settings-section" tabindex="0">')],
    ['placeholders in the wrong order', checkInertPlaceholders, SETTINGS_FIXTURE.replace('strings.placeholderBookMap, strings.placeholderQuoteExport', 'strings.placeholderQuoteExport, strings.placeholderBookMap')],
    ['no Obsidian section', checkInertPlaceholders, SETTINGS_FIXTURE.replace('{@render obsidian()}', '')],
    ['a settings import', checkInertPlaceholders, "import { x } from './lib/settings';\n" + SETTINGS_FIXTURE],
    ['a settings command', checkInertPlaceholders, "invoke('settings_load');\n" + SETTINGS_FIXTURE],
    ['Back after the list', checkRemovedBooksComponent, REMOVED_FIXTURE.split('\n').reverse().join('\n')],
    ['a nested dialog', checkRemovedBooksComponent, REMOVED_FIXTURE + '<dialog></dialog>'],
    ['a bare list', checkRemovedBooksComponent, REMOVED_FIXTURE + '<ul></ul>'],
    ['a native import', checkRemovedBooksComponent, "import { invoke } from '@tauri-apps/api/core';\n" + REMOVED_FIXTURE],
    ['an ungated Restore', checkRemovedBooksComponent, REMOVED_FIXTURE.replace(' disabled={restoringId !== null}', '')],
  ])('%s', (_label, checker, fixture) => {
    expect(checker(fixture)).not.toEqual([]);
  });
});

describe('settings levels source policy: real tree', () => {
  it('SettingsPage renders the three levels explicitly and holds Restore through settingsBack', () => {
    expect(checkSettingsLevels(read('src/SettingsPage.svelte'))).toEqual([]);
  });

  it('the Removed books Row is always drawn, between Last synchronized and Disconnect', () => {
    expect(checkRemovedRow(read('src/SettingsPage.svelte'))).toEqual([]);
  });

  it('the Obsidian, Book map and Quote export sections are inert and read nothing', () => {
    expect(checkInertPlaceholders(read('src/SettingsPage.svelte'))).toEqual([]);
  });

  it('RemovedBooks is Back, the list, the empty note and the notice, with no dialog and no read', () => {
    expect(existsSync(join(ROOT, 'src/RemovedBooks.svelte'))).toBe(true);
    expect(checkRemovedBooksComponent(read('src/RemovedBooks.svelte'))).toEqual([]);
  });

  it('the touched Settings components hold no catalog literal and no CANON GAP', () => {
    const literals = checkNoCatalogLiteral(catalogLiterals());
    for (const file of ['SettingsPage', 'RemovedBooks']) {
      const source = read(`src/${file}.svelte`);
      expect(checkNoCanonGap(source), file).toEqual([]);
      expect(literals(source), file).toEqual([]);
    }
  });

  it('SyncSettings stays inside its budget and reads no settings', () => {
    const source = read('src/SyncSettings.svelte');
    expect([...checkLineBudget(source), ...checkNoSettingsRead(source)]).toEqual([]);
  });
});

/* ---- Book components (spec sp-20261223 section 5.1.5, bible 6.6): TASK-21 ---- */

/** The book-action copy only: other catalog values collide with code tokens such as the mark kind 'finished'. */
const libraryLiterals = (): string[] =>
  Object.entries(CATALOG.en)
    .filter(([key, v]) => /^(bookMenu|bookState|bookActions$)/.test(key) && typeof v === 'string')
    .map(([, v]) => v as string);

/** The card reports one gesture and owns no menu: no anchored box, no placement, no outside listener, no row state. */
const checkBookCard: Checker = (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  const never = (label: string, pattern: RegExp) => { if (pattern.test(source)) problems.push(label); };
  never('an anchored .book-menu', /book-menu/);
  never('the lifecycle row group', /lifecycle-actions/);
  never('disabled-row logic', /actionsDisabled/);
  never('menu placement or outside dismissal', /addEventListener|getBoundingClientRect|requestAnimationFrame/);
  never('the menu props', /\bmenuOpen\b|\bonmenu\b|\bonaction\b|\brows\b/);
  never('gestures withheld from cloud cards', /oncontextmenu=\{[^}]*availability/);
  never('the trigger withheld from cloud cards', /\{#if\s+!availability\}\s*<button[^>]*book-actions/);
  if (/availability/.test(functionBody(source, 'startLongPress'))) problems.push('a long press withheld from cloud cards');
  must('the contextmenu gesture', /oncontextmenu=/);
  must('the keyboard menu key', /['"]ContextMenu['"]/);
  must('the long-press movement slop', /onpointermove=/);
  must('the pointercancel cancellation', /onpointercancel=/);
  must('aria-haspopup dialog on the trigger', /aria-haspopup="dialog"/);
  must('aria-expanded on the trigger', /aria-expanded=\{/);
  must('the book title as the trigger description', /aria-describedby=\{'book-title-' \+ entry\.id\}/);
  must('the single report', /onactions:\s*\(trigger: HTMLElement\) =>/);
  must('the trigger name from the catalog', /strings\.bookActions/);
  const literals = libraryLiterals();
  const stale = literals.filter((text) => [`'${text}'`, `"${text}"`, `>${text}<`].some((form) => source.includes(form)));
  for (const text of stale) problems.push(`catalog literal: ${text}`);
  return [...problems, ...checkNoCanonGap(raw)];
};

/** The sheet is the shared Sheet with the model's rows: omitted when inapplicable, never disabled, no Export row. */
const checkBookActionsSheet: Checker = (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  const never = (label: string, pattern: RegExp) => { if (pattern.test(source)) problems.push(label); };
  must('the shared Sheet', /<Sheet\b[^>]*\btitle=\{model\.title\}/);
  must('the subtitle from the copy state', /subtitle=\{/);
  must('the on-device state text', /strings\.bookStateOnDevice/);
  must('the not-on-device state text', /strings\.bookStateNotOnDevice/);
  must('the model rows', /\{#each model\.rows\b/);
  must('the divider row', /class="sheet-divider"/);
  must('the row class', /class="sheet-row"/);
  must('the danger tone on clear and remove', /class:danger=\{[^}]*'clear'[^}]*'remove'[^}]*\}/);
  must('the bin icon', /'trash'/);
  must('the crossed cloud icon', /'cloud-off'/);
  must('the cleared underline icon', /'clear'/);
  must('the notices inside the dialog', /\{@render notices\(\)\}/);
  must('the row report with its trigger', /onaction\(row, event\.currentTarget\)/);
  never('a disabled row', /\bdisabled\b/);
  never('an Export row', /Export|'export'/);
  never('an anchored listener', /addEventListener|getBoundingClientRect/);
  for (const text of libraryLiterals().filter((t) => [`'${t}'`, `"${t}"`, `>${t}<`].some((form) => source.includes(form)))) {
    problems.push(`catalog literal: ${text}`);
  }
  return [...problems, ...checkNoCanonGap(raw)];
};

/** The anchored menu's rules are gone; the sheet rows have their 56 px height and divider; the View sheet's rules stay. */
const checkSheetRowCss: Checker = (css) => {
  const problems: string[] = [];
  if (/\.book-menu/.test(css)) problems.push('a .book-menu rule remains');
  if (!/--sheet-row-height:\s*56px/.test(css)) problems.push('no 56 px row height token');
  if (!/\.sheet-row\s*\{[^}]*min-height:\s*var\(--sheet-row-height\)/.test(css)) problems.push('the row has no 56 px minimum');
  if (!/\.sheet-divider\s*\{[^}]*var\(--page-rule\)/.test(css)) problems.push('the divider is not page.rule');
  if (!/\.sheet-row\.danger\s*\{[^}]*var\(--page-danger\)/.test(css)) problems.push('the danger rows are not chrome.danger');
  if (!/main\[data-appearance="eink"\]\s+\.sheet-row\.danger\s*\{[^}]*font-weight/.test(css)) problems.push('no E-ink weight for the danger rows');
  for (const kept of ['.choices label', '.direction label', '.sheet-subtitle', '.sheet::backdrop']) {
    if (!css.includes(kept)) problems.push(`the sheet rule ${kept} was removed`);
  }
  return problems;
};

const BOOK_CARD_FIXTURE = [
  '<button class="book" oncontextmenu={event => { event.preventDefault(); onactions(element); }}',
  ' onkeydown={event => { if (event.key === \'ContextMenu\') onactions(element); }}',
  ' onpointermove={moved} onpointercancel={cancelLongPress}></button>',
  '<button class="reveal book-actions" aria-haspopup="dialog" aria-expanded={actionsOpen}',
  " aria-describedby={'book-title-' + entry.id}>{strings.bookActions}</button>",
  'onactions: (trigger: HTMLElement) => void;',
  'function startLongPress() { timer = 1; }',
].join('\n');
const SHEET_FIXTURE = [
  '<Sheet title={model.title} subtitle={sub} closeLabel={strings.close} {onclose}>',
  '{strings.bookStateOnDevice}{strings.bookStateNotOnDevice}',
  '{#each model.rows as row}<hr class="sheet-divider" />',
  '<button class="sheet-row" class:danger={row === \'clear\' || row === \'remove\'} onclick={event => onaction(row, event.currentTarget)}>',
  "{'trash'}{'cloud-off'}{'clear'}</button>{/each}{@render notices()}</Sheet>",
].join('\n');
const SHEET_CSS_FIXTURE = [
  ':root { --sheet-row-height: 56px; }',
  '.sheet-row { min-height: var(--sheet-row-height); }',
  '.sheet-divider { border-top: 1px solid var(--page-rule); }',
  '.sheet-row.danger { color: var(--page-danger); }',
  'main[data-appearance="eink"] .sheet-row.danger { font-weight: 700; }',
  '.choices label {} .direction label {} .sheet-subtitle {} .sheet::backdrop {}',
].join('\n');

describe('book components source policy: checkers fail on a seeded violation', () => {
  it('the clean fixtures pass', () => {
    expect(checkBookCard(BOOK_CARD_FIXTURE)).toEqual([]);
    expect(checkBookActionsSheet(SHEET_FIXTURE)).toEqual([]);
    expect(checkSheetRowCss(SHEET_CSS_FIXTURE)).toEqual([]);
  });

  it.each<[string, Checker, string]>([
    ['an anchored menu', checkBookCard, BOOK_CARD_FIXTURE + '\n<div class="book-menu"></div>'],
    ['an outside listener', checkBookCard, BOOK_CARD_FIXTURE + "\ndocument.addEventListener('pointerdown', f);"],
    ['a disabled-row prop', checkBookCard, BOOK_CARD_FIXTURE + '\nactionsDisabled: boolean;'],
    ['a hard-coded label', checkBookCard, BOOK_CARD_FIXTURE + '\n<button>Remove from library</button>'],
    ['no contextmenu', checkBookCard, BOOK_CARD_FIXTURE.replace('oncontextmenu=', 'onauxclick=')],
    ['no pointercancel', checkBookCard, BOOK_CARD_FIXTURE.replace('onpointercancel=', 'onpointerup=')],
    ['no movement slop', checkBookCard, BOOK_CARD_FIXTURE.replace('onpointermove=', 'onpointerup=')],
    ['no haspopup', checkBookCard, BOOK_CARD_FIXTURE.replace('aria-haspopup="dialog" ', '')],
    ['a trigger for local books only', checkBookCard, BOOK_CARD_FIXTURE + '\n{#if !availability}<button class="reveal book-actions"></button>{/if}'],
    ['a long press withheld from cloud cards', checkBookCard, BOOK_CARD_FIXTURE.replace('{ timer = 1; }', '{ if (availability) return; }')],
    ['a stale CANON GAP', checkBookCard, BOOK_CARD_FIXTURE + '\n<!-- CANON GAP: old -->'],
    ['a disabled row', checkBookActionsSheet, SHEET_FIXTURE.replace('class="sheet-row"', 'class="sheet-row" disabled={busy}')],
    ['an Export row', checkBookActionsSheet, SHEET_FIXTURE + "\n{#if x}<button class=\"sheet-row\">{'export'}</button>{/if}"],
    ['no divider', checkBookActionsSheet, SHEET_FIXTURE.replace('<hr class="sheet-divider" />', '')],
    ['no notices', checkBookActionsSheet, SHEET_FIXTURE.replace('{@render notices()}', '')],
    ['a plain Dialog instead of Sheet', checkBookActionsSheet, SHEET_FIXTURE.replace('<Sheet ', '<dialog ')],
    ['a remaining .book-menu rule', checkSheetRowCss, SHEET_CSS_FIXTURE + '\n.library-row .book-menu { }'],
    ['a lost View sheet rule', checkSheetRowCss, SHEET_CSS_FIXTURE.replace('.direction label {}', '')],
    ['no 56 px row', checkSheetRowCss, SHEET_CSS_FIXTURE.replace('56px', '48px')],
  ])('%s', (_label, checker, fixture) => {
    expect(checker(fixture)).not.toEqual([]);
  });
});

describe('book components source policy: real tree', () => {
  it('BookCard reports one gesture and owns no menu', () => {
    expect(checkBookCard(read('src/BookCard.svelte'))).toEqual([]);
  });

  it('folder tiles keep ignoring long press and right-click in LibraryGrid', () => {
    const grid = read('src/LibraryGrid.svelte');
    expect(grid).toMatch(/oncontextmenu=\{event => event\.preventDefault\(\)\}/);
    expect(grid).not.toMatch(/onpointerdown|onactions/);
  });

  it('BookActionsSheet exists and is the shared Sheet over the model rows', () => {
    expect(existsSync(join(ROOT, 'src/BookActionsSheet.svelte'))).toBe(true);
    expect(checkBookActionsSheet(read('src/BookActionsSheet.svelte'))).toEqual([]);
  });

  it('style.css has no .book-menu rule, draws the sheet rows and keeps the View sheet', () => {
    expect(checkSheetRowCss(read('src/style.css'))).toEqual([]);
  });
});

/* ---- Review dialogs (spec sp-20261223 section 5.1.5, bible 6.7 review anatomy): TASK-23 ---- */

/** The review copy only, whatever its length: a literal of it in a component would bypass the catalog. */
const reviewLiterals = (): string[] =>
  (['resumeHeading', 'resolveHighlightHeading', 'chooseVersionHeading', 'useThisPosition', 'keepThisDevicePosition',
    'startFromBeginning', 'useThisVersion', 'cancel', 'reviewLoading', 'reviewFailed', 'resumeChoosePrompt',
    'resumeChecking', 'resumeAdoptFailed', 'annotationChoosePrompt', 'annotationResolving', 'annotationDelete',
    'annotationDeletionNote'] as const).map((key) => CATALOG.en[key]);

/** What every review shares: the shared modal shell, catalog copy, no inline panel and no stale canon note. */
const checkReviewShell = (title: string): Checker => (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  if (!new RegExp(`<ReviewDialog\\b[^>]*title=\\{strings\\.${title}\\}`).test(source)) problems.push(`not a ReviewDialog titled by strings.${title}`);
  if (!/<ReviewDialog\b[^>]*\{pending\}|<ReviewDialog\b[^>]*pending=\{/.test(source)) problems.push('the pending state is not passed to the dialog');
  if (/<section\b|review-panel/.test(source)) problems.push('an inline review section remains');
  if (/onkeydown/.test(source)) problems.push('the review handles Escape itself instead of the shared dialog');
  const literal = new RegExp(`'(?:${reviewLiterals().map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})'|>(?:${reviewLiterals().map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})<`);
  if (literal.test(source)) problems.push('a review label is hard-coded instead of read from the catalog');
  return [...problems, ...checkNoCanonGap(raw)];
};

/** Resume: 48 px radio rows with no preselection, the primary held until a choice, the local branch, details. */
const checkResumeReview: Checker = (raw) => {
  const source = stripComments(raw);
  const problems = checkReviewShell('resumeHeading')(raw);
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  must('a radio row class for the 48 px target', /<label class="review-choice"/);
  must('no preselection', /let choice = \$state\(''\)/);
  must('the primary disabled until a choice', /disabled=\{!choice\b[^}]*\}[^>]*>\{strings\.useThisPosition\}/);
  must('the local-position secondary', /local\.cfi\s*!==\s*null\s*\?\s*strings\.keepThisDevicePosition\s*:\s*strings\.startFromBeginning/);
  must('the technical details disclosure', /<details>[\s\S]*<\/details>/);
  must('the position text from the model', /positionText\(/);
  must('the device labels from the model', /deviceLabels\(/);
  must('the position-in-book fraction', /candidate\.fraction/);
  must('the pending guard on a repeat confirm', /if\s*\(![^)]*\|\|\s*pending\b/);
  must('late results ignored after dismissal', /if\s*\(!alive\b/);
  must('Cancel from the catalog through the shared dismissal', /onclick=\{dismiss\}[^>]*>\{strings\.cancel\}/);
  if (/Device \$\{|'Device '|Device 2/.test(source)) problems.push('a hard-coded device number');
  return problems;
};

/** Annotation: loading from mount without auto-confirm, alternatives with no preselection, the shared contract. */
const checkAnnotationReview: Checker = (raw) => {
  const source = stripComments(raw);
  const problems = checkReviewShell('resolveHighlightHeading')(raw);
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  must('a radio row class for the 48 px target', /<label class="review-choice"/);
  must('no preselection', /let choice = \$state\(''\)/);
  must('loading starts on mount', /onMount\([\s\S]*void open\(\)/);
  must('the loading message from the catalog', /strings\.reviewLoading/);
  must('the explicit confirm copy', /strings\.useThisVersion/);
  must('the primary disabled until a choice', /disabled=\{!choice\b[^}]*\}[^>]*>\{strings\.useThisVersion\}/);
  must('the pending guard on a repeat confirm', /if\s*\(![^)]*\|\|\s*pending\b/);
  must('late results ignored after dismissal', /if\s*\(!alive\b/);
  must('the technical details disclosure', /<details>[\s\S]*<\/details>/);
  if ((source.match(/\bsubmit\(/g) ?? []).length !== 1) problems.push('submit is called by code and not only by the Use this version button');
  return problems;
};

/** RemoteCatalog: the selected-version review is the shared dialog and its dialogs can be cancelled from outside. */
const checkRemoteCatalogReview: Checker = (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  must('the shared review dialog import', /import ReviewDialog from '\.\/ReviewDialog\.svelte'/);
  must('the version review titled from the catalog', /<ReviewDialog\b[^>]*title=\{strings\.chooseVersionHeading\}/);
  must('the confirming copy from the catalog', /strings\.useThisVersion/);
  must('Cancel from the catalog', /strings\.cancel/);
  must('the pending state held while busy', /<ReviewDialog\b[^>]*pending=\{busy\}/);
  must('back() kept', /export function back\(\)/);
  must('a way to cancel the dialogs from outside', /export function cancelDialogs\(\)/);
  if (/aria-label="Review selected version"|reviewPanel|Confirm selected version|Cancel review/.test(source)) problems.push('the inline version review remains');
  if (/\bsubmit\(|confirmReview\(\)[^}]*onMount/.test(source)) problems.push('a review confirms by itself');
  return [...problems, ...checkNoCanonGap(raw)];
};

/** The inline panel rules are gone and the dialog draws the radio rows, the choice list and the details itself. */
const checkReviewCss: Checker = (css) => {
  const problems: string[] = [];
  if (/\.review-panel/.test(css)) problems.push('a .review-panel rule remains');
  if (!/\.review-dialog\s+\.review-choice\s*\{[^}]*min-height:\s*var\(--minima-touch-target\)/.test(css)) problems.push('the review choice rows have no 48 px minimum');
  if (!/\.review-dialog\s+details\s+summary\s*\{[^}]*min-height:\s*var\(--minima-touch-target\)/.test(css)) problems.push('the details summary has no 48 px minimum');
  return problems;
};

const RESUME_FIXTURE = [
  "let choice = $state('');",
  '<ReviewDialog title={strings.resumeHeading} {pending} status={message} ondismiss={cancel}>{#snippet children(dismiss)}',
  '<label class="review-choice"><input type="radio" />{labels[c.deviceId]} {positionText(candidate.fraction, strings)}</label>',
  '<details><summary>x</summary></details>',
  '<button class="filled-button" disabled={!choice || pending} onclick={submit}>{strings.useThisPosition}</button>',
  '<button onclick={keepLocal}>{local.cfi !== null ? strings.keepThisDevicePosition : strings.startFromBeginning}</button>',
  '<button class="confirm-cancel" onclick={dismiss}>{strings.cancel}</button>{/snippet}</ReviewDialog>',
  'const labels = deviceLabels(result.review, strings);',
  'async function submit() { if (!candidate || pending) return; await confirm(); if (!alive) return; }',
].join('\n');
const ANNOTATION_FIXTURE = [
  "let choice = $state('');",
  'onMount(() => { void open(); });',
  'let message = $state(strings.reviewLoading);',
  '<ReviewDialog title={strings.resolveHighlightHeading} {pending} status={message} ondismiss={cancel}>',
  '<label class="review-choice"></label><details><summary>x</summary></details>',
  '<button disabled={!choice || pending} onclick={submit}>{strings.useThisVersion}</button>',
  '</ReviewDialog>',
  'async function submit() { if (!current || !choice || pending) return; if (!alive) return; }',
].join('\n');
const CATALOG_REVIEW_FIXTURE = [
  "import ReviewDialog from './ReviewDialog.svelte';",
  '<ReviewDialog title={strings.chooseVersionHeading} pending={busy} ondismiss={cancelReview}>',
  '<button>{strings.useThisVersion}</button><button>{strings.cancel}</button></ReviewDialog>',
  'export function back() { return true; } export function cancelDialogs() {}',
].join('\n');
const REVIEW_CSS_FIXTURE = [
  '.review-dialog .review-choice { min-height: var(--minima-touch-target); }',
  '.review-dialog details summary { min-height: var(--minima-touch-target); }',
].join('\n');

describe('review dialogs source policy: checkers fail on a seeded violation', () => {
  it('the clean fixtures pass', () => {
    expect(checkResumeReview(RESUME_FIXTURE)).toEqual([]);
    expect(checkAnnotationReview(ANNOTATION_FIXTURE)).toEqual([]);
    expect(checkRemoteCatalogReview(CATALOG_REVIEW_FIXTURE)).toEqual([]);
    expect(checkReviewCss(REVIEW_CSS_FIXTURE)).toEqual([]);
  });

  it.each<[string, Checker, string]>([
    ['an inline resume panel', checkResumeReview, RESUME_FIXTURE + '\n<section class="review-panel"></section>'],
    ['a hard-coded resume label', checkResumeReview, RESUME_FIXTURE + '\n<button>Use this position</button>'],
    ['a preselected resume choice', checkResumeReview, RESUME_FIXTURE.replace("$state('')", "$state('op-1')")],
    ['a resume primary that is always enabled', checkResumeReview, RESUME_FIXTURE.replace('disabled={!choice || pending}', 'disabled={pending}')],
    ['no start-from-beginning branch', checkResumeReview, RESUME_FIXTURE.replace(': strings.startFromBeginning', ': strings.cancel')],
    ['a numbered sole remote', checkResumeReview, RESUME_FIXTURE + "\nconst n = 'Device ' + 2;"],
    ['a late resume result applied', checkResumeReview, RESUME_FIXTURE.replace('if (!alive) return;', '')],
    ['Escape handled by the resume review', checkResumeReview, RESUME_FIXTURE + '\n<div onkeydown={f}></div>'],
    ['no details disclosure', checkResumeReview, RESUME_FIXTURE.replace('<details><summary>x</summary></details>', '')],
    ['a stale CANON GAP in the resume review', checkResumeReview, RESUME_FIXTURE + '\n<!-- CANON GAP: old -->'],
    ['an annotation review confirming itself', checkAnnotationReview, ANNOTATION_FIXTURE + '\nonMount(() => { submit(); });'],
    ['an annotation review with no loading on mount', checkAnnotationReview, ANNOTATION_FIXTURE.replace('void open();', '')],
    ['a preselected annotation choice', checkAnnotationReview, ANNOTATION_FIXTURE.replace("$state('')", "$state('a')")],
    ['an annotation inline section', checkAnnotationReview, ANNOTATION_FIXTURE + '\n<section aria-label="Annotation review"></section>'],
    ['no pending state on the annotation dialog', checkAnnotationReview, ANNOTATION_FIXTURE.replace(' {pending}', '')],
    ['an inline version review', checkRemoteCatalogReview, CATALOG_REVIEW_FIXTURE + '\n<section aria-label="Review selected version"></section>'],
    ['no cancel from outside', checkRemoteCatalogReview, CATALOG_REVIEW_FIXTURE.replace('export function cancelDialogs() {}', '')],
    ['a version review not held while busy', checkRemoteCatalogReview, CATALOG_REVIEW_FIXTURE.replace('pending={busy}', '')],
    ['a remaining .review-panel rule', checkReviewCss, REVIEW_CSS_FIXTURE + '\n.review-panel { margin: 0; }'],
    ['review rows under 48 px', checkReviewCss, REVIEW_CSS_FIXTURE.replace('.review-dialog .review-choice { min-height: var(--minima-touch-target); }', '')],
  ])('%s', (_label, checker, fixture) => {
    expect(checker(fixture)).not.toEqual([]);
  });
});

describe('review dialogs source policy: real tree', () => {
  it('ResumeReview is the shared modal dialog with explicit choices', () => {
    expect(checkResumeReview(read('src/ResumeReview.svelte'))).toEqual([]);
  });

  it('AnnotationReview is the shared modal dialog and never confirms by itself', () => {
    expect(checkAnnotationReview(read('src/AnnotationReview.svelte'))).toEqual([]);
  });

  it('RemoteCatalog reviews the selected version in the shared dialog and can cancel its dialogs', () => {
    expect(checkRemoteCatalogReview(read('src/RemoteCatalog.svelte'))).toEqual([]);
  });

  it('style.css has no .review-panel rule and draws the review choice rows at 48 px', () => {
    expect(checkReviewCss(read('src/style.css'))).toEqual([]);
  });
});

// ---- App Settings integration: removed rows, Restore and level routing (spec sp-20261223 5.1.5, TASK-25) ----

/** The Removed books data is derived from what the catalog load already read, and restores through the session. */
const checkAppSettingsIntegration: Checker = (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  const imported = /import\s*\{([^}]*)\}\s*from\s*'\.\/lib\/sync\/removed-books'/.exec(source)?.[1] ?? '';
  for (const name of ['journalRemovedBooks', 'buildRemovedBooks', 'planRestore']) {
    if (!new RegExp(`\\b${name}\\b`).test(imported)) problems.push(`${name} is not imported from removed-books`);
  }
  must('removedJournal is not derived in loadCatalog', /removedJournal\s*=\s*journalRemovedBooks\(/);
  must('the journal is not the one loadCatalog already read', /const\s+local\s*=\s*await\s+journal\.loadObserved\(\)/);
  must('removedRows is not built from the shelved catalog and the journal', /buildRemovedBooks\(\{\s*entries:\s*shelvedCatalog\?\.entries\s*\?\?\s*null,\s*journalRemoved:\s*removedJournal\s*\}\)/);
  must('Settings does not receive the removed rows', /<SettingsPage\b[^>]*removed=\{removedRows\}/);
  must('Settings does not receive onrestore', /<SettingsPage\b[^>]*onrestore=\{restoreRemoved\}/);
  const restore = functionBody(source, 'restoreRemoved');
  if (restore === '') problems.push('restoreRemoved is missing');
  if (!/planRestore\(/.test(restore)) problems.push('the restore is not planned from the displayed row');
  if (!/\.restorePublication\(/.test(restore)) problems.push('the restore does not go through the session');
  if (!/refreshLibrary\(\)/.test(restore)) problems.push('applied and unchanged do not refresh the library');
  if (!/settingsStrings\.restoreSuccess/.test(restore) || !/settingsStrings\.restoreFailed/.test(restore)) problems.push('the result sentences are not the catalog ones');
  if ((restore.match(/getV2\(/g) ?? []).length > 1) problems.push('more than one state read');
  if (/syncSettings\.read|listMaterializationCatalog|loadCatalog\(|refreshCatalog\(/.test(restore)) problems.push('the restore reads the provider or the catalog on its own');
  const open = functionBody(source, 'openSettings');
  if (/loadCatalog|refreshCatalog|refreshLibrary|loadObserved|getV2|listMaterializationCatalog/.test(open)) problems.push('opening Settings reads the catalog or the journal');
  if (!/settingsPage\?\.back\(\)/.test(functionBody(source, 'goBack'))) problems.push('goBack does not route Settings through the page');
  if (!/gearButton\?\.focus\(\)/.test(functionBody(source, 'closeSettings'))) problems.push('closing Settings does not return the focus to the gear');
  return [...problems, ...checkNoCanonGap(raw)];
};

const APP_SETTINGS_FIXTURE = [
  "import { journalRemovedBooks, buildRemovedBooks, planRestore } from './lib/sync/removed-books';",
  'async function loadCatalog() { const local = await journal.loadObserved(); removedJournal = journalRemovedBooks(local.journal); }',
  'const removedRows = $derived(buildRemovedBooks({ entries: shelvedCatalog?.entries ?? null, journalRemoved: removedJournal }));',
  'async function restoreRemoved(row) { const d = planRestore(row, x); const r = await session.restorePublication(d.plan);',
  '  await refreshLibrary(); return { applied: true, message: settingsStrings.restoreSuccess }; /* settingsStrings.restoreFailed */ }',
  'function openSettings() { settingsOpen = true; }',
  'function closeSettings() { gearButton?.focus(); }',
  'function goBack() { case settings: if (!settingsPage?.back()) close(); }',
  '<SettingsPage removed={removedRows} onrestore={restoreRemoved} />',
].join('\n');

describe('App Settings integration source policy: checkers fail on a seeded violation', () => {
  it('the clean fixture passes', () => {
    expect(checkAppSettingsIntegration(APP_SETTINGS_FIXTURE.replace('/* settingsStrings.restoreFailed */', 'settingsStrings.restoreFailed'))).toEqual([]);
  });

  it.each<[string, string]>([
    ['no removed rows passed', APP_SETTINGS_FIXTURE.replace('removed={removedRows}', '')],
    ['no onrestore passed', APP_SETTINGS_FIXTURE.replace('onrestore={restoreRemoved}', '')],
    ['no journal derivation', APP_SETTINGS_FIXTURE.replace('journalRemovedBooks(local.journal)', 'new Map()')],
    ['no planning', APP_SETTINGS_FIXTURE.replace('planRestore(row, x)', 'null')],
    ['no session call', APP_SETTINGS_FIXTURE.replace('restorePublication', 'other')],
    ['no refresh', APP_SETTINGS_FIXTURE.replace('await refreshLibrary();', '')],
    ['a read on open', APP_SETTINGS_FIXTURE.replace('settingsOpen = true;', 'settingsOpen = true; void refreshCatalog();')],
    ['goBack without the page', APP_SETTINGS_FIXTURE.replace('settingsPage?.back()', 'true')],
    ['no focus to the gear', APP_SETTINGS_FIXTURE.replace('gearButton?.focus()', 'noop()')],
  ])('%s', (_label, fixture) => {
    expect(checkAppSettingsIntegration(fixture)).not.toEqual([]);
  });
});

describe('App Settings integration source policy: real tree', () => {
  it('App.svelte derives the removed rows, restores through the session and routes Settings Back', () => {
    expect(checkAppSettingsIntegration(read('src/App.svelte'))).toEqual([]);
  });

  it('SettingsPage routes its three levels and a pending Restore through settingsBack', () => {
    const source = read('src/SettingsPage.svelte');
    expect(source).toMatch(/settingsBack\(\{[^}]*restoring:\s*restoringId\s*!==\s*null/);
    expect(source).toMatch(/level\s*=\s*\$state<'page'\s*\|\s*'sync-setup'\s*\|\s*'removed-books'>/);
  });
});

/* ---- App book-actions sheet and confirmations (spec sp-20261223 FR-14 to FR-24, bible 6.3.1, 6.6, 6.7, 9.3): TASK-27 ---- */

/** The App owns one sheet, one confirmation contract and the explicit layers; nothing is read on open and no panel is inline. */
const checkAppBookActions: Checker = (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  const never = (label: string, pattern: RegExp) => { if (pattern.test(source)) problems.push(label); };
  must('no bookActionsKey state', /let\s+bookActionsKey\s*=\s*\$state</);
  if ((source.match(/<BookActionsSheet\b/g) ?? []).length !== 1) problems.push('the sheet is not mounted exactly once');
  must('the sheet does not receive model, strings, onaction and onclose',
    /<BookActionsSheet\b[^>]*\bmodel=\{[^>]*\{strings\}[^>]*onaction=\{[^>]*onclose=\{/);
  must('the model is not built by bookActionModel', /bookActionModel\(\{/);
  never('the interim anchored menu remains', /bookMenu\b|menuRows\(|bookMenuRows|onmenu=|menuOpen=/);
  never('an inline lifecycle confirmation remains', /lifecycle-confirmation|data-lifecycle-confirmation|onConfirmationKeydown|onLifecycleKeydown/);
  never('the old layer ids remain', /clearConfirmation|'clear-confirmation'|'inner'/);
  must('the card does not report actions to the sheet', /onactions=\{[^}]*openBookActions\(/);
  must('the card does not show the sheet as expanded', /actionsOpen=\{bookActionsKey\s*===\s*item\.key\}/);
  must('the layers are not explicit', /bookActions:\s*[^,]+,[\s\S]*?confirmation:\s*[^,]+,|confirmation:\s*[^,]+,[\s\S]*?bookActions:\s*[^,]+,/);
  must('the review layer is not explicit', /review:\s*resume\s*!==\s*null/);
  const back = functionBody(source, 'goBack');
  for (const layer of ['confirmation', 'book-actions', 'review']) {
    if (!new RegExp("case '" + layer + "'").test(back)) problems.push('goBack does not route ' + layer);
  }
  if (/dialog\[open\]/.test(functionBody(source, 'canOpenDownload'))) problems.push('canOpenDownload queries open dialogs');
  if (!/topLibraryLayer\(libraryLayers\)/.test(functionBody(source, 'canOpenDownload'))) problems.push('canOpenDownload does not read the layer stack');
  const open = functionBody(source, 'openBookActions');
  if (open === '') problems.push('openBookActions is missing');
  for (const gate of ['settingsOpen', 'resume', 'lifecyclePlan', 'pendingClear', 'syncTransition']) {
    if (!new RegExp('\\b' + gate + '\\b').test(open)) problems.push('opening the sheet is not gated by ' + gate);
  }
  if (/await|planClear|loadCatalog|refreshCatalog|getV2|invoke|listMaterializationCatalog/.test(open)) problems.push('opening the sheet reads');
  if (!/bookActionsKey\s*!==\s*null/.test(open)) problems.push('a second trigger is not ignored while the sheet is open');
  const close = functionBody(source, 'closeBookActions');
  if (!/bookActionsKey\s*=\s*null/.test(close) || !/focus\(/.test(close) || !/focusBook\(/.test(close)) problems.push('closing the sheet does not restore the focus with a fallback');
  const published = functionBody(source, 'publishShelf');
  if (!/bookActionsKey/.test(published)) problems.push('the sheet stays open when its book leaves the shelf');
  const request = functionBody(source, 'requestLifecycle');
  if (!/action\s*===\s*'evict'[\s\S]*confirmLifecycle\(\)/.test(request)) problems.push('eviction does not run without a confirmation');
  const confirm = functionBody(source, 'confirmLifecycle');
  if (!/bookActionsKey\s*=\s*null/.test(confirm)) problems.push('a confirmed lifecycle action does not close the sheet');
  must('a lifecycle confirmation is not the shared dialog', /<ConfirmDialog\b[^>]*title=\{lifecyclePlan\.title\}/);
  must('the lifecycle confirmation does not hold while pending', /<ConfirmDialog\b[^>]*pending=\{lifecycleBusy\}/);
  must('the removal is not drawn in the danger tone', /<ConfirmDialog\b[^>]*tone=\{[^}]*danger[^}]*\}/);
  must('the clear confirmation does not hold while pending', /<ConfirmDialog\b[^>]*title=\{strings\.clearTitle[\s\S]*?pending=\{/);
  return [...problems, ...checkNoCanonGap(raw)];
};

const APP_SHEET_FIXTURE = [
  'let bookActionsKey = $state<string | null>(null);',
  'const libraryLayers = $derived<LibraryLayers>({ settings: a, confirmation: pendingClear !== null || lifecyclePlan !== null, bookActions: bookActionsKey !== null, review: resume !== null, viewSheet: v });',
  'function canOpenDownload() { return topLibraryLayer(libraryLayers) === null; }',
  'function openBookActions(key, trigger) { if (bookActionsKey !== null || settingsOpen || resume || lifecyclePlan || pendingClear || syncTransition) return; bookActionsKey = key; }',
  'async function closeBookActions() { bookActionsKey = null; await tick(); if (invoker?.isConnected) invoker.focus(); else focusBook(k); }',
  'function publishShelf(entries) { if (bookActionsKey !== null) { bookActionsKey = null; } }',
  "async function requestLifecycle(r) { if (r.action === 'evict') await confirmLifecycle(); }",
  'async function confirmLifecycle() { bookActionsKey = null; }',
  "function goBack() { switch (x) { case 'confirmation': break; case 'book-actions': break; case 'review': break; } }",
  'const sheetModel = bookActionModel({ entry, marks, lifecycle });',
  '<BookCard actionsOpen={bookActionsKey === item.key} onactions={trigger => openBookActions(item.key, trigger)} />',
  '<BookActionsSheet model={sheetModel} {strings} onaction={runSheetRow} onclose={closeBookActions} notices={appNotices} />',
  '<ConfirmDialog title={lifecyclePlan.title} tone={lifecyclePlan.action === \'remove\' ? \'danger\' : \'primary\'} pending={lifecycleBusy} />',
  '<ConfirmDialog title={strings.clearTitle(1, 0)} pending={clearing} />',
].join('\n');

describe('App book-actions source policy: checkers fail on a seeded violation', () => {
  it('the clean fixture passes', () => {
    expect(checkAppBookActions(APP_SHEET_FIXTURE)).toEqual([]);
  });

  it.each<[string, string]>([
    ['no sheet state', APP_SHEET_FIXTURE.replace('let bookActionsKey = $state<string | null>(null);', '')],
    ['the interim menu', APP_SHEET_FIXTURE + '\nlet bookMenu = $state(null);'],
    ['an inline panel', APP_SHEET_FIXTURE + '\n<section class="lifecycle-confirmation">'],
    ['a dialog query in the download gate', APP_SHEET_FIXTURE.replace('topLibraryLayer(libraryLayers) === null', "!document.querySelector('dialog[open]')")],
    ['Back without the sheet', APP_SHEET_FIXTURE.replace("case 'book-actions': break;", '')],
    ['Back without the confirmation', APP_SHEET_FIXTURE.replace("case 'confirmation': break;", '')],
    ['no gate on settings', APP_SHEET_FIXTURE.replace('settingsOpen ||', '')],
    ['a read on open', APP_SHEET_FIXTURE.replace('bookActionsKey = key; }', 'bookActionsKey = key; void refreshCatalog(); }')],
    ['a second trigger accepted', APP_SHEET_FIXTURE.replace('bookActionsKey !== null ||', '')],
    ['no focus fallback', APP_SHEET_FIXTURE.replace('else focusBook(k);', '')],
    ['the sheet outliving its book', APP_SHEET_FIXTURE.replace('if (bookActionsKey !== null) { bookActionsKey = null; }', '')],
    ['an eviction that asks', APP_SHEET_FIXTURE.replace("r.action === 'evict'", "r.action === 'none'")],
    ['a removal that leaves the sheet open', APP_SHEET_FIXTURE.replace('async function confirmLifecycle() { bookActionsKey = null; }', 'async function confirmLifecycle() {}')],
    ['a confirmation that does not hold', APP_SHEET_FIXTURE.replace('pending={lifecycleBusy}', '')],
    ['a removal that is not danger', APP_SHEET_FIXTURE.replace("'danger'", "'primary'")],
    ['a second sheet', APP_SHEET_FIXTURE + '\n<BookActionsSheet model={m} />'],
  ])('%s', (_label, fixture) => {
    expect(checkAppBookActions(fixture)).not.toEqual([]);
  });
});

describe('App book-actions source policy: real tree', () => {
  it('App.svelte owns the one sheet, the confirmations and the explicit layers', () => {
    expect(checkAppBookActions(read('src/App.svelte'))).toEqual([]);
  });

  it('style.css no longer draws the inline lifecycle confirmation', () => {
    expect(read('src/style.css')).not.toMatch(/lifecycle-confirmation/);
  });
});


/* ---- App review wiring (spec sp-20261223 FR-23, FR-26..FR-30, NFR-02, NFR-06): TASK-29 ---- */

/**
 * App owns when a resume review is offered and which layer it is. The offer comes from the
 * session result and never from a boolean; nothing is preselected or adopted by the App.
 */
const checkAppReviews: Checker = (raw) => {
  const source = stripComments(raw);
  const problems: string[] = [];
  const must = (label: string, pattern: RegExp) => { if (!pattern.test(source)) problems.push(label); };
  const mustNot = (label: string, pattern: RegExp) => { if (pattern.test(source)) problems.push(label); };
  const open = functionBody(source, 'openExisting');
  if (!/switch \(result\.offer\)/.test(open)) problems.push('openExisting does not switch on the review offer');
  for (const offer of ['none', 'single-remote', 'multiple']) {
    if (!new RegExp(`case '${offer}'`).test(open)) problems.push(`the offer '${offer}' is not handled`);
  }
  mustNot('the old requiresChoice flag is read', /requiresChoice/);
  mustNot('a dialog[open] query', /dialog\[open\]/);
  if (!/flow\.isCurrent\(/.test(open)) problems.push('a late review result is not ignored after an external dismissal');
  must('the review mounts as ResumeReview', /<ResumeReview\b[^>]*result=\{resume\.result\}/);
  if (/preselect|selection:\s*\{[^}]*candidates\[0\]/.test(source)) problems.push('a position is preselected');
  if (/function cancelResume\([^)]*\)[^{]*\{[^}]*(confirmResumeAdoption|adopt)/.test(source)) problems.push('cancel writes');
  const keepLocal = functionBody(source, 'keepLocalPosition');
  if (/confirmResumeAdoption/.test(keepLocal)) problems.push('Start from the beginning adopts a position');
  const inner = functionBody(source, 'escapeInner');
  if (!/resumeAdopting/.test(inner)) problems.push('Back closes the review while the adoption is pending');
  if (!/case 'review':/.test(functionBody(source, 'goBack'))) problems.push('Back does not route the review layer');
  must('the review is an explicit layer', /review:\s*resume !== null/);
  if (!/libraryLayers/.test(functionBody(source, 'canOpenDownload'))) problems.push('canOpenDownload does not read the layers');
  if (/layer === 'review'/.test(functionBody(source, 'key'))) problems.push('Escape is handled twice: the review dialog takes its own');
  for (const name of ['closeSyncPanel', 'openSettings']) {
    if (!/remoteCatalog\?\.cancelDialogs\(\)/.test(functionBody(source, name))) problems.push(`${name} leaves the catalog dialogs open`);
  }
  return problems;
};

const APP_REVIEW_FIXTURE = [
  'function canOpenDownload(): boolean {',
  '  const layer = topLibraryLayer(libraryLayers); return layer === null;',
  '  }',
  'async function openExisting(book) {',
  '  const flow = reviewFlow(session); const generation = flow.generation();',
  '  const result = await session.loadResumeReview(book.id, flow);',
  '  if (!flow.isCurrent(generation)) return;',
  '  if (!(\'kind\' in result)) {',
  '    switch (result.offer) {',
  "      case 'none': break;",
  "      case 'single-remote':",
  "      case 'multiple': resume = { book, result, session, flow }; return;",
  '    }',
  '  }',
  '  }',
  'function keepLocalPosition() { void openChosen(book); }',
  'function escapeInner(): boolean { if (resumeAdopting) return true; if (resume) { void cancelResume(); return true; } return false; }',
  'function goBack() { switch (x) { case \'review\': escapeInner(); break; } }',
  'function key(event) { if (!current) { return; } }',
  'function closeSyncPanel() { remoteCatalog?.cancelDialogs(); syncPanelOpen = false; }',
  'function openSettings() { remoteCatalog?.cancelDialogs(); settingsOpen = true; }',
  'const libraryLayers = $derived({ review: resume !== null });',
  '<ResumeReview result={resume.result} confirm={confirmResume} keepLocal={keepLocalPosition} cancel={cancelResume} />',
].join('\n');

describe('App review wiring source policy: checkers fail on a seeded violation', () => {
  it('the clean fixture passes', () => {
    expect(checkAppReviews(APP_REVIEW_FIXTURE)).toEqual([]);
  });

  it.each<[string, string]>([
    ['the old boolean flag', APP_REVIEW_FIXTURE.replace('switch (result.offer)', 'if (result.requiresChoice) switch (result.offer)')],
    ['an unhandled single-remote offer', APP_REVIEW_FIXTURE.replace("case 'single-remote':\n", '')],
    ['a late result applied', APP_REVIEW_FIXTURE.replace('if (!flow.isCurrent(generation)) return;', '')],
    ['a dialog[open] query', APP_REVIEW_FIXTURE + "\ndocument.querySelector('dialog[open]');"],
    ['Back during a pending adoption', APP_REVIEW_FIXTURE.replace('if (resumeAdopting) return true; ', '')],
    ['Back without the review layer', APP_REVIEW_FIXTURE.replace("case 'review': escapeInner(); break;", '')],
    ['no explicit review layer', APP_REVIEW_FIXTURE.replace('review: resume !== null', 'review: false')],
    ['a download gate without layers', APP_REVIEW_FIXTURE.replace('topLibraryLayer(libraryLayers)', 'null')],
    ['Escape handled twice', APP_REVIEW_FIXTURE.replace('if (!current) { return; }', "if (!current) { if (topLibraryLayer(libraryLayers) === null) return; const layer = 'x'; if (layer === 'review') return; }").replace("const layer = 'x'; if (layer === 'review')", "const layer = 'x'; if (layer === 'review')")],
    ['catalog dialogs left open by the panel', APP_REVIEW_FIXTURE.replace('function closeSyncPanel() { remoteCatalog?.cancelDialogs();', 'function closeSyncPanel() {')],
    ['catalog dialogs left open by Settings', APP_REVIEW_FIXTURE.replace('function openSettings() { remoteCatalog?.cancelDialogs();', 'function openSettings() {')],
    ['start from the beginning adopting', APP_REVIEW_FIXTURE.replace('function keepLocalPosition() {', 'function keepLocalPosition() { session.confirmResumeAdoption({});')],
  ])('%s', (_label, fixture) => {
    expect(checkAppReviews(fixture)).not.toEqual([]);
  });
});

describe('App review wiring source policy: real tree', () => {
  it('App.svelte offers the review by the session offer and keeps one layer stack', () => {
    expect(checkAppReviews(read('src/App.svelte'))).toEqual([]);
  });
});

/** A note that waits on the canon must name the bible section it waits on; a bare note is stale (FR-42). */
const checkCanonGapsCiteBible: Checker = (source) =>
  (source.match(/CANON GAP:?[^\n]*/g) ?? []).filter((note) => !/bible §\d/.test(note)).map((note) => `CANON GAP without a bible section: ${note}`);

/** A touched component carries no CANON GAP (the canon now covers it) and no literal of the catalogs. */
const checkTouchedComponent = (literals: readonly string[]): Checker => (source) =>
  [...checkNoCanonGap(source), ...checkNoCatalogLiteral(literals)(source)];

/* ---- One scan over every touched component (spec sp-20261223 FR-25, FR-42): TASK-31 ---- */

const TOUCHED_COMPONENTS = [
  'SettingsPage', 'RemovedBooks', 'BookActionsSheet', 'BookCard', 'RemoteCatalog',
  'AnnotationReview', 'ResumeReview', 'ReviewDialog', 'ConfirmDialog', 'Sheet',
] as const;

describe('touched component scan: checkers fail on a seeded violation', () => {
  it.each([
    ['a stale CANON GAP', checkTouchedComponent(['Not connected']), '<!-- CANON GAP: old -->\n<p>{strings.none}</p>'],
    ['a CANON GAP without a bible section', checkCanonGapsCiteBible, '<!-- CANON GAP: no offset is given -->'],
    ['a catalog literal in markup', checkTouchedComponent(['Not connected']), '<p>Not connected</p>'],
    ['a catalog literal in script', checkTouchedComponent(['Not connected']), "const label = 'Not connected';"],
  ])('%s', (_label, checker, fixture) => {
    expect(checker(fixture)).not.toEqual([]);
  });

  it('accepts a clean component and a CANON GAP that cites the bible', () => {
    expect(checkTouchedComponent(['Not connected'])('<p>{strings.none}</p>')).toEqual([]);
    expect(checkCanonGapsCiteBible('<!-- CANON GAP: bible §6.6 gives no offset. -->')).toEqual([]);
    expect(checkCanonGapsCiteBible('')).toEqual([]);
  });
});

describe('touched component scan: real tree', () => {
  const literals = [...catalogLiterals(), ...libraryLiterals(), ...reviewLiterals()].filter((v) => v.length >= MIN_LITERAL_LENGTH);
  const scan = (name: string): string[] => checkTouchedComponent(literals)(read(`src/${name}.svelte`));

  it('names ten existing components', () => {
    expect(TOUCHED_COMPONENTS).toHaveLength(10);
    for (const name of TOUCHED_COMPONENTS) expect(existsSync(join(ROOT, `src/${name}.svelte`)), name).toBe(true);
  });

  it('every touched component is free of a stale CANON GAP and of a catalog literal', () => {
    for (const name of TOUCHED_COMPONENTS) expect(scan(name), name).toEqual([]);
  });

  it('every remaining CANON GAP in the source tree cites the bible section it waits on', () => {
    const files = sourceFiles('src').filter((p) => /\.(ts|svelte)$/.test(p) && !/\.test\.ts$/.test(p));
    for (const path of files) expect(checkCanonGapsCiteBible(read(path)), path).toEqual([]);
  });
});
