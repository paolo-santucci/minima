/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import { mount } from 'svelte';
import App from './App.svelte';
// The page serif for the chrome's book titles and marks (bible §5); SIL OFL 1.1.
import '@fontsource/literata/400.css';
import '@fontsource/literata/400-italic.css';
import '@fontsource/literata/600.css';
import './style.css';
const target = document.getElementById('app');
if (!target) throw new Error('Missing application root');
mount(App, { target });
