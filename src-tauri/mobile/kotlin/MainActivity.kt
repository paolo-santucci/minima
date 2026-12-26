// SPDX-License-Identifier: MPL-2.0
package io.github.paolosantucci.minima

import android.os.Bundle
import android.view.KeyEvent
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

/**
 * The application's activity. `scripts/native/android.sh` copies it over the one `tauri android init`
 * generates: it adds the volume keys to the template and nothing else.
 */
class MainActivity : TauriActivity() {
  private val volumeKeys = VolumeKeys()

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    volumeKeys.attach(webView)
  }

  // Ahead of the WebView, which would otherwise have the key and never show it to the page.
  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    volumeKeys.handle(event) || super.dispatchKeyEvent(event)
}
