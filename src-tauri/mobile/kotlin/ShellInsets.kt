// SPDX-License-Identifier: MPL-2.0
package io.github.paolosantucci.minima

import android.annotation.SuppressLint
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The edges of the page that the system bars and the display cutout cover, because the WebView can
 * leave the bars out of `env(safe-area-inset-*)`. The page asks with `MinimaInsets.request()` and
 * gets a `minima-insets` window event, then one more at each change. `src/lib/shell-insets.ts` is the
 * other half of this contract. The on-screen keyboard is not an inset: it lies over the page.
 *
 * The interface is visible to every frame of the WebView, so it takes and returns nothing.
 */
class ShellInsets {
  private var webView: WebView? = null

  /** Before the page loads, because an interface added later is only seen by the next page. */
  @SuppressLint("JavascriptInterface")
  fun attach(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(this, "MinimaInsets")
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      report(webView, insets)
      // The listener stands in for the WebView's own handling, which still has to happen.
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }

  @JavascriptInterface
  fun request() {
    val page = webView ?: return
    page.post { ViewCompat.getRootWindowInsets(page)?.let { report(page, it) } }
  }

  private fun report(page: WebView, insets: WindowInsetsCompat) {
    val covered =
      insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val density = page.resources.displayMetrics.density
    fun css(pixels: Int) = pixels / density
    page.evaluateJavascript(
      "window.dispatchEvent(new CustomEvent('minima-insets', { detail: { " +
        "top: ${css(covered.top)}, right: ${css(covered.right)}, " +
        "bottom: ${css(covered.bottom)}, left: ${css(covered.left)} } }))",
      null,
    )
  }
}
