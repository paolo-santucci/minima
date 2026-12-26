/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import { mount } from 'svelte';
import App from './App.svelte';
import { followInputModality } from './lib/input-modality';
import { CHROME_FACES, fontFaceCSS } from './lib/reading-fonts';
import { followShellInsets } from './lib/shell-insets';
import { UI_LANGUAGE } from './lib/ui-language';
import './style.css';
// The page serif for the chrome's book titles and marks (bible §5), as 'minima Literata': the
// faces the publication frame gets and the semibold of the titles (SIL OFL 1.1). The app document may load them
// from its own origin, so no blob URL is needed here.
const fonts = document.createElement('style');
fonts.textContent = fontFaceCSS(CHROME_FACES);
document.head.append(fonts);
const target = document.getElementById('app');
if (!target) throw new Error('Missing application root');
// Screen readers and hyphenation read the chrome in the language it is written in.
document.documentElement.lang = UI_LANGUAGE;
followInputModality(document.documentElement);
followShellInsets(window, document.documentElement);
mount(App, { target });
