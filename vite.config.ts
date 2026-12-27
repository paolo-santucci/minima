/* SPDX-License-Identifier: MPL-2.0 */
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath, URL } from 'node:url';
import { zipWithoutEncryption } from './scripts/zip-without-encryption.mjs';

const policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' blob: data:; font-src 'self' blob: data:; frame-src blob:; media-src blob: data:; connect-src 'self' ws://127.0.0.1:1420; object-src 'none'; base-uri 'none'; form-action 'none'";
export default defineConfig({
  plugins: [svelte(), zipWithoutEncryption()],
  resolve: { alias: { '@foliate': fileURLToPath(new URL('./vendor/foliate-js', import.meta.url)) } },
  test: { setupFiles: ['src/test-language.ts'] },
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true, headers: { 'Content-Security-Policy': policy } },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, headers: { 'Content-Security-Policy': policy.replace(' ws://127.0.0.1:1420', '') } },
});
