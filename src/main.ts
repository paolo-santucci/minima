/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import { mount } from 'svelte';
import App from './App.svelte';
import { BUNDLED_FACES, fontFaceCSS } from './lib/reading-fonts';
import './style.css';
// The page serif for the chrome's book titles and marks (bible §5), as 'minima Literata': the
// same bundled faces the publication frame gets (SIL OFL 1.1). The app document may load them
// from its own origin, so no blob URL is needed here.
const fonts = document.createElement('style');
fonts.textContent = fontFaceCSS(BUNDLED_FACES);
document.head.append(fonts);
const target = document.getElementById('app');
if (!target) throw new Error('Missing application root');
mount(App, { target });
