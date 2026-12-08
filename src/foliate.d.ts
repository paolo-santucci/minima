/* SPDX-License-Identifier: MPL-2.0 */
declare module '@foliate/view.js' {
  export const makeBook: (file: File) => Promise<import('./lib/engine').Publication>;
}
declare module '@foliate/overlayer.js' {
  export class Overlayer { static highlight(rects: unknown, options?: { color?: string }): unknown }
}
