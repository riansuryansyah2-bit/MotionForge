package com.motionforge.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.StatFs
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.net.Uri
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebMessagePortCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.OutputStream
import java.io.File
import java.io.FileOutputStream

class WebAppBridge(context: Context) {
    private val appContext = context.applicationContext
    private val lock = Any()
    private val videoEncoder = VideoEncoder(appContext)
    private val audioMuxer = AudioMuxer(appContext)
    private var pendingWav: File? = null
    private var pendingVideo: File? = null
    private var wavStream: FileOutputStream? = null
    private var exportFileName = "MotionForge-export.mp4"
    @Volatile private var nativeEncoderError: String = ""

    @JavascriptInterface
    fun checkExportStorage(durationSeconds: Double, bitrate: Int, withAudio: Boolean): String {
        return try {
            require(durationSeconds.isFinite() && durationSeconds > 0.0) {
                "Durasi ekspor harus lebih besar dari nol."
            }
            require(bitrate > 0) { "Bitrate ekspor tidak valid." }

            val videoBytes = kotlin.math.ceil(durationSeconds * bitrate.toDouble() / 8.0)
            val audioBytes = if (withAudio) kotlin.math.ceil(durationSeconds * 192_000.0 / 8.0) else 0.0
            val outputBytesDouble = videoBytes + audioBytes
            require(outputBytesDouble.isFinite() &&
                outputBytesDouble <= Long.MAX_VALUE.toDouble() / 3.0
            ) { "Perkiraan ukuran ekspor terlalu besar untuk diperiksa dengan aman." }

            val outputBytes = outputBytesDouble.toLong()
            val headroom = maxOf(16L * 1024 * 1024, outputBytes / 5)
            val downloadRequired = Math.addExact(outputBytes, headroom)
            val cacheRequired = Math.addExact(Math.multiplyExact(outputBytes, 3L), headroom)
            val cacheAvailable = StatFs(appContext.cacheDir.absolutePath).availableBytes
            val downloadsDirectory = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            val downloadsAvailable = StatFs(downloadsDirectory.absolutePath).availableBytes

            if (cacheAvailable < cacheRequired || downloadsAvailable < downloadRequired) {
                nativeEncoderError = "Penyimpanan tidak mencukupi. Perkiraan kebutuhan: " +
                    "${formatStorageBytes(cacheRequired)} ruang kerja dan " +
                    "${formatStorageBytes(downloadRequired)} di Downloads; tersedia " +
                    "${formatStorageBytes(cacheAvailable)} dan ${formatStorageBytes(downloadsAvailable)}."
                "ERROR:$nativeEncoderError"
            } else {
                nativeEncoderError = ""
                "OK:${formatStorageBytes(outputBytes)}"
            }
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal memeriksa kapasitas penyimpanan."
            "ERROR:$nativeEncoderError"
        }
    }

    private fun formatStorageBytes(bytes: Long): String =
        String.format("%.1f MiB", bytes / (1024.0 * 1024.0))

    // WebMessagePort callbacks run on a dedicated handler thread so H.264 writes
    // and ACK generation never block the WebView UI thread.
    private val binaryThread = HandlerThread("MotionForge-BinaryPort").apply { start() }
    private val binaryHandler = Handler(binaryThread.looper)
    @Volatile private var binaryPort: WebMessagePortCompat? = null
    @Volatile private var binaryTransportAvailable = false
    private val binaryStateLock = Any()
    private var binaryExportActive = false
    private var expectedBinarySequence = 0
    private var lastBinarySequence = -1
    private var lastBinaryAckCount = 0
    private var binarySamplesWritten = 0

    private var pendingUri: android.net.Uri? = null
    private var pendingStream: OutputStream? = null

    /** Called on the WebView/UI thread after the packaged page has loaded. */
    fun initializeBinaryTransport(webView: WebView): Boolean {
        val requiredFeatures = arrayOf(
            WebViewFeature.CREATE_WEB_MESSAGE_CHANNEL,
            WebViewFeature.POST_WEB_MESSAGE,
            WebViewFeature.WEB_MESSAGE_PORT_POST_MESSAGE,
            WebViewFeature.WEB_MESSAGE_PORT_SET_MESSAGE_CALLBACK,
            WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER
        )
        if (requiredFeatures.any { !WebViewFeature.isFeatureSupported(it) }) {
            binaryTransportAvailable = false
            return false
        }

        return try {
            val ports = WebViewCompat.createWebMessageChannel(webView)
            val nativePort = ports[0]
            val javascriptPort = ports[1]
            nativePort.setWebMessageCallback(binaryHandler,
                object : WebMessagePortCompat.WebMessageCallbackCompat() {
                    override fun onMessage(port: WebMessagePortCompat, message: WebMessageCompat) {
                        handleBinaryPortMessage(port, message)
                    }
                }
            )

            val oldPort = binaryPort
            binaryPort = nativePort
            try { oldPort?.close() } catch (_: Throwable) {}
            binaryTransportAvailable = true
            WebViewCompat.postWebMessage(
                webView,
                WebMessageCompat("MOTIONFORGE_BINARY_V1", arrayOf(javascriptPort)),
                Uri.parse("*")
            )
            true
        } catch (t: Throwable) {
            binaryTransportAvailable = false
            nativeEncoderError = t.message ?: "Kanal transfer binary tidak tersedia."
            false
        }
    }

    @JavascriptInterface
    fun isBinaryTransportAvailable(): Boolean = binaryTransportAvailable

    private fun handleBinaryPortMessage(port: WebMessagePortCompat, message: WebMessageCompat) {
        try {
            if (message.type == WebMessageCompat.TYPE_STRING) {
                when (message.data) {
                    "READY" -> port.postMessage(WebMessageCompat("READY_ACK"))
                    else -> port.postMessage(WebMessageCompat("ERR|-1|Pesan kontrol tidak dikenal"))
                }
                return
            }
            if (message.type != WebMessageCompat.TYPE_ARRAY_BUFFER) {
                port.postMessage(WebMessageCompat("ERR|-1|Tipe pesan bukan ArrayBuffer"))
                return
            }

            val packet = message.arrayBuffer
            if (packet.size < 6) {
                port.postMessage(WebMessageCompat("ERR|-1|Header paket binary tidak lengkap"))
                return
            }
            val input = java.nio.ByteBuffer.wrap(packet).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            val sequence = input.int
            val sampleCount = input.short.toInt() and 0xffff
            if (sampleCount !in 1..64 || !input.hasRemaining()) {
                port.postMessage(WebMessageCompat("ERR|$sequence|Jumlah sample paket tidak valid"))
                return
            }

            synchronized(binaryStateLock) {
                if (!binaryExportActive) {
                    port.postMessage(WebMessageCompat("ERR|$sequence|Sesi ekspor binary tidak aktif"))
                    return
                }
                if (sequence == lastBinarySequence) {
                    // Idempotent duplicate handling: ACK again, never write samples twice.
                    port.postMessage(WebMessageCompat("ACK|$sequence|$lastBinaryAckCount"))
                    return
                }
                if (sequence != expectedBinarySequence) {
                    port.postMessage(WebMessageCompat("ERR|$sequence|Urutan paket tidak sesuai; expected=$expectedBinarySequence"))
                    return
                }

                val payloadOffset = input.position()
                val payloadLength = input.remaining()
                val written = videoEncoder.writeEncodedBatch(packet, payloadOffset, payloadLength)
                if (written != sampleCount) {
                    nativeEncoderError = "Paket H.264 binary gagal ditulis ($written/$sampleCount sample)."
                    port.postMessage(WebMessageCompat("ERR|$sequence|${nativeEncoderError}"))
                    return
                }

                lastBinarySequence = sequence
                lastBinaryAckCount = written
                expectedBinarySequence++
                binarySamplesWritten += written
                port.postMessage(WebMessageCompat("ACK|$sequence|$written"))
            }
        } catch (t: Throwable) {
            nativeEncoderError = t.message ?: "Gagal memproses paket H.264 binary."
            try { port.postMessage(WebMessageCompat("ERR|-1|${nativeEncoderError.replace('|', '/')}")) } catch (_: Throwable) {}
        }
    }

    fun closeBinaryTransport() {
        binaryTransportAvailable = false
        synchronized(binaryStateLock) { binaryExportActive = false }
        try { binaryPort?.close() } catch (_: Throwable) {}
        binaryPort = null
        try { binaryThread.quitSafely() } catch (_: Throwable) {}
    }

    @JavascriptInterface
    fun startNativeVideoEncoder(width: Int, height: Int, fps: Int, bitrate: Int, fileName: String): String {
        return try {
            nativeEncoderError = ""
            exportFileName = fileName
            videoEncoder.start(width, height, fps, bitrate, fileName)
        } catch (e: OutOfMemoryError) {
            videoEncoder.cancel()
            nativeEncoderError = "Memori perangkat tidak cukup untuk menyiapkan encoder video."
            "ERROR:" + nativeEncoderError
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal memulai encoder Android."
            "ERROR:" + nativeEncoderError
        }
    }

    @JavascriptInterface
    fun startWebCodecsVideo(width: Int, height: Int, fps: Int, fileName: String): Boolean {
        return try {
            nativeEncoderError = ""
            exportFileName = fileName
            videoEncoder.startExternal(width, height, fps, fileName)
            synchronized(binaryStateLock) {
                binaryExportActive = true
                expectedBinarySequence = 0
                lastBinarySequence = -1
                lastBinaryAckCount = 0
                binarySamplesWritten = 0
            }
            true
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menyiapkan MP4."
            false
        }
    }

    @JavascriptInterface
    fun writeWebCodecsBatch(base64Data: String): Int {
        return try {
            val count = videoEncoder.writeEncodedBatch(base64Data)
            if (count < 0) nativeEncoderError = "Data batch H.264 tidak valid atau gagal ditulis."
            count
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menulis batch frame H.264."
            -1
        }
    }

    @JavascriptInterface
    fun writeWebCodecsChunk(base64Data: String, timestampUs: Long, keyFrame: Boolean): Boolean {
        return try {
            val ok = videoEncoder.writeEncoded(base64Data, timestampUs, keyFrame)
            if (!ok) nativeEncoderError = "Data video H.264 tidak dikenali."
            ok
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menulis frame."
            false
        }
    }

    @JavascriptInterface
    fun beginNativeFrame(): Boolean {
        return try { videoEncoder.beginFrame() } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menyiapkan frame."
            false
        } catch (_: OutOfMemoryError) {
            nativeEncoderError = "Memori perangkat tidak cukup untuk menyiapkan frame video."
            false
        }
    }

    @JavascriptInterface
    fun writeNativeFrameChunk(base64Data: String): Boolean {
        return try { videoEncoder.writeFrameChunk(base64Data) } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal mengirim data frame."
            false
        }
    }

    @JavascriptInterface
    fun submitNativeFrame(timestampUs: Long): Boolean {
        return try {
            val ok = videoEncoder.submitFrame(timestampUs)
            if (!ok && nativeEncoderError.isBlank()) nativeEncoderError = "Encoder menolak frame."
            ok
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal mengenkode frame."
            false
        }
    }

    @JavascriptInterface
    fun finishNativeVideoEncoder(): Boolean {
        return try {
            // Use the same lock order as binary packet handling (state -> encoder).
            // Once finalization starts, no later port callback can enter the muxer.
            val ok = synchronized(binaryStateLock) {
                binaryExportActive = false
                videoEncoder.finish()
            }
            if (!ok) {
                if (nativeEncoderError.isBlank()) {
                    nativeEncoderError = "Video gagal disimpan."
                }
                videoEncoder.cancel()
            }
            ok
        } catch (e: Exception) {
            synchronized(binaryStateLock) { binaryExportActive = false }
            nativeEncoderError = e.message ?: "Gagal menyelesaikan video."
            videoEncoder.cancel()
            false
        }
    }

    @JavascriptInterface
    fun beginNativeAudio(): Boolean {
        return try {
            cancelNativeAudio()
            val file = File(appContext.cacheDir, "motionforge-audio-${System.nanoTime()}.wav")
            pendingWav = file
            wavStream = FileOutputStream(file)
            true
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menyiapkan audio."
            false
        }
    }

    @JavascriptInterface
    fun writeNativeAudioChunk(base64Data: String): Boolean {
        return try {
            val stream = wavStream ?: return false
            stream.write(Base64.decode(base64Data, Base64.DEFAULT))
            true
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menulis audio."
            false
        }
    }

    @JavascriptInterface
    fun finishNativeVideoEncoderWithAudio(): Boolean {
        return try {
            wavStream?.flush()
            wavStream?.close()
            wavStream = null
            val wav = pendingWav ?: throw IllegalStateException("Data audio tidak tersedia.")
            val video = synchronized(binaryStateLock) {
                // Stop accepting port callbacks before closing the video muxer.
                binaryExportActive = false
                videoEncoder.finishToFile()
            } ?: throw IllegalStateException("File video tidak tersedia.")
            pendingVideo = video
            if (!audioMuxer.mux(video, wav, exportFileName)) {
                throw IllegalStateException("MP4 audio gagal disimpan.")
            }
            pendingWav = null
            pendingVideo = null
            true
        } catch (e: Exception) {
            synchronized(binaryStateLock) { binaryExportActive = false }
            nativeEncoderError = e.message ?: "Gagal menggabungkan audio dan video."
            videoEncoder.cancel()
            cancelNativeAudio()
            false
        }
    }

    @JavascriptInterface
    fun cancelNativeAudio() {
        try { wavStream?.close() } catch (_: Exception) {}
        wavStream = null
        try { pendingWav?.delete() } catch (_: Exception) {}
        pendingWav = null
        try { pendingVideo?.delete() } catch (_: Exception) {}
        pendingVideo = null
    }

    @JavascriptInterface
    fun cancelNativeVideoEncoder() {
        synchronized(binaryStateLock) { binaryExportActive = false }
        videoEncoder.cancel()
        cancelNativeAudio()
    }

    @JavascriptInterface
    fun getNativeEncoderError(): String = nativeEncoderError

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

    @JavascriptInterface
    fun beginVideoSave(fileName: String, mimeType: String): Boolean {
        synchronized(lock) {
            cancelVideoSaveInternal()

            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false

            return try {
                val safeName = fileName
                    .replace(Regex("[^a-zA-Z0-9._-]"), "_")
                    .let { if (it.isBlank()) "MotionForge-video.webm" else it }

                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                    put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                    put(
                        MediaStore.MediaColumns.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS + "/MotionForge"
                    )
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }

                val uri = appContext.contentResolver.insert(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    values
                ) ?: return false

                val stream = appContext.contentResolver.openOutputStream(uri, "w")
                if (stream == null) {
                    appContext.contentResolver.delete(uri, null, null)
                    return false
                }

                pendingUri = uri
                pendingStream = stream
                true
            } catch (_: Exception) {
                cancelVideoSaveInternal()
                false
            }
        }
    }

    @JavascriptInterface
    fun writeVideoChunk(base64Data: String): Boolean {
        synchronized(lock) {
            return try {
                val stream = pendingStream ?: return false
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                stream.write(bytes)
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    @JavascriptInterface
    fun finishVideoSave(): Boolean {
        synchronized(lock) {
            val uri = pendingUri ?: return false

            return try {
                pendingStream?.flush()
                pendingStream?.close()
                pendingStream = null

                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }

                val updated = appContext.contentResolver.update(uri, values, null, null)
                pendingUri = null
                updated > 0
            } catch (_: Exception) {
                cancelVideoSaveInternal()
                false
            }
        }
    }

    @JavascriptInterface
    fun cancelVideoSave() {
        synchronized(lock) {
            cancelVideoSaveInternal()
        }
    }

    private fun cancelVideoSaveInternal() {
        try {
            pendingStream?.close()
        } catch (_: Exception) {
        }

        pendingStream = null

        try {
            pendingUri?.let {
                appContext.contentResolver.delete(it, null, null)
            }
        } catch (_: Exception) {
        }

        pendingUri = null
    }
}
