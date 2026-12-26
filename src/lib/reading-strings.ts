/* SPDX-License-Identifier: MPL-2.0 */
/** English and Italian entries for the reading layout and the volume keys (bible §6.5, §10). */
import { UI_LANGUAGE, type UiLanguage } from './strings';

export interface ReadingStrings {
  layout: string; pages: string; scroll: string;
  /** Why Scroll cannot be chosen in the E-ink appearance. */
  scrollUnavailable: string;
  volumeKeys: string;
}

export const READING_CATALOG: Record<UiLanguage, ReadingStrings> = {
  en: {
    layout: 'Layout', pages: 'Pages', scroll: 'Scroll',
    scrollUnavailable: 'Not available in E-ink',
    volumeKeys: 'Volume keys turn pages',
  },
  it: {
    layout: 'Disposizione', pages: 'Pagine', scroll: 'Scorrimento',
    scrollUnavailable: 'Non disponibile in E-ink',
    volumeKeys: 'Cambia pagina con i tasti volume',
  },
};

export const readingStrings: ReadingStrings = READING_CATALOG[UI_LANGUAGE];
