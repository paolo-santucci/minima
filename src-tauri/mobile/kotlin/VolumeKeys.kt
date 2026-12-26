// SPDX-License-Identifier: MPL-2.0
package io.github.paolosantucci.minima

import android.annotation.SuppressLint
import android.view.KeyEvent
import android.webkit.JavascriptInterface
import android.webkit.WebView

/**
 * The volume keys as page keys (docs/canon/ui-design-bible.md §6.5, §9.3). The page asks for them
 * with `MinimaVolumeKeys.capture(true)` and gets each press as a `minima-volume-key` window event;
 * while it does not ask, they change the volume as usual. `src/lib/volume-keys.ts` is the other half
 * of this contract.
 *
 * The interface is visible to every frame of the WebView, so it carries one boolean and returns
 * nothing: the most a hostile frame could do is take the keys or give them back.
 */
class VolumeKeys {
  // Written by the WebView's JavaScript thread, read by the UI thread.
  @Volatile private var captured = false
  private var webView: WebView? = null
  /** The keys whose press was taken: their release is taken too, whatever the page asked since. */
  private val held = mutableSetOf<Int>()

  /** Before the page loads, because an interface added later is only seen by the next page. */
  @SuppressLint("JavascriptInterface")
  fun attach(webView: WebView) {
    captured = false
    this.webView = webView
    webView.addJavascriptInterface(this, "MinimaVolumeKeys")
  }

  @JavascriptInterface
  fun capture(on: Boolean) {
    captured = on
  }

  /** Whether the event was a volume key taken for the page. Called on the UI thread. */
  fun handle(event: KeyEvent): Boolean {
    val key = when (event.keyCode) {
      KeyEvent.KEYCODE_VOLUME_UP -> "up"
      KeyEvent.KEYCODE_VOLUME_DOWN -> "down"
      else -> return false
    }
    if (event.action != KeyEvent.ACTION_DOWN) return held.remove(event.keyCode)
    val page = webView
    if (!captured || page == null) return false
    held.add(event.keyCode)
    page.evaluateJavascript(
      "window.dispatchEvent(new CustomEvent('minima-volume-key', { detail: '$key' }))",
      null,
    )
    return true
  }
}
