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
    trace('sel', `${s?.toString().length} f${s?.focusOffset} ${where} pg${pos()}`); });
}
