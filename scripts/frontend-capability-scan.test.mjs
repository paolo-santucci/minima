/* SPDX-License-Identifier: MPL-2.0 */
//
// M5 guard (NFR-03, FR-02): the Obsidian file commands may be invoked from the frontend only
// inside obsidian-export.ts, and the desktop-only save dialog only in a function that first
// asks how this platform delivers a note. The guarded write works on every platform since the
// vault does (OBS-009): what gates it is the one-use token of the native side. A static source scan; it proves the call sites are gated, not that the
// native side behaves. App.svelte is part of the scanned set, so a later direct invoke fails.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GATED_FILE = 'src/lib/obsidian-export.ts';
const COMMANDS = ['choose_obsidian_note', 'write_obsidian_note', 'share_note'];
const DESKTOP_ONLY = ['choose_obsidian_note'];
const PROBE = "noteDelivery() !== 'dialog'";
const FUNCTION_START = /^(?:export\s+)?(?:async\s+)?function\s/gm;

function sourceFiles(directory) {
  return readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(relative);
    const isSource = /\.(ts|svelte)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name);
    return isSource ? [relative] : [];
  });
}

/** Start of the top-level function that contains `index`, or 0 when there is none. */
function enclosingFunctionStart(source, index) {
  let start = 0;
  for (const match of source.matchAll(FUNCTION_START)) {
    if (match.index > index) break;
    start = match.index;
  }
  return start;
}

/**
 * Returns one message per command reference that is not gated. Outside GATED_FILE every
 * reference is a violation; inside it the function around a desktop-only command must probe earlier.
 */
function findViolations(files) {
  const violations = [];
  for (const { path: file, source } of files) {
    for (const command of COMMANDS) {
      for (const match of source.matchAll(new RegExp(command, 'g'))) {
        if (file !== GATED_FILE) {
          violations.push(`${file}: ${command} referenced outside ${GATED_FILE}`);
          continue;
        }
        const start = enclosingFunctionStart(source, match.index);
        if (DESKTOP_ONLY.includes(command) && !source.slice(start, match.index).includes(PROBE)) {
          violations.push(`${file}: ${command} invoked without a preceding ${PROBE}`);
        }
      }
    }
  }
  return violations;
}

const realFiles = () => sourceFiles('src').map(file => ({
  path: file,
  source: readFileSync(path.join(ROOT, file), 'utf8'),
}));

test('detects an unconditional invoke inside the gated file', () => {
  const source = "export async function exportNow() {\n  await invoke('choose_obsidian_note', { filename });\n}\n";
  assert.equal(findViolations([{ path: GATED_FILE, source }]).length, 1);
});

test('accepts an invoke that follows the capability probe', () => {
  const source = "export async function exportNow() {\n  if (await noteDelivery() !== 'dialog') return;\n  await invoke('choose_obsidian_note');\n}\n";
  assert.deepEqual(findViolations([{ path: GATED_FILE, source }]), []);
});

test('detects a probe that only guards a different function', () => {
  const source = "export async function probe() { return await noteDelivery() !== 'dialog'; }\nexport async function exportNow() {\n  await invoke('choose_obsidian_note');\n}\n";
  assert.equal(findViolations([{ path: GATED_FILE, source }]).length, 1);
});

test('detects an invoke from another module such as App.svelte', () => {
  for (const command of COMMANDS) {
    const source = `<script lang="ts">\n  await invoke('${command}');\n</script>\n`;
    assert.equal(findViolations([{ path: 'src/App.svelte', source }]).length, 1, command);
  }
});

test('finds no ungated invoke in the real src tree', () => {
  const files = realFiles();
  assert.ok(files.some(file => file.path === GATED_FILE), 'gated file must be scanned');
  assert.ok(files.some(file => file.path === 'src/App.svelte'), 'App.svelte must be scanned');
  assert.deepEqual(findViolations(files), []);
});

test('fails the real tree once a violation is seeded into App.svelte', () => {
  const seeded = realFiles().map(file => file.path === 'src/App.svelte'
    ? { ...file, source: file.source + "\nawait invoke('write_obsidian_note');\n" }
    : file);
  assert.equal(findViolations(seeded).length, 1);
});
