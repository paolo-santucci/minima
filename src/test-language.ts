// SPDX-License-Identifier: MPL-2.0
/** Tests read the English interface whatever the language of the computer that runs them. */
Object.defineProperty(globalThis, 'navigator', {
  configurable: true, writable: true, value: { language: 'en-US', languages: ['en-US'] },
});
