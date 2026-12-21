/* SPDX-License-Identifier: MPL-2.0 */
import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  timeout: 60000,
  // Reduced motion by default: the page turn slides for 300 ms (bible §7) and `ReaderEngine.navigate` ignores a
  // turn made while one is running, so the specs that press keys quickly assert on instant turns. The specs that
  // check motion itself (accessibility.spec.ts, "motion") ask for `no-preference`.
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure', reducedMotion: 'reduce' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: { command: 'npm run build && npm exec vite preview', url: 'http://127.0.0.1:4173', timeout: 120000 },
});
