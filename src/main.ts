/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import { mount } from 'svelte';
import App from './App.svelte';
import './style.css';
const target = document.getElementById('app');
if (!target) throw new Error('Missing application root');
mount(App, { target });
