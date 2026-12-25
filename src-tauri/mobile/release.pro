# SPDX-License-Identifier: MPL-2.0
# Rules for the shrinker, which runs in release builds only. Copied into the
# generated Android project by .github/workflows/store-release.yml.

# Methods the page calls by name; nothing in the Kotlin code refers to them.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
