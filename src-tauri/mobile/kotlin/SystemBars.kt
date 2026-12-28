// SPDX-License-Identifier: MPL-2.0
package io.github.paolosantucci.minima

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Color
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/** Behind the navigation icons of Android 7, which are always light. */
private val OLD_NAVIGATION_SCRIM = Color.argb(0x80, 0x1b, 0x1b, 0x1b)

/**
 * The status and navigation bars, transparent over the page, with icons that contrast with it. The
 * page says whether it is dark with `MinimaSystemBars.darkPage(true)`, because its appearance can
 * differ from the theme of the phone. `src/lib/system-bars.ts` is the other half of this contract.
 *
 * The styles are explicit on purpose: `SystemBarStyle.auto`, the default, follows the theme of the
 * phone and lets the system draw a translucent band behind the navigation bar.
 *
 * The page also hides both bars while a book is read, with `MinimaSystemBars.hide(true)`. A swipe
 * from the edge shows them for a moment over the page, which is not told and does not move.
 *
 * The interface is visible to every frame of the WebView, so it carries two booleans and returns
 * nothing: the most a hostile frame could do is make the icons hard to see, or hide bars that a
 * swipe brings back.
 */
class SystemBars(private val activity: ComponentActivity) {
  /** Before the page has said anything, the theme of the phone is the best guess. */
  fun followPhone() {
    val night = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    show(night == Configuration.UI_MODE_NIGHT_YES)
  }

  /** Before the page loads, because an interface added later is only seen by the next page. */
  @SuppressLint("JavascriptInterface")
  fun attach(webView: WebView) {
    webView.addJavascriptInterface(this, "MinimaSystemBars")
  }

  @JavascriptInterface
  fun darkPage(dark: Boolean) {
    activity.runOnUiThread { show(dark) }
  }

  @JavascriptInterface
  fun hide(hidden: Boolean) {
    activity.runOnUiThread {
      val window = activity.window
      val bars = WindowCompat.getInsetsController(window, window.decorView)
      bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (hidden) bars.hide(WindowInsetsCompat.Type.systemBars())
      else bars.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  private fun show(dark: Boolean) {
    val style =
      if (dark) SystemBarStyle.dark(Color.TRANSPARENT)
      else SystemBarStyle.light(Color.TRANSPARENT, OLD_NAVIGATION_SCRIM)
    activity.enableEdgeToEdge(style, style)
  }
}
