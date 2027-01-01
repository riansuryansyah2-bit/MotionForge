package com.motionforge.app

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Callable
import java.util.concurrent.Executors

/**
 * Sequential RGBA -> YUV420 -> AVC encoder.
 * Frame presentation timestamps are supplied by the animation timeline,
 * not by wall-clock render time.
 */
class VideoEncoder(private val context: Context) {
    private var codec: MediaCodec? = null
    private var muxer: MediaMuxer? = null
    private var muxerStarted = false
    private var trackIndex = -1
    private var tempFile: File? = null
    private var frameBytes: ByteArray? = null
    private var rgbaFrameSize = 0
    // Reuse both RGBA and YUV buffers between frames to reduce allocation and GC pressure.
    private var rgbaBuffer: ByteArray? = null
    private var yuvBuffer: ByteArray? = null
    private var frameOffset = 0
    private var width = 0
    private var height = 0
    private var stride = 0
    private var sliceHeight = 0
    private var fps = 30
    private var colorFormat = 0
    private var outputName = "MotionForge-export.mp4"
    private var finished = false
    private var lastPresentationTimeUs = 0L
    // Mode WebCodecs: frame sudah berupa H.264, di sini hanya ditulis ke MP4.
    private var externalMode = false

    // Konversi warna dibagi ke beberapa inti CPU.
    private val workers = Runtime.getRuntime().availableProcessors().coerceIn(1, 6)
    private val pool = Executors.newFixedThreadPool(workers)
    private val yR = IntArray(256) { 66 * it }
    private val yG = IntArray(256) { 129 * it }
    private val yB = IntArray(256) { 25 * it }

    @Synchronized
    fun start(w: Int, h: Int, frameRate: Int, bitRate: Int, fileName: String): String {
        cancel()
        require(w >= 2 && h >= 2 && w % 2 == 0 && h % 2 == 0) {
            "Resolusi encoder harus genap dan minimal 2 piksel."
        }

        require(frameRate in 1..60) { "FPS harus antara 1 dan 60." }
        width = w
        height = h
        fps = frameRate
        rgbaFrameSize = checkedFrameSize(w, h, 4)
        outputName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            .ifBlank { "MotionForge-export.mp4" }
        val selected = findEncoder(w, h, frameRate)
            ?: throw IllegalStateException("Perangkat tidak menyediakan encoder AVC untuk ${w}x${h} pada ${frameRate} FPS. Coba resolusi lebih rendah.")
        colorFormat = selected.second
        val info = selected.first
        val videoCaps = info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).videoCapabilities
            ?: throw IllegalStateException("Codec tidak menyediakan kapabilitas video.")
        val widthAlignment = videoCaps.widthAlignment.coerceAtLeast(1)
        val heightAlignment = videoCaps.heightAlignment.coerceAtLeast(1)
        stride = ((w + widthAlignment - 1) / widthAlignment) * widthAlignment
        sliceHeight = ((h + heightAlignment - 1) / heightAlignment) * heightAlignment
        val yuvSize = try {
            val yuvSizeLong = Math.multiplyExact(
                Math.multiplyExact(stride.toLong(), sliceHeight.toLong()),
                3L
            ) / 2L
            require(yuvSizeLong <= Int.MAX_VALUE) {
                "Resolusi frame terlalu besar untuk memori Android."
            }
            yuvSizeLong.toInt()
        } catch (_: ArithmeticException) {
            throw IllegalArgumentException("Resolusi frame terlalu besar untuk memori Android.")
        }
        val requiredHeap = rgbaFrameSize.toLong() + yuvSize
        val runtime = Runtime.getRuntime()
        val availableHeap = runtime.maxMemory() - runtime.totalMemory() + runtime.freeMemory()
        require(requiredHeap <= availableHeap) {
            "Memori Android tidak cukup untuk buffer frame ${w}x${h}."
        }
        yuvBuffer = ByteArray(yuvSize)

        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h)
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, colorFormat)
        format.setInteger(MediaFormat.KEY_BIT_RATE, bitRate.coerceIn(1_000_000, 80_000_000))
        format.setInteger(MediaFormat.KEY_FRAME_RATE, frameRate)
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        if (Build.VERSION.SDK_INT >= 21) {
            format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
        }

        val file = File(context.cacheDir, "motionforge-${System.currentTimeMillis()}.mp4")
        tempFile = file
        val encoder = MediaCodec.createByCodecName(info.name)
        val mp4 = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            encoder.start()
            codec = encoder
            muxer = mp4
            muxerStarted = false
            trackIndex = -1
            finished = false
            return "OK:${info.name}"
        } catch (t: Throwable) {
            try { encoder.release() } catch (_: Throwable) {}
            try { mp4.release() } catch (_: Throwable) {}
            file.delete()
            tempFile = null
            throw t
        }
    }

    @Synchronized
    fun startExternal(w: Int, h: Int, frameRate: Int, fileName: String) {
        cancel()
        require(w >= 2 && h >= 2 && w % 2 == 0 && h % 2 == 0) {
            "Resolusi encoder harus genap dan minimal 2 piksel."
        }
        require(frameRate in 1..60) { "FPS harus antara 1 dan 60." }
        width = w
        height = h
        fps = frameRate
        outputName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            .ifBlank { "MotionForge-export.mp4" }

        val file = File(context.cacheDir, "motionforge-${System.currentTimeMillis()}.mp4")
        val newMuxer = try {
            MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        } catch (t: Throwable) {
            try { file.delete() } catch (_: Throwable) {}
            throw t
        }

        tempFile = file
        muxer = newMuxer
        muxerStarted = false
        trackIndex = -1
        finished = false
        externalMode = true
    }

    @Synchronized
    fun writeEncoded(encoded: String, timeUs: Long, keyFrame: Boolean): Boolean {
        if (!externalMode) return false
        return writeEncodedBytes(Base64.decode(encoded, Base64.DEFAULT), timeUs, keyFrame)
    }

    /**
     * Receives multiple timestamped WebCodecs samples in one bridge call.
     * Record layout is timestampUs:uint64 LE, keyFrame:uint8,
     * payloadLength:uint32 LE, then payload bytes.
     * Returns the number of complete samples written, or -1 on malformed data.
     */
    @Synchronized
    fun writeEncodedBatch(encoded: String): Int {
        if (!externalMode) return -1
        return try {
            val bytes = Base64.decode(encoded, Base64.DEFAULT)
            writeEncodedBatch(bytes, 0, bytes.size)
        } catch (_: Throwable) {
            -1
        }
    }

    /**
     * Binary WebMessagePort path. The byte range contains only repeated records:
     * timestampUs:uint64 LE, keyFrame:uint8, payloadLength:uint32 LE, Annex-B bytes.
     */
    @Synchronized
    fun writeEncodedBatch(data: ByteArray, offset: Int, length: Int): Int {
        if (!externalMode || offset < 0 || length <= 0 ||
            offset > data.size - length
        ) return -1

        return try {
            val input = ByteBuffer.wrap(data, offset, length)
                .slice()
                .order(ByteOrder.LITTLE_ENDIAN)

            val samples = ArrayList<Triple<Long, Boolean, ByteArray>>()
            var previousTimestamp = -1L

            // Validasi seluruh record terlebih dahulu.
            while (input.hasRemaining()) {
                if (input.remaining() < 13) return -1

                val timestampUs = input.long
                val keyFlag = input.get().toInt() and 0xff
                val sampleLength = input.int

                if (timestampUs < 0L ||
                    timestampUs < previousTimestamp ||
                    keyFlag !in 0..1 ||
                    sampleLength <= 0 ||
                    sampleLength > input.remaining()
                ) return -1

                val sample = ByteArray(sampleLength)
                input.get(sample)

                val units = splitNalUnits(sample)
                if (units.isEmpty() ||
                    units.none { nalType(it) in 1..5 }
                ) return -1

                if (!muxerStarted && samples.isEmpty()) {
                    if (units.none { nalType(it) == 7 } ||
                        units.none { nalType(it) == 8 }
                    ) return -1
                }

                samples.add(Triple(timestampUs, keyFlag == 1, sample))
                previousTimestamp = timestampUs
            }

            if (samples.isEmpty()) return -1

            // Tulis hanya setelah seluruh record valid.
            for ((timestamp, keyFrame, sample) in samples) {
                if (!writeEncodedBytes(sample, timestamp, keyFrame)) {
                    return -1
                }
            }

            samples.size
        } catch (_: Throwable) {
            -1
        }
    }

    /** Writes one Annex-B access unit into the MP4 muxer. Caller holds this monitor. */
    private fun writeEncodedBytes(data: ByteArray, timeUs: Long, keyFrame: Boolean): Boolean {
        if (!externalMode) return false
        val m = muxer ?: return false
        val units = splitNalUnits(data)
        if (!muxerStarted) {
            val sps = units.firstOrNull { nalType(it) == 7 } ?: return false
            val pps = units.firstOrNull { nalType(it) == 8 } ?: return false
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height)
            format.setByteBuffer("csd-0", ByteBuffer.wrap(sps))
            format.setByteBuffer("csd-1", ByteBuffer.wrap(pps))
            trackIndex = m.addTrack(format)
            m.start()
            muxerStarted = true
        }
        // Hanya data gambar (slice) yang ditulis; SPS/PPS sudah ada di format track.
        val slices = units.filter { nalType(it) in 1..5 }
        if (slices.isEmpty()) return false
        val sample = ByteBuffer.allocate(slices.sumOf { it.size })
        slices.forEach { sample.put(it) }
        sample.flip()
        val info = MediaCodec.BufferInfo()
        info.set(0, sample.limit(), timeUs, if (keyFrame) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
        m.writeSampleData(trackIndex, sample, info)
        return true
    }

    /** Memecah data Annex B; tiap hasil diawali start code 00 00 00 01. */
    private fun splitNalUnits(data: ByteArray): List<ByteArray> {
        val starts = ArrayList<Pair<Int, Int>>() // posisi start code, posisi isi
        var i = 0
        while (i + 2 < data.size) {
            if (data[i].toInt() == 0 && data[i + 1].toInt() == 0 && data[i + 2].toInt() == 1) {
                val begin = if (i > 0 && data[i - 1].toInt() == 0) i - 1 else i
                starts.add(Pair(begin, i + 3))
                i += 3
            } else {
                i++
            }
        }
        return starts.indices.mapNotNull { n ->
            val from = starts[n].second
            val to = if (n + 1 < starts.size) starts[n + 1].first else data.size
            if (to > from) byteArrayOf(0, 0, 0, 1) + data.copyOfRange(from, to) else null
        }
    }

    private fun nalType(unit: ByteArray): Int = unit[4].toInt() and 31

    private fun findEncoder(w: Int, h: Int, rate: Int): Pair<MediaCodecInfo, Int>? {
        val infos = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.sortedBy { codecInfo ->
            if (Build.VERSION.SDK_INT >= 29) {
                if (codecInfo.isHardwareAccelerated) 0 else 1
            } else {
                val n = codecInfo.name.lowercase()
                if (n.startsWith("omx.google.") || n.startsWith("c2.android.")) 1 else 0
            }
        }
        for (info in infos) {
            if (!info.isEncoder || info.supportedTypes.none { it.equals(MediaFormat.MIMETYPE_VIDEO_AVC, true) }) continue
            try {
                val caps = info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)
                val video = caps.videoCapabilities ?: continue
                // Check dimensions first. Some Android codec implementations report
                // conservative rate limits here; configure() is the real acceptance test.
                if (!video.isSizeSupported(w, h)) continue
                val preferred = intArrayOf(
                    MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar,
                    MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar
                )
                val fmt = preferred.firstOrNull { candidate -> caps.colorFormats.contains(candidate) } ?: continue
                return Pair(info, fmt)
            } catch (_: Throwable) {
            }
        }
        return null
    }

    private fun checkedFrameSize(w: Int, h: Int, bytesPerPixel: Int): Int = try {
        Math.multiplyExact(Math.multiplyExact(w, h), bytesPerPixel)
    } catch (_: ArithmeticException) {
        throw IllegalArgumentException("Resolusi frame terlalu besar untuk memori Android.")
    }

    @Synchronized
    fun beginFrame(): Boolean {
        if (codec == null || finished) return false
        if (rgbaBuffer == null || rgbaBuffer!!.size != rgbaFrameSize) rgbaBuffer = ByteArray(rgbaFrameSize)
        frameBytes = rgbaBuffer
        frameOffset = 0
        return true
    }

    @Synchronized
    fun writeFrameChunk(encoded: String): Boolean {
        return try {
            val target = frameBytes ?: return false
            val bytes = Base64.decode(encoded, Base64.DEFAULT)
            if (bytes.size > target.size - frameOffset) return false
            System.arraycopy(bytes, 0, target, frameOffset, bytes.size)
            frameOffset += bytes.size
            true
        } catch (_: Throwable) {
            false
        }
    }

    @Synchronized
    fun submitFrame(presentationTimeUs: Long): Boolean {
        val rgba = frameBytes ?: return false
        if (frameOffset != rgba.size) {
            frameBytes = null
            return false
        }
        val yuv = yuvBuffer ?: return false
        convertRgbaToYuv(rgba, yuv)
        frameBytes = null

        val enc = codec ?: return false
        var inputIndex = enc.dequeueInputBuffer(10_000)
        val deadline = System.currentTimeMillis() + 3_000
        while (inputIndex < 0 && System.currentTimeMillis() < deadline) {
            drain(false)
            inputIndex = enc.dequeueInputBuffer(10_000)
        }
        if (inputIndex < 0) return false
        val input = enc.getInputBuffer(inputIndex) ?: return false
        input.clear()
        if (yuv.size > input.remaining()) return false
        input.put(yuv)
        enc.queueInputBuffer(inputIndex, 0, yuv.size, presentationTimeUs, 0)
        lastPresentationTimeUs = presentationTimeUs
        drain(false)
        return true
    }

    /** Converts into a reusable YUV420 buffer, one horizontal band per worker. */
    private fun convertRgbaToYuv(rgba: ByteArray, out: ByteArray) {
        // Tinggi selalu genap; tiap pita dimulai di baris genap agar blok 2x2 tidak terpotong.
        val pairs = height / 2
        val tasks = (0 until workers).map { i ->
            Callable {
                convertRows(rgba, out, pairs * i / workers * 2, pairs * (i + 1) / workers * 2)
            }
        }
        // invokeAll menunggu semua pita selesai; get() meneruskan error dari worker.
        pool.invokeAll(tasks).forEach { it.get() }
    }

    private fun convertRows(rgba: ByteArray, out: ByteArray, fromRow: Int, toRow: Int) {
        val yPlaneSize = stride * sliceHeight
        val planar = colorFormat == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar

        for (row in fromRow until toRow) {
            var src = row * width * 4
            var dst = row * stride
            for (col in 0 until width) {
                val r = rgba[src].toInt() and 255
                val g = rgba[src + 1].toInt() and 255
                val b = rgba[src + 2].toInt() and 255
                out[dst] = ((((yR[r] + yG[g] + yB[b] + 128) shr 8) + 16).coerceIn(0, 255)).toByte()
                src += 4
                dst++
            }
        }

        val uOffset = yPlaneSize
        val vOffset = yPlaneSize + (stride / 2) * (sliceHeight / 2)
        for (row in fromRow until toRow step 2) {
            for (col in 0 until width step 2) {
                var rSum = 0
                var gSum = 0
                var bSum = 0
                var p = (row * width + col) * 4
                val rowStep = width * 4
                for (dy in 0..1) {
                    val q = p + dy * rowStep
                    rSum += (rgba[q].toInt() and 255) + (rgba[q + 4].toInt() and 255)
                    gSum += (rgba[q + 1].toInt() and 255) + (rgba[q + 5].toInt() and 255)
                    bSum += (rgba[q + 2].toInt() and 255) + (rgba[q + 6].toInt() and 255)
                }
                val r = rSum shr 2
                val g = gSum shr 2
                val b = bSum shr 2
                val u = (((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128).coerceIn(0, 255).toByte()
                val v = (((112 * r - 94 * g - 18 * b + 128) shr 8) + 128).coerceIn(0, 255).toByte()
                if (planar) {
                    val index = (row / 2) * (stride / 2) + (col / 2)
                    out[uOffset + index] = u
                    out[vOffset + index] = v
                } else {
                    val index = yPlaneSize + (row / 2) * stride + col
                    out[index] = u
                    out[index + 1] = v
                }
            }
        }
    }

    private fun drain(endOfStream: Boolean): Boolean {
        val enc = codec ?: return false
        val info = MediaCodec.BufferInfo()
        var sawEos = false
        var idleLoops = 0
        while (true) {
            val index = enc.dequeueOutputBuffer(info, if (endOfStream) 10_000 else 0)
            when {
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    if (!endOfStream || ++idleLoops > 1000) break
                }
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val m = muxer ?: throw IllegalStateException("Muxer tidak tersedia.")
                    if (muxerStarted) throw IllegalStateException("Format encoder berubah lebih dari sekali.")
                    trackIndex = m.addTrack(enc.outputFormat)
                    m.start()
                    muxerStarted = true
                }
                index >= 0 -> {
                    val output = enc.getOutputBuffer(index)
                    if (output != null && info.size > 0 &&
                        info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                        if (!muxerStarted) {
                            enc.releaseOutputBuffer(index, false)
                            throw IllegalStateException("Encoder belum mengirim format output.")
                        }
                        output.position(info.offset)
                        output.limit(info.offset + info.size)
                        muxer?.writeSampleData(trackIndex, output, info)
                    }
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) sawEos = true
                    enc.releaseOutputBuffer(index, false)
                    if (sawEos) break
                }
            }
        }
        return sawEos
    }

    @Synchronized
    fun finishToFile(): File? {
        if (externalMode) {
            val m = muxer ?: return null
            if (!muxerStarted) throw IllegalStateException("Tidak ada frame video yang berhasil ditulis.")
            m.stop()
            m.release()
            muxer = null
            muxerStarted = false
            externalMode = false
            val result = tempFile ?: return null
            tempFile = null
            finished = true
            return result
        }
        val enc = codec ?: return null
        if (frameBytes != null) throw IllegalStateException("Frame terakhir belum lengkap.")
        val inputIndex = enc.dequeueInputBuffer(10_000)
        if (inputIndex < 0) throw IllegalStateException("Encoder tidak siap menerima akhir stream.")
        enc.queueInputBuffer(inputIndex, 0, 0, lastPresentationTimeUs + (1_000_000L / fps), MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        if (!drain(true)) throw IllegalStateException("Encoder timeout saat menyelesaikan video.")
        try { enc.stop() } catch (_: Throwable) {}
        try { enc.release() } catch (_: Throwable) {}
        codec = null

        val m = muxer ?: return null
        if (!muxerStarted) {
            m.release()
            muxer = null
            throw IllegalStateException("Tidak ada frame video yang berhasil dienkode.")
        }
        m.stop()
        m.release()
        muxer = null
        muxerStarted = false

        val file = tempFile ?: return null
        tempFile = null
        finished = true
        return file
    }


    @Synchronized
    fun finish(): Boolean {
        val file = try {
            finishToFile()
        } catch (_: Throwable) {
            cancel()
            return false
        } ?: run {
            cancel()
            return false
        }

        return try {
            copyToDownloads(file, outputName)
        } finally {
            try { file.delete() } catch (_: Throwable) {}
        }
    }

    private fun copyToDownloads(file: File, name: String): Boolean {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/MotionForge")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        }
        val resolver = context.contentResolver
        val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            MediaStore.Downloads.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Files.getContentUri("external")
        }
        val uri = resolver.insert(collection, values) ?: return false
        try {
            resolver.openOutputStream(uri, "w")?.use { output ->
                FileInputStream(file).use { input -> input.copyTo(output, 1024 * 1024) }
            } ?: throw IllegalStateException("Tidak dapat membuka file tujuan.")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                resolver.update(uri, done, null, null)
            }
            return true
        } catch (t: Throwable) {
            try { resolver.delete(uri, null, null) } catch (_: Throwable) {}
            throw t
        }
    }

    @Synchronized
    fun cancel() {
        try { codec?.stop() } catch (_: Throwable) {}
        try { codec?.release() } catch (_: Throwable) {}
        codec = null
        try {
            if (muxerStarted) muxer?.stop()
        } catch (_: Throwable) {}
        try { muxer?.release() } catch (_: Throwable) {}
        muxer = null
        muxerStarted = false
        externalMode = false
        trackIndex = -1
        frameBytes = null
        rgbaBuffer = null
        yuvBuffer = null
        rgbaFrameSize = 0
        frameOffset = 0
        tempFile?.delete()
        tempFile = null
        finished = false
        lastPresentationTimeUs = 0L
    }
}
