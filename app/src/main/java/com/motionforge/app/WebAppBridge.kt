package com.motionforge.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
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

    private var pendingUri: android.net.Uri? = null
    private var pendingStream: OutputStream? = null


    @JavascriptInterface
    fun startNativeVideoEncoder(width: Int, height: Int, fps: Int, bitrate: Int, fileName: String): String {
        return try {
            nativeEncoderError = ""
            exportFileName = fileName
            videoEncoder.start(width, height, fps, bitrate, fileName)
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
            val ok = videoEncoder.finish()
            if (!ok && nativeEncoderError.isBlank()) nativeEncoderError = "Video gagal disimpan."
            ok
        } catch (e: Exception) {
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
            val video = videoEncoder.finishToFile() ?: throw IllegalStateException("File video tidak tersedia.")
            pendingVideo = video
            if (!audioMuxer.mux(video, wav, exportFileName)) {
                throw IllegalStateException("MP4 audio gagal disimpan.")
            }
            pendingWav = null
            pendingVideo = null
            true
        } catch (e: Exception) {
            nativeEncoderError = e.message ?: "Gagal menggabungkan audio dan video."
            videoEncoder.cancel()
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
