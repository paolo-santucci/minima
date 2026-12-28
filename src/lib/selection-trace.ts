/* SPDX-License-Identifier: MPL-2.0 */
/** TEMPORARY diagnosis overlay for the page shift while selecting. Never merge. */
let box: HTMLElement | undefined;
let last = '', count = 0; const lines: string[] = [];
const t0 = performance.now();
export function trace(kind: string, detail = '') {
  if (!box) { box = document.createElement('pre'); box.style.cssText = 'position:fixed;top:44px;left:0;right:0;margin:0;z-index:99999;pointer-events:none;font:8px/9px monospace;color:#b00;background:#fffc;white-space:pre-wrap;max-height:48vh;overflow:hidden'; document.body.append(box); }
  const at = Math.round(performance.now() - t0) / 1000;
  if (kind === last) { count++; const open = lines.length - 1; lines[open] = lines[open]!.replace(/ ….*$/, '') + ` … ×${count} ${at.toFixed(2)} ${detail}`; }
  else { last = kind; count = 1; lines.push(`${at.toFixed(2)} ${kind} ${detail}`); }
  while (lines.length > 40) lines.shift();
  box.textContent = lines.join('\n');
}
export function traceDocument(doc: Document, start: () => number, size: () => number) {
  const pos = () => (start() / size()).toFixed(2);
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) doc.addEventListener(type, e => {
    const t = (e as TouchEvent).changedTouches[0]; trace(type, `${Math.round(t?.screenX ?? -1)},${Math.round(t?.screenY ?? -1)} pg${pos()} c${e.cancelable ? 1 : 0}`); }, { capture: true, passive: true });
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'selectstart']) doc.addEventListener(type, () => trace(type, 'pg' + pos()), { capture: true });
  doc.addEventListener('selectionchange', () => {
    const s = doc.getSelection(); const f = doc.defaultView?.frameElement?.getBoundingClientRect();
    let where = '';
    if (s?.rangeCount) { const r = Array.from(s.getRangeAt(0).getClientRects()); const a = r[0], b = r[r.length - 1]; if (a && b && f) where = `${Math.round(a.left + f.left)},${Math.round(a.top + f.top)}>${Math.round(b.right + f.left)},${Math.round(b.bottom + f.top)}`; }
    { const r = s?.rangeCount ? Array.from(s.getRangeAt(0).getClientRects()).at(-1) : undefined; if (r && f) traceHandle(r.right + f.left, r.bottom + f.top); }
    trace('sel', `${s?.toString().length} f${s?.focusOffset} ${where} pg${pos()}`); });
}

let targets: HTMLElement | undefined;
/** Says in the accessible text where the end handle is and where to drag it, in the units Maestro takes. */
export function traceHandle(right: number, bottom: number) {
  const android = /Android/.test(navigator.userAgent); const k = android ? devicePixelRatio : 1;
  const top = android ? 0 : 0; const at = (x: number, y: number) => `${Math.round(x * k)},${Math.round((y + top) * k)}`;
  if (!targets) { targets = document.createElement('p'); targets.style.cssText = 'position:fixed;top:26px;left:0;margin:0;z-index:99999;pointer-events:none;font:8px monospace;color:#00b'; document.body.append(targets); }
  targets.textContent = ['HANDLE', android ? at(right + 10, bottom + 10) : at(right + 1, bottom + 4), at(innerWidth * .7, innerHeight * .72), at(innerWidth - 2, innerHeight * .75), at(innerWidth * .6, innerHeight - 20), at(innerWidth * .4, innerHeight * .4)].join(' ');
}
