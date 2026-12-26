/* SPDX-License-Identifier: MPL-2.0 */
/* Progressive enhancement: without this file every text of the site still reads. */

const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** The sample page: a tap calls the controls, the next one sends them away. */
function wireReader(reader) {
  const tap = reader.querySelector('[data-reader-tap]');
  const show = (shown) => {
    reader.classList.toggle('controls-shown', shown);
    tap.setAttribute('aria-label', shown ? tap.dataset.hide : tap.dataset.show);
  };

  tap.hidden = false;
  document.querySelector('[data-reader-hint]').hidden = false;

  // Once, on arrival: the controls are there, then they leave the page to the text.
  let leaving = 0;
  if (!calm.matches) {
    show(true);
    leaving = setTimeout(() => show(false), 1800);
  }
  tap.addEventListener('click', () => {
    clearTimeout(leaving);
    show(!reader.classList.contains('controls-shown'));
  });
}

const APPEARANCE_KEY = 'minima-site-appearance';

/** Paper, Night and E-ink for the whole site; no choice means the device's scheme. */
function wireAppearances(fieldset) {
  const root = document.documentElement;
  const current = root.dataset.appearance ?? '';
  for (const input of fieldset.querySelectorAll('input')) input.checked = input.value === current;
  fieldset.disabled = false;

  fieldset.addEventListener('change', ({ target }) => {
    if (target.value) root.dataset.appearance = target.value;
    else delete root.dataset.appearance;
    try {
      if (target.value) localStorage.setItem(APPEARANCE_KEY, target.value);
      else localStorage.removeItem(APPEARANCE_KEY);
    } catch { /* Storage is blocked: the choice lasts for this page only. */ }
  });
}

const WORDS_PER_MINUTE = 225;

/** The status line of the app, for a page of the site: the reading time left below the fold. */
function wireStatus(line) {
  const text = document.querySelector('.text');
  const words = text.innerText.trim().split(/\s+/).length;
  const update = () => {
    const { top, height } = text.getBoundingClientRect();
    const left = Math.min(1, Math.max(0, (top + height - innerHeight) / height));
    const minutes = Math.ceil(left * words / WORDS_PER_MINUTE);
    line.textContent = minutes ? line.dataset.left.replace('{n}', minutes) : line.dataset.end;
  };
  line.hidden = false;
  update();
  addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
}

const wire = (selector, connect) => document.querySelectorAll(selector).forEach(connect);
wire('[data-reader]', wireReader);
wire('[data-appearances]', wireAppearances);
wire('[data-status]', wireStatus);
