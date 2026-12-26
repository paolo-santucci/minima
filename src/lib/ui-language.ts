/* SPDX-License-Identifier: MPL-2.0 */

/** The languages the interface is written in (owner decision 17). */
export type UiLanguage = 'en' | 'it';

/**
 * The interface language for a device's preferred languages, most preferred first: the first one
 * minima is written in, whatever its region, and English when there is none.
 */
export function preferredUiLanguage(preferred: readonly string[]): UiLanguage {
  for (const tag of preferred) {
    const language = tag.toLowerCase().split('-')[0];
    if (language === 'en' || language === 'it') return language;
  }
  return 'en';
}

/** Chosen once at start: a change of the device language applies the next time minima opens. */
export const UI_LANGUAGE: UiLanguage =
  preferredUiLanguage(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]);

/** Counted nouns. Only the `one` and `other` plural categories are reachable for the sizes minima counts. */
export function counter(language: UiLanguage, one: string, other: string): (count: number) => string {
  const rules = new Intl.PluralRules(language);
  return (count) => `${count} ${rules.select(count) === 'one' ? one : other}`;
}
