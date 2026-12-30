package com.motionforge.app

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.RandomAccessFile

/** Encodes a stereo 44.1 kHz PCM WAV to AAC and muxes it with the rendered AVC MP4. */
class AudioMuxer(private val context: Context) {
    fun mux(video: File, wav: File, outputName: String): Boolean {
        val audioOnly = File(context.cacheDir, "mf-audio-${System.nanoTime()}.mp4")
        val finalFile = File(context.cacheDir, "mf-final-${System.nanoTime()}.mp4")
        try {
            encodeAac(wav, audioOnly)
            muxTracks(video, audioOnly, finalFile)
            return publish(finalFile, outputName)
        } finally {
            audioOnly.delete(); finalFile.delete(); wav.delete(); video.delete()
        }
    }

    private fun encodeAac(wav: File, output: File) {
        RandomAccessFile(wav, "r").use { input ->
            require(input.length() >= 44) { "File audio WAV tidak valid." }
            val header = ByteArray(44); input.readFully(header)
            fun u16(i: Int) = (header[i].toInt() and 255) or ((header[i + 1].toInt() and 255) shl 8)
            fun u32(i: Int) = (u16(i).toLong() or (u16(i + 2).toLong() shl 16)).toInt()
            require(String(header, 0, 4) == "RIFF" && String(header, 8, 4) == "WAVE" && u16(22) == 2 && u16(34) == 16) {
                "Format audio harus WAV PCM stereo 16-bit."
            }
            val rate = u32(24)
            require(rate in 8000..48000) { "Sample rate audio tidak didukung." }
            val dataSize = (input.length() - 44).coerceAtMost(u32(40).toLong()).toInt()
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, 2).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, 2)
                setInteger(MediaFormat.KEY_BIT_RATE, 192000)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
            }
            val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
            var muxer: MediaMuxer? = null
            var muxerStarted = false
            var track = -1
            try {
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                codec.start()
                muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                var remaining = dataSize
                var submittedBytes = 0L
                var inputEos = false
                var outputEos = false
                val info = MediaCodec.BufferInfo()
                val chunk = ByteArray(8192)
                while (!outputEos) {
                    if (!inputEos) {
                        val index = codec.dequeueInputBuffer(10000)
                        if (index >= 0) {
                            val buffer = codec.getInputBuffer(index)!!; buffer.clear()
                            val count = if (remaining > 0) {
                                val wanted = minOf(buffer.remaining(), chunk.size, remaining)
                                val read = input.read(chunk, 0, wanted).coerceAtLeast(0)
                                if (read > 0) buffer.put(chunk, 0, read)
                                remaining -= read
                                read
                            } else 0
                            val eos = remaining <= 0
                            val pts = submittedBytes * 1_000_000L / (rate.toLong() * 4L)
                            codec.queueInputBuffer(index, 0, count, pts,
                                if (eos) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                            submittedBytes += count
                            if (eos) inputEos = true
                        }
                    }
                    val outIndex = codec.dequeueOutputBuffer(info, 10000)
                    when {
                        outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                            track = muxer.addTrack(codec.outputFormat); muxer.start(); muxerStarted = true
                        }
                        outIndex >= 0 -> {
                            val out = codec.getOutputBuffer(outIndex)!!
                            if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                                check(muxerStarted) { "Format AAC belum tersedia." }
                                out.position(info.offset); out.limit(info.offset + info.size)
                                muxer.writeSampleData(track, out, info)
                            }
                            outputEos = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                            codec.releaseOutputBuffer(outIndex, false)
                        }
                    }
                }
            } finally {
                try { codec.stop() } catch (_: Throwable) {}; codec.release()
                try { if (muxerStarted) muxer?.stop() } catch (_: Throwable) {}; muxer?.release()
            }
        }
    }

    private fun muxTracks(video: File, audio: File, output: File) {
        val ve = MediaExtractor(); val ae = MediaExtractor()
        val mux = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
            ve.setDataSource(video.absolutePath); ae.setDataSource(audio.absolutePath)
            val map = mutableListOf<Triple<MediaExtractor, Int, Int>>()
            for (i in 0 until ve.trackCount) {
                val f = ve.getTrackFormat(i)
                if (f.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true) {
                    ve.selectTrack(i); map.add(Triple(ve, i, mux.addTrack(f)))
                }
            }
            for (i in 0 until ae.trackCount) {
                val f = ae.getTrackFormat(i)
                if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                    ae.selectTrack(i); map.add(Triple(ae, i, mux.addTrack(f)))
                }
            }
            require(map.size >= 2) { "Track video/audio tidak lengkap untuk muxing." }
            mux.start()
            val buffer = java.nio.ByteBuffer.allocate(1024 * 1024)
            val info = MediaCodec.BufferInfo()
            for ((extractor, _, destinationTrack) in map) {
                while (true) {
                    buffer.clear()
                    val size = extractor.readSampleData(buffer, 0)
                    if (size < 0) break
                    info.set(0, size, extractor.sampleTime, extractor.sampleFlags)
                    mux.writeSampleData(destinationTrack, buffer, info)
                    extractor.advance()
                }
            }
        } finally {
            try { mux.stop() } catch (_: Throwable) {}; mux.release(); ve.release(); ae.release()
        }
    }

    private fun publish(file: File, name: String): Boolean {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "MotionForge.mp4" })
            put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
            if (Build.VERSION.SDK_INT >= 29) {
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/MotionForge")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        }
        val resolver = context.contentResolver
        val collection = if (Build.VERSION.SDK_INT >= 29) MediaStore.Downloads.EXTERNAL_CONTENT_URI else MediaStore.Files.getContentUri("external")
        val uri = resolver.insert(collection, values) ?: return false
        return try {
            resolver.openOutputStream(uri, "w")!!.use { out -> file.inputStream().use { it.copyTo(out, 1024 * 1024) } }
            if (Build.VERSION.SDK_INT >= 29) resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            true
        } catch (t: Throwable) { resolver.delete(uri, null, null); throw t }
    }
}
