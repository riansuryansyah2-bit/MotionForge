(function () {
  "use strict";

  const binaryTransport = window.MotionForgeBinaryTransport || {
    async waitUntilReady() { return false; },
    reset() {},
    async sendBatch() { throw new Error("Kanal ArrayBuffer tidak tersedia."); }
  };


  const $ = id => document.getElementById(id);
  const durationInput = $("duration");
  const fpsInput = $("fps");
  const ratioInput = $("ratio");
  const resolutionInput = $("resolution");
  const templateInput = $("template");
  const titleInput = $("sceneTitle");
  const timeline = $("timeline");
  const editor = $("codeEditor");
  const engine = window.MotionEngine;

  const exampleCode = `function draw(ctx, time, width, height) {
  const minSide = Math.min(width, height);
  const cx = width / 2;
  const cy = height / 2;

  // Background
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#10162f");
  bg.addColorStop(1, "#32134b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Animated glowing rings
  for (let i = 0; i < 5; i++) {
    const phase = time * 1.2 + i * 0.65;
    const radius = minSide * (0.10 + i * 0.055);
    const pulse = Math.sin(phase) * minSide * 0.012;

    ctx.beginPath();
    ctx.arc(cx, cy, radius + pulse, 0, Math.PI * 2);
    ctx.strokeStyle = "hsla(" + (190 + i * 24) + ", 95%, 68%, 0.75)";
    ctx.lineWidth = Math.max(2, minSide * 0.004);
    ctx.shadowColor = "#6b8cff";
    ctx.shadowBlur = minSide * 0.025;
    ctx.stroke();
  }

  ctx.shadowBlur = 0;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold " + (minSide * 0.075) + "px Arial";
  ctx.fillText("MOTION FORGE", cx, cy);
}`;

  let duration = 10;
  let fps = 30;
  let currentTime = 0;
  let playing = false;
  let previewRendering = false;
  let animationId = 0;
  let lastFrameTime = 0;
  let previewRunId = 0;

  function formatTime(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return String(minutes).padStart(2, "0") + ":" +
      secs.toFixed(2).padStart(5, "0");
  }

  function updateUI() {
    $("currentTime").textContent = formatTime(currentTime);
    $("totalTime").textContent = formatTime(duration);
    timeline.max = duration;
    timeline.value = currentTime;
  }

  function stopPlayback() {
    playing = false;
    if (animationId) cancelAnimationFrame(animationId);
    animationId = 0;
  }

  function draw(time) {
    currentTime = Math.min(duration, Math.max(0, time));
    engine.renderAt(currentTime);
    if (window.MotionAudio) window.MotionAudio.setTime(currentTime);
    updateUI();
  }

  function showError(prefix, error) {
    stopPlayback();
    $("previewStatus").textContent = "CODE ERROR";
    $("codeStatus").textContent = prefix + ": " + (error && error.message ? error.message : String(error));
    $("codeStatus").style.color = "#ff9b9b";
  }

  function applyScene() {
    stopPlayback();
    engine.setScene(templateInput.value, titleInput.value.trim() || "MOTION FORGE");
    engine.setRatio(ratioInput.value);
    $("codeStatus").textContent = "Menggunakan template bawaan: " + templateInput.value;
    $("codeStatus").style.color = "";
    draw(currentTime);
  }

  function runUserCode() {
    stopPlayback();
    try {
      engine.compileUserCode(editor.value);
      engine.setRatio(ratioInput.value);
      draw(currentTime);
      $("previewStatus").textContent = "CUSTOM CODE";
      const caps = engine.getCapabilities();
      $("codeStatus").style.color = "";
      $("codeStatus").textContent =
        "Kode berhasil dijalankan. WebGL2: " + (caps.webgl2 ? "tersedia" : "tidak terdeteksi") +
        " · OffscreenCanvas: " + (caps.offscreenCanvas ? "tersedia" : "tidak terdeteksi") +
        ". Jika kode memakai WebGL2 OffscreenCanvas, uji hasilnya di perangkat ini.";
    } catch (error) {
      showError("Gagal menjalankan kode", error);
    }
  }

  function playLoop(timestamp) {
    if (!playing) return;
    const frameInterval = 1000 / Math.min(60, fps);
    if (!lastFrameTime) lastFrameTime = timestamp;

    if (timestamp - lastFrameTime >= frameInterval) {
      const delta = Math.min((timestamp - lastFrameTime) / 1000, 0.1);
      lastFrameTime = timestamp;
      try {
        draw(currentTime + delta);
      } catch (error) {
        showError("Animasi berhenti", error);
        return;
      }
      if (currentTime >= duration) {
        stopPlayback();
        if (window.MotionAudio) window.MotionAudio.pause();
        $("previewStatus").textContent = "COMPLETE";
        return;
      }
    }
    animationId = requestAnimationFrame(playLoop);
  }

  function startPlayback() {
    if (previewRendering) return;
    if (currentTime >= duration) draw(0);
    stopPlayback();
    playing = true;
    lastFrameTime = 0;
    $("previewStatus").textContent = "PLAYING";
    if (window.MotionAudio) window.MotionAudio.play();
    animationId = requestAnimationFrame(playLoop);
  }

  function updateDuration() {
    let value = Number(durationInput.value);
    if (!Number.isFinite(value)) value = 10;
    value = Math.max(1, Math.min(120, value));
    duration = value;
    durationInput.value = value;
    if (currentTime > duration) currentTime = duration;
    updateUI();
    draw(currentTime);
  }

  function updateFPS() {
    fps = Math.max(1, Math.min(60, Number(fpsInput.value) || 30));
    fpsInput.value = fps;
  }

  async function renderPreview() {
    if (previewRendering) return;
    stopPlayback();
    previewRendering = true;
    const runId = ++previewRunId;
    const frameCount = Math.max(1, Math.ceil(duration * fps));
    const start = performance.now();

    $("previewRenderButton").disabled = true;
    $("runCodeButton").disabled = true;
    $("playButton").disabled = true;
    $("previewStatus").textContent = "RENDERING PREVIEW";
    $("renderInfo").textContent =
      "Memeriksa " + frameCount + " frame · " + duration + " detik · " + fps + " FPS.";

    try {
      for (let frame = 0; frame < frameCount; frame++) {
        if (runId !== previewRunId) break;
        const time = Math.min(duration, frame / fps);
        draw(time);
        const progress = Math.round((frame + 1) / frameCount * 100);
        $("renderInfo").textContent =
          "Preview render: " + progress + "% · Frame " + (frame + 1) + "/" + frameCount;
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      if (runId === previewRunId) {
        draw(0);
        const elapsed = ((performance.now() - start) / 1000).toFixed(1);
        $("renderInfo").textContent =
          "Pemeriksaan preview selesai dalam " + elapsed +
          " detik. Belum membuat MP4; render final belum tersedia.";
        $("previewStatus").textContent = "PREVIEW READY";
      }
    } catch (error) {
      showError("Preview gagal", error);
      $("renderInfo").textContent = "Preview gagal: " + error.message;
    } finally {
      previewRendering = false;
      $("previewRenderButton").disabled = false;
      $("runCodeButton").disabled = false;
      $("playButton").disabled = false;
    }
  }

  $("playButton").addEventListener("click", startPlayback);
  $("pauseButton").addEventListener("click", function () {
    stopPlayback();
    if (window.MotionAudio) window.MotionAudio.pause();
    $("previewStatus").textContent = "PAUSED";
  });
  $("stopButton").addEventListener("click", function () {
    stopPlayback();
    draw(0);
    if (window.MotionAudio) window.MotionAudio.stop();
    $("previewStatus").textContent = "STOPPED";
  });
  $("resetButton").addEventListener("click", function () {
    stopPlayback();
    draw(0);
    $("previewStatus").textContent = "READY";
  });
  timeline.addEventListener("input", function () {
    if (previewRendering) return;
    stopPlayback();
    try {
      draw(Number(timeline.value));
      $("previewStatus").textContent = "SCRUB";
    } catch (error) {
      showError("Frame gagal digambar", error);
    }
  });

  durationInput.addEventListener("change", updateDuration);
  fpsInput.addEventListener("change", updateFPS);
  $("applyButton").addEventListener("click", applyScene);
  $("previewRenderButton").addEventListener("click", renderPreview);
  $("runCodeButton").addEventListener("click", runUserCode);

  // Clear/Paste code tools. Register once during app initialization.
  let clearedCodeSnapshot = null;
  $("clearCodeButton").addEventListener("click", () => {
    if (!editor.value) {
      $("codeStatus").textContent = "Editor sudah kosong.";
      return;
    }
    // Do not use window.confirm(): MainActivity does not install a WebChromeClient,
    // so Android WebView may not display the confirmation dialog.
    clearedCodeSnapshot = editor.value;
    editor.value = "";
    $("undoClearCodeButton").disabled = false;
    $("codeStatus").textContent = "Kode dihapus. Tekan UNDO CLEAR untuk memulihkan.";
    editor.focus();
  });

  $("undoClearCodeButton").addEventListener("click", () => {
    if (clearedCodeSnapshot === null) return;
    editor.value = clearedCodeSnapshot;
    clearedCodeSnapshot = null;
    $("undoClearCodeButton").disabled = true;
    $("codeStatus").textContent = "Kode sebelumnya dipulihkan. Tekan RUN CODE untuk menjalankannya.";
    editor.focus();
  });

  $("pasteCodeButton").addEventListener("click", async () => {
    try {
      let pasted = "";
      if (window.AndroidBridge && typeof AndroidBridge.getClipboardText === "function") {
        pasted = AndroidBridge.getClipboardText() || "";
      } else if (navigator.clipboard && navigator.clipboard.readText) {
        pasted = await navigator.clipboard.readText();
      }
      if (!pasted) {
        $("codeStatus").textContent = "Clipboard kosong atau akses clipboard ditolak.";
        return;
      }
      editor.setRangeText(pasted, editor.selectionStart, editor.selectionEnd, "end");
      editor.focus();
      $("codeStatus").textContent = "Kode ditempel dari clipboard. Tekan RUN CODE untuk menjalankannya.";
    } catch (error) {
      $("codeStatus").textContent = "Gagal membaca clipboard: " + (error.message || error);
    }
  });
  $("resetCodeButton").addEventListener("click", function () {
    editor.value = exampleCode;
    $("codeStatus").textContent = "Contoh Canvas 2D dimuat. Tekan RUN CODE untuk menjalankan.";
    $("codeStatus").style.color = "";
  });

  templateInput.addEventListener("change", applyScene);
  titleInput.addEventListener("change", applyScene);
  ratioInput.addEventListener("change", function () {
    engine.setRatio(ratioInput.value);
    try { draw(currentTime); } catch (error) { showError("Gagal mengganti rasio", error); }
  });
  resolutionInput.addEventListener("change", function () {
    $("renderInfo").textContent =
      "Target resolusi ekspor: " + resolutionInput.value +
      ". Resolusi aktual akan disesuaikan dengan rasio aspek yang dipilih.";
  });


  let exportCancelled = false;

  // Ubah potongan byte menjadi Base64 per blok 32 KB, bukan per byte.
  function toBase64(bytes) {
    const parts = [];
    for (let i = 0; i < bytes.length; i += 32768) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)));
    }
    return btoa(parts.join(""));
  }
  // Jalur cepat: canvas langsung ke encoder H.264, Android hanya menulis MP4.
  // Mengembalikan false jika WebView tidak mendukung.
  async function encodeWithWebCodecs(canvas, w, h, rate, bitrate, filename, frameCount) {
    if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined" ||
        typeof AndroidBridge.startWebCodecsVideo !== "function") return false;

    const supportStarted = performance.now();
    let config = null;
    // Preserve Stage 2 codec order, hardware preference, and encoder settings.
    for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
      for (const codec of ["avc1.420034", "avc1.420033", "avc1.420028"]) {
        const candidate = {
          codec: codec, width: w, height: h, bitrate: bitrate,
          framerate: rate, avc: { format: "annexb" },
          hardwareAcceleration: hardwareAcceleration
        };
        try {
          const support = await VideoEncoder.isConfigSupported(candidate);
          if (support.supported) { config = candidate; break; }
        } catch (_) {
          // Try the next AVC profile on WebViews with partial WebCodecs support.
        }
      }
      if (config) break;
    }
    if (!config) return false;

    if (!AndroidBridge.startWebCodecsVideo(w, h, rate, filename)) {
      throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menyiapkan MP4.");
    }

    const nativeBinaryAvailable = typeof AndroidBridge.isBinaryTransportAvailable === "function" &&
      AndroidBridge.isBinaryTransportAvailable();
    const useBinaryTransport = nativeBinaryAvailable && await binaryTransport.waitUntilReady(900);
    binaryTransport.reset();

    const pixels = w * h;
    const memoryGiB = Number(navigator.deviceMemory) || 4;
    // Do not raise the existing 1080p queue caps without device memory measurements.
    const maxQueue = pixels >= 8000000 ? (memoryGiB >= 8 ? 4 : 2) :
      pixels >= 3500000 ? (memoryGiB >= 8 ? 8 : 5) :
      pixels >= 2000000 ? (memoryGiB >= 8 ? 12 : 10) :
      (memoryGiB >= 8 ? 16 : 12);

    const metrics = {
      drawMs: 0, frameMs: 0, encodeCallMs: 0, encoderQueueWaitMs: 0,
      outputCopyMs: 0, packMs: 0, base64Ms: 0, bridgeMs: 0,
      ackWaitMs: 0, nativeLockWaitMs: 0, nativeValidationMs: 0,
      nativeMuxerWriteMs: 0, transportAckOverheadMs: 0,
      flushMs: 0, outputBytes: 0, bridgeBytes: 0,
      outputChunks: 0, bridgeCalls: 0, binaryPackets: 0, maxOutstandingPackets: 0,
      maxOutstandingBytes: 0, maxObservedQueue: 0
    };
    let failure = null;
    let written = 0;
    let pendingChunks = [];
    let pendingBytes = 0;
    const binaryPending = new Set();
    let binaryPendingBytes = 0;
    const maxOutstandingPackets = binaryTransport.maxOutstandingPackets || 2;
    const maxBinaryBytes = binaryTransport.maxOutstandingBytes || 2 * 1024 * 1024;
    const batchBridgeAvailable = typeof AndroidBridge.writeWebCodecsBatch === "function";

    async function waitForBinaryCapacity(packetBytes) {
      if (packetBytes > maxBinaryBytes) {
        throw new Error("Paket binary melebihi batas byte outstanding.");
      }
      while (binaryPending.size >= maxOutstandingPackets ||
          binaryPendingBytes + packetBytes > maxBinaryBytes) {
        if (binaryPending.size === 0) {
          throw new Error("Batas byte paket binary outstanding tercapai.");
        }
        await Promise.race(binaryPending);
        if (failure) throw failure;
      }
    }

    async function flushWebCodecsBatch(force) {
      if (pendingChunks.length === 0) return true;
      if (!force && pendingChunks.length < 12 && pendingBytes < 512 * 1024) return true;

      const batch = pendingChunks;
      const batchBytes = pendingBytes;
      pendingChunks = [];
      pendingBytes = 0;
      try {
        const packStarted = performance.now();
        const headerBytes = useBinaryTransport ? 6 : 0;
        const total = batch.reduce((sum, item) => sum + 13 + item.data.length, headerBytes);
        const packed = new Uint8Array(total);
        const view = new DataView(packed.buffer);
        let offset = headerBytes;
        for (const item of batch) {
          const timestamp = Math.max(0, Math.round(item.timestamp));
          view.setUint32(offset, timestamp >>> 0, true);
          view.setUint32(offset + 4, Math.floor(timestamp / 4294967296), true);
          packed[offset + 8] = item.keyFrame ? 1 : 0;
          view.setUint32(offset + 9, item.data.length, true);
          packed.set(item.data, offset + 13);
          offset += 13 + item.data.length;
        }
        metrics.packMs += performance.now() - packStarted;

        if (useBinaryTransport) {
          const packetBytes = packed.byteLength;
          await waitForBinaryCapacity(packetBytes);
          const transferStarted = performance.now();
          let nativeTimings = null;
          const transfer = binaryTransport.sendBatch(packed, batch.length, timings => {
            nativeTimings = timings;
          });
          binaryPendingBytes += packetBytes;
          const pending = transfer.then(count => {
            const elapsed = performance.now() - transferStarted;
            metrics.ackWaitMs += elapsed;
            if (nativeTimings) {
              metrics.nativeLockWaitMs += nativeTimings.lockWaitMs;
              metrics.nativeValidationMs += nativeTimings.validationMs;
              metrics.nativeMuxerWriteMs += nativeTimings.muxerWriteMs;
              metrics.transportAckOverheadMs += Math.max(0, elapsed - nativeTimings.callbackMs);
            }
            written += count;
          }, error => {
            failure = error;
            throw error;
          }).finally(() => {
            binaryPending.delete(pending);
            binaryPendingBytes -= packetBytes;
          });
          binaryPending.add(pending);
          pending.catch(() => {});
          metrics.binaryPackets++;
          metrics.maxOutstandingPackets = Math.max(
            metrics.maxOutstandingPackets, binaryPending.size
          );
          metrics.maxOutstandingBytes = Math.max(
            metrics.maxOutstandingBytes, binaryPendingBytes
          );
          metrics.bridgeBytes += batchBytes;
        } else if (!batchBridgeAvailable) {
          for (const item of batch) {
            const base64Started = performance.now();
            const encoded = toBase64(item.data);
            metrics.base64Ms += performance.now() - base64Started;
            const bridgeStarted = performance.now();
            const ok = AndroidBridge.writeWebCodecsChunk(encoded, item.timestamp, item.keyFrame);
            metrics.bridgeMs += performance.now() - bridgeStarted;
            metrics.bridgeCalls++;
            metrics.bridgeBytes += item.data.length;
            if (!ok) throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menulis frame.");
            written++;
          }
        } else {
          const base64Started = performance.now();
          const encoded = toBase64(packed);
          metrics.base64Ms += performance.now() - base64Started;
          const bridgeStarted = performance.now();
          const count = AndroidBridge.writeWebCodecsBatch(encoded);
          metrics.bridgeMs += performance.now() - bridgeStarted;
          metrics.bridgeCalls++;
          metrics.bridgeBytes += batchBytes;
          if (count !== batch.length) {
            throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menulis batch frame H.264.");
          }
          written += count;
        }
        return true;
      } catch (error) {
        failure = error;
        return false;
      }
    }

    const encoder = new VideoEncoder({
      output: chunk => {
        if (failure) return;
        try {
          const copyStarted = performance.now();
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          metrics.outputCopyMs += performance.now() - copyStarted;
          metrics.outputChunks++;
          metrics.outputBytes += data.length;
          pendingChunks.push({
            data,
            timestamp: chunk.timestamp,
            keyFrame: chunk.type === "key"
          });
          pendingBytes += data.length + 13;
        } catch (error) { failure = error; }
      },
      error: error => { failure = error; }
    });

    const withTimeout = (promise, ms, message) => {
      let timer = 0;
      return Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), ms);
        })
      ]).finally(() => clearTimeout(timer));
    };

    const pipelineStarted = performance.now();
    try {
      encoder.configure(config);
      logRender("Mode cepat (WebCodecs): " + config.codec + " · antrean " + maxQueue +
        " frame · transfer " + (useBinaryTransport ? "ArrayBuffer" : "Base64 fallback") +
        " · pemeriksaan " + ((performance.now() - supportStarted) / 1000).toFixed(2) + " dtk.");

      for (let frame = 0; frame < frameCount; frame++) {
        if (exportCancelled) throw new Error("Render dibatalkan.");
        if (failure) throw failure;

        const drawStarted = performance.now();
        engine.renderAt(frame / rate);
        metrics.drawMs += performance.now() - drawStarted;

        const frameStarted = performance.now();
        const videoFrame = new VideoFrame(canvas, {
          timestamp: Math.round(frame * 1000000 / rate),
          duration: Math.round(1000000 / rate)
        });
        metrics.frameMs += performance.now() - frameStarted;

        const encodeStarted = performance.now();
        try {
          encoder.encode(videoFrame, { keyFrame: frame % rate === 0 });
        } finally {
          videoFrame.close();
        }
        metrics.encodeCallMs += performance.now() - encodeStarted;
        metrics.maxObservedQueue = Math.max(metrics.maxObservedQueue, encoder.encodeQueueSize);

        const waitStarted = performance.now();
        while (encoder.encodeQueueSize > maxQueue && !failure) {
          if (performance.now() - waitStarted > 15000) throw new Error("Encoder tidak merespons.");
          await new Promise(resolve => {
            let timer = 0;
            const done = () => {
              clearTimeout(timer);
              encoder.removeEventListener("dequeue", done);
              resolve();
            };
            timer = setTimeout(done, 20);
            encoder.addEventListener("dequeue", done, { once: true });
          });
        }
        metrics.encoderQueueWaitMs += performance.now() - waitStarted;
        if (failure) throw failure;

        // Bound both outstanding packets and their combined bytes; ACKs are
        // tracked independently while the encoder continues producing output.
        if (pendingChunks.length >= 12 || pendingBytes >= 512 * 1024) {
          if (!await flushWebCodecsBatch(true)) throw failure || new Error("Transfer H.264 gagal.");
        }

        if (frame % 10 === 0 || frame === frameCount - 1) {
          const progress = Math.round((frame + 1) / frameCount * 100);
          $("exportProgressBar").style.width = progress + "%";
          $("exportStatus").textContent =
            "Render cepat " + progress + "% · Frame " + (frame + 1) + "/" + frameCount;
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }

      const flushStarted = performance.now();
      await withTimeout(encoder.flush(), 30000, "Encoder timeout saat flush.");
      metrics.flushMs = performance.now() - flushStarted;
      if (failure) throw failure;
      while (pendingChunks.length) {
        if (!await flushWebCodecsBatch(true)) throw failure || new Error("Gagal mengirim batch frame.");
        if (failure) throw failure;
      }
      await Promise.all(binaryPending);
      if (failure) throw failure;
      if (written !== frameCount) throw new Error("Jumlah frame tidak lengkap (" + written + "/" + frameCount + ").");

      const seconds = (performance.now() - pipelineStarted) / 1000;
      const avg = value => (value / frameCount).toFixed(1);
      logRender("Diagnostik/frame: gambar " + avg(metrics.drawMs) + " ms · VideoFrame " +
        avg(metrics.frameMs) + " ms · encode() " + avg(metrics.encodeCallMs) +
        " ms · antrean encoder " + avg(metrics.encoderQueueWaitMs) + " ms.");
      logRender("Transfer H.264: salin output " + (metrics.outputCopyMs / 1000).toFixed(2) +
        " dtk · pack " + (metrics.packMs / 1000).toFixed(2) + " dtk · Base64 " +
        (metrics.base64Ms / 1000).toFixed(2) + " dtk · AndroidBridge " +
        (metrics.bridgeMs / 1000).toFixed(2) + " dtk / " + metrics.bridgeCalls +
        " panggilan · tunggu ACK " + (metrics.ackWaitMs / 1000).toFixed(2) +
        " dtk / " + metrics.binaryPackets + " paket · " +
        "puncak outstanding " + metrics.maxOutstandingPackets + " paket / " +
        (metrics.maxOutstandingBytes / (1024 * 1024)).toFixed(2) + " MiB · " +
        (metrics.bridgeBytes / (1024 * 1024)).toFixed(2) + " MiB.");
      if (useBinaryTransport) {
        logRender("Detail binary: lock native " + (metrics.nativeLockWaitMs / 1000).toFixed(2) +
          " dtk · validasi paket " + (metrics.nativeValidationMs / 1000).toFixed(2) +
          " dtk · tulis muxer " + (metrics.nativeMuxerWriteMs / 1000).toFixed(2) +
          " dtk · transport/ACK di luar callback " +
          (metrics.transportAckOverheadMs / 1000).toFixed(2) + " dtk.");
      }
      logRender("Encoder: flush " + (metrics.flushMs / 1000).toFixed(2) + " dtk · output " +
        metrics.outputChunks + " chunk / " + (metrics.outputBytes / (1024 * 1024)).toFixed(2) +
        " MiB · antrean puncak " + metrics.maxObservedQueue + " · pipeline " + seconds.toFixed(2) + " dtk.");
      return true;
    } finally {
      if (encoder.state !== "closed") encoder.close();
    }
  }

  function logRender(message) {
    const box = $("renderLogs");
    if (box) box.textContent = (box.textContent + "\n[" + new Date().toLocaleTimeString() + "] " + message).slice(-5000);
  }
  document.querySelectorAll(".preset-btn").forEach(button => button.addEventListener("click", () => {
    document.querySelectorAll(".preset-btn").forEach(item => item.classList.remove("active"));
    button.classList.add("active");
    resolutionInput.value = button.dataset.size;
    const bitrates = {"1280x720":"8", "1920x1080":"16", "2560x1440":"25", "3840x2160":"45"};
    $("bitrate").value = bitrates[button.dataset.size] || "16";
  }));
  $("exportButton").addEventListener("click", exportVideo);
  $("cancelExportButton").addEventListener("click", () => { exportCancelled = true; logRender("Permintaan pembatalan diterima."); });

  async function exportVideo() {
    if (previewRendering || playing) stopPlayback();
    if (!window.AndroidBridge ||
        typeof AndroidBridge.startNativeVideoEncoder !== "function") {
      $("exportStatus").textContent = "Encoder native belum tersedia. Perbarui APK terlebih dahulu.";
      return;
    }
    if ($("exportFormat").value === "webm") {
      $("exportStatus").textContent = "Encoder native saat ini menghasilkan MP4. Pilih MP4.";
      return;
    }

    const dims = resolutionInput.value.split("x").map(Number);
    const ratio = ratioInput.value;
    let outW = dims[0], outH = dims[1];
    if (ratio === "9:16") {
      outW = Math.min(dims[0], dims[1]);
      outH = Math.max(dims[0], dims[1]);
    } else if (ratio === "1:1") {
      outW = outH = Math.min(dims[0], dims[1]);
    }
    // AVC/YUV420 membutuhkan dimensi genap.
    outW -= outW % 2;
    outH -= outH % 2;

    const exportDuration = duration;
    const exportFps = fps;
    const previewCanvas = engine.getCanvas();
    const old = { width: previewCanvas.width, height: previewCanvas.height };
    const renderCanvas = document.createElement("canvas");
    const frameCount = Math.max(1, Math.round(exportDuration * exportFps));
    const bitrate = Math.max(1, Number($("bitrate").value) || 16) * 1000000;
    const filename = "MotionForge-" + Date.now() + ".mp4";
    let nativeStarted = false;
    let mp4FinalizeMs = 0;

    exportCancelled = false;
    $("exportButton").disabled = true;
    $("cancelExportButton").disabled = false;
    $("downloadVideo").hidden = true;
    $("exportProgressBar").style.width = "0%";

    try {
      $("exportStatus").textContent = "Menyiapkan encoder Android...";
      engine.setRenderTarget(renderCanvas);
      engine.setOutputSize(outW, outH);

      const startedAt = performance.now();
      let fast = false;
      try {
        nativeStarted = true;
        fast = await encodeWithWebCodecs(renderCanvas, outW, outH, exportFps, bitrate, filename, frameCount);
      } catch (error) {
        if (exportCancelled) throw error;
        logRender("Mode cepat gagal: " + error.message + " Beralih ke cara lama.");
      }

      if (!fast) {
        AndroidBridge.cancelNativeVideoEncoder();
        nativeStarted = false;
        logRender("Memakai mode lama (lebih lambat).");
      const nativeResult = AndroidBridge.startNativeVideoEncoder(
        outW, outH, exportFps, bitrate, filename
      );
      if (!nativeResult || !nativeResult.startsWith("OK:")) {
        throw new Error((nativeResult || "Encoder gagal dimulai.").replace(/^ERROR:/, ""));
      }
      nativeStarted = true;
      logRender("Encoder native AVC aktif: " + nativeResult.substring(3));
      logRender("Render berbasis timestamp: " + outW + "x" + outH +
        ", " + exportFps + " FPS, " + exportDuration + " detik. Output MP4.");

      const readCanvas = document.createElement("canvas");
      readCanvas.width = outW;
      readCanvas.height = outH;
      const renderContext = readCanvas.getContext("2d", { willReadFrequently: true });
      if (!renderContext) throw new Error("Tidak dapat membaca frame Canvas.");

      // Setiap frame diberi timestamp timeline. Kecepatan encoding tidak
      // mengubah durasi media; proses boleh lebih lama dari durasi video.
      const chunkSize = 192 * 1024;
      for (let frame = 0; frame < frameCount; frame++) {
        if (exportCancelled) throw new Error("Render dibatalkan.");

        const frameTime = frame / exportFps;
        engine.renderAt(frameTime);

        if (!AndroidBridge.beginNativeFrame()) {
          throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menyiapkan frame.");
        }

        renderContext.drawImage(renderCanvas, 0, 0);
        const pixels = renderContext.getImageData(0, 0, outW, outH).data;
        for (let offset = 0; offset < pixels.length; offset += chunkSize) {
          const end = Math.min(offset + chunkSize, pixels.length);
          if (!AndroidBridge.writeNativeFrameChunk(toBase64(pixels.subarray(offset, end)))) {
            throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal mengirim data frame ke encoder.");
          }
        }

        const timestampUs = Math.round(frame * 1000000 / exportFps);
        if (!AndroidBridge.submitNativeFrame(timestampUs)) {
          throw new Error(AndroidBridge.getNativeEncoderError() || "Encoder gagal memproses frame.");
        }

        // Perbarui layar tiap 10 frame saja agar tidak memperlambat render.
        if (frame % 10 === 0 || frame === frameCount - 1) {
          const progress = Math.round((frame + 1) / frameCount * 100);
          $("exportProgressBar").style.width = progress + "%";
          $("exportStatus").textContent =
            "Encoding MP4 " + progress + "% · Frame " + (frame + 1) + "/" + frameCount;
          logRender("Frame " + (frame + 1) + "/" + frameCount + " · " + frameTime.toFixed(3) + "s");
        }

        // Beri kesempatan UI menerima tombol batal.
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      }

      if (exportCancelled) throw new Error("Render dibatalkan.");
      const audioCount = window.MotionAudio && MotionAudio.getTrackCount ? MotionAudio.getTrackCount() : 0;
      if (audioCount > 0) {
        $("exportStatus").textContent = "Merender dan mencampur " + audioCount + " track audio...";
        const audioMixStarted = performance.now();
        const wav = await MotionAudio.exportWav(exportDuration, 44100);
        logRender("Audio mix WAV: " + ((performance.now() - audioMixStarted) / 1000).toFixed(2) +
          " dtk · " + (wav ? (wav.length / (1024 * 1024)).toFixed(2) : "0") + " MiB.");
        if (exportCancelled) throw new Error("Render dibatalkan.");
        if (!wav || !AndroidBridge.beginNativeAudio()) {
          throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menyiapkan audio untuk MP4.");
        }
        const audioTransferStarted = performance.now();
        let audioTransferCalls = 0;
        const audioChunkSize = 96 * 1024;
        for (let offset = 0; offset < wav.length; offset += audioChunkSize) {
          if (exportCancelled) throw new Error("Render dibatalkan.");
          const end = Math.min(offset + audioChunkSize, wav.length);
          if (!AndroidBridge.writeNativeAudioChunk(toBase64(wav.subarray(offset, end)))) {
            throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal mengirim data audio.");
          }
          audioTransferCalls++;
          const progress = Math.round((offset + (end - offset)) / wav.length * 100);
          $("exportStatus").textContent = "Menyiapkan audio AAC " + progress + "%";
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        logRender("Transfer WAV: " + ((performance.now() - audioTransferStarted) / 1000).toFixed(2) +
          " dtk · " + audioTransferCalls + " panggilan bridge.");
        const audioMuxStarted = performance.now();
        if (!AndroidBridge.finishNativeVideoEncoderWithAudio()) {
          throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menggabungkan audio dan video.");
        }
        mp4FinalizeMs = performance.now() - audioMuxStarted;
        logRender("Metrik finalisasi MP4 + AAC: " + (mp4FinalizeMs / 1000).toFixed(2) + " dtk.");
      } else {
        $("exportStatus").textContent = "Menyelesaikan MP4...";
        const finalizeStarted = performance.now();
        if (!AndroidBridge.finishNativeVideoEncoder()) {
          nativeStarted = false;
          throw new Error(AndroidBridge.getNativeEncoderError() || "Gagal menyelesaikan MP4.");
        }
        mp4FinalizeMs = performance.now() - finalizeStarted;
        logRender("Metrik finalisasi MP4 native: " + (mp4FinalizeMs / 1000).toFixed(2) + " dtk.");
      }
      nativeStarted = false;

      const link = $("downloadVideo");
      link.hidden = false;
      link.removeAttribute("href");
      link.textContent = "TERSIMPAN · " + filename;
      $("exportStatus").textContent =
        "Video MP4 berhasil disimpan ke Download/MotionForge.";
      $("exportProgressBar").style.width = "100%";
      logRender((fast ? "Mode cepat" : "Mode lama") + " · waktu render " +
        ((performance.now() - startedAt) / 1000).toFixed(1) + " detik.");
      $("exportStatus").textContent += " (" + (fast ? "mode cepat" : "mode lama") + ", " +
        ((performance.now() - startedAt) / 1000).toFixed(1) + " detik)";
      logRender("Selesai. " + frameCount + " frame, durasi timeline " +
        duration + " detik. Tersimpan di Download/MotionForge/" + filename);
    } catch (error) {
      if (nativeStarted) {
        try { AndroidBridge.cancelNativeVideoEncoder(); } catch (_) {}
      }
      try { if (window.AndroidBridge && AndroidBridge.cancelNativeAudio) AndroidBridge.cancelNativeAudio(); } catch (_) {}
      const message = error && error.message ? error.message : String(error);
      $("exportStatus").textContent = "Render gagal: " + message;
      logRender("ERROR: " + message);
    } finally {
      try {
        engine.setRenderTarget(previewCanvas);
        engine.setOutputSize(old.width, old.height);
        draw(Math.min(currentTime, duration));
      } catch (restoreError) {
        logRender("Peringatan pemulihan preview: " + restoreError.message);
      }
      $("exportButton").disabled = false;
      $("cancelExportButton").disabled = true;
    }
  }

  editor.value = exampleCode;
  updateFPS();
  updateDuration();
  applyScene();
  runUserCode();
  draw(0);
})();