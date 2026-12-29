package com.motionforge.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.webkit.JavascriptInterface

class WebAppBridge(context: Context) {
    private val appContext = context.applicationContext

    @JavascriptInterface
    fun getClipboardText(): String {
        return try {
            val clipboard = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            if (!clipboard.hasPrimaryClip()) return ""
            val clip: ClipData = clipboard.primaryClip ?: return ""
            if (clip.itemCount == 0) return ""
            clip.getItemAt(0).coerceToText(appContext)?.toString() ?: ""
        } catch (_: Exception) {
            ""
        }
    }
}
