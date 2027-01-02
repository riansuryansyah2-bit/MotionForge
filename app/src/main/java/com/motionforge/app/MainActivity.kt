package com.motionforge.app

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewAssetLoader

class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var webAppBridge: WebAppBridge
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val audioPickerRequest = 7401

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val requestUrl = request?.url ?: return null
                    return assetLoader.shouldInterceptRequest(requestUrl)
                }

                override fun onPageFinished(view: WebView, url: String) {
                    super.onPageFinished(view, url)
                    // The page's message listener is installed by app.js before this callback.
                    webAppBridge.initializeBinaryTransport(view)
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView?,
                    callback: ValueCallback<Array<Uri>>?,
                    params: FileChooserParams?
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    return try {
                        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "audio/*"
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        }
                        startActivityForResult(intent, audioPickerRequest)
                        true
                    } catch (_: Exception) {
                        filePathCallback?.onReceiveValue(null)
                        filePathCallback = null
                        false
                    }
                }
            }
            webAppBridge = WebAppBridge(this@MainActivity)
            addJavascriptInterface(webAppBridge, "AndroidBridge")
            // Serve local assets from a stable HTTPS origin so ES module imports
            // (Three.js WebGPU/WebGL) work reliably in Android WebView.
            loadUrl("https://appassets.androidplatform.net/assets/web/index.html")
        }

        // Beri jarak dari status bar dan tombol navigasi.
        val root = FrameLayout(this)
        root.fitsSystemWindows = true
        root.setBackgroundColor(Color.rgb(11, 12, 16))
        root.addView(webView)
        setContentView(root)
    }

    @Deprecated("Deprecated in Android API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != audioPickerRequest) return

        val callback = filePathCallback ?: return
        filePathCallback = null
        if (resultCode != RESULT_OK || data == null) {
            callback.onReceiveValue(null)
            return
        }

        val selected = ArrayList<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) selected.add(clip.getItemAt(i).uri)
        }
        if (selected.isEmpty()) data.data?.let(selected::add)
        callback.onReceiveValue(if (selected.isEmpty()) null else selected.toTypedArray())
    }

    @Deprecated("Deprecated in Android API")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack()
        else super.onBackPressed()
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        if (::webAppBridge.isInitialized) webAppBridge.closeBinaryTransport()
        if (::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}
