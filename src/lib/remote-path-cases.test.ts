// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import cases from '../../src-tauri/src/remote_path_cases.json';
import { isDiscoverableEpubPath, isSafeRemotePath } from './safe-path';

/**
 * The native twin is `remote_discovery::is_safe_remote_path` and
 * `is_discoverable_epub_path`. Both run this one table, so a path is accepted or
 * refused identically in the WebView and in Rust.
 */
describe('remote path parity table', () => {
  it('is not empty', () => {
    expect(cases.length).toBeGreaterThan(30);
  });

  it.each(cases.map((entry) => [JSON.stringify(entry.path), entry] as const))(
    '%s',
    (_label, entry) => {
      expect(isSafeRemotePath(entry.path)).toBe(entry.safe);
      expect(isDiscoverableEpubPath(entry.path)).toBe(entry.discoverable);
    },
  );
});
