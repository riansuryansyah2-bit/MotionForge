(function () {
  "use strict";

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
    const frameInterval = 1000 / fps;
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
        await new Promise(resolve => setTimeout(resolve, Math.max(0, frameInterval)));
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
      "Target resolusi dipilih: " + resolutionInput.value +
      ". Saat ini hanya pengaturan proyek; belum ada encoder MP4 final.";
  });


  let exportCancelled = false;
  let activeRecorder = null;
  let selectedMode = "turbo";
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
  document.querySelectorAll(".mode-btn").forEach(button => button.addEventListener("click", () => {
    document.querySelectorAll(".mode-btn").forEach(item => item.classList.remove("active"));
    button.classList.add("active"); selectedMode = button.dataset.mode;
    $("exportStatus").textContent = "Mode " + selectedMode.toUpperCase() + " dipilih. Kecepatan aktual mengikuti perangkat.";
  }));
  $("exportButton").addEventListener("click", exportVideo);
  $("cancelExportButton").addEventListener("click", () => { exportCancelled = true; logRender("Permintaan pembatalan diterima."); });

  function chooseMime() {
    const wanted = $("exportFormat").value;
    const candidates = wanted === "webm" ? ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"] :
      wanted === "mp4" ? ["video/mp4"] : ["video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) throw new Error("MediaRecorder tidak didukung oleh Android System WebView ini.");
    const found = candidates.find(type => MediaRecorder.isTypeSupported(type));
    if (!found) throw new Error(wanted === "mp4" ? "MP4 tidak didukung WebView ini. Pilih Otomatis atau WebM." : "Tidak ada format video yang didukung WebView.");
    if (wanted === "auto" && !found.startsWith("video/mp4")) logRender("MP4 tidak didukung; memakai WebM yang kompatibel.");
    return found;
  }


  async function saveBlobToAndroid(blob, filename, mime) {
    if (!window.AndroidBridge ||
        typeof AndroidBridge.beginVideoSave !== "function") {
      throw new Error("Jembatan penyimpanan Android tidak tersedia.");
    }

    if (!AndroidBridge.beginVideoSave(filename, mime)) {
      throw new Error("Android gagal menyiapkan folder penyimpanan.");
    }

    try {
      const chunkSize = 64 * 1024;

      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, blob.size);
        const bytes = new Uint8Array(
          await blob.slice(offset, end).arrayBuffer()
        );

        let binary = "";
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }

        if (!AndroidBridge.writeVideoChunk(btoa(binary))) {
          throw new Error("Gagal menulis data video ke penyimpanan.");
        }

        const percent = Math.round(end / blob.size * 100);
        $("exportStatus").textContent =
          "Menyimpan video ke Download: " + percent + "%";
      }

      if (!AndroidBridge.finishVideoSave()) {
        throw new Error("Gagal menyelesaikan penyimpanan video.");
      }
    } catch (error) {
      AndroidBridge.cancelVideoSave();
      throw error;
    }
  }

  async function exportVideo() {
    if (previewRendering || playing || activeRecorder) stopPlayback();
    const canvas = engine.getCanvas();
    if (!canvas.captureStream) { $("exportStatus").textContent = "Canvas captureStream tidak didukung WebView."; return; }
    let mime;
    try { mime = chooseMime(); } catch (error) { $("exportStatus").textContent = error.message; logRender(error.message); return; }
    const dims = resolutionInput.value.split("x").map(Number);
    const ratio = ratioInput.value;
    let outW = dims[0], outH = dims[1];
    if (ratio === "9:16") { outW = Math.min(dims[0], dims[1]); outH = Math.max(dims[0], dims[1]); }
    else if (ratio === "1:1") outW = outH = Math.min(dims[0], dims[1]);
    const old = {width:canvas.width, height:canvas.height};
    const frameCount = Math.ceil(duration * fps);
    const chunks = [];
    exportCancelled = false;
    $("exportButton").disabled = true; $("cancelExportButton").disabled = false;
    $("downloadVideo").hidden = true; $("exportProgressBar").style.width = "0%";
    try {
      engine.setOutputSize(outW, outH);
      const stream = canvas.captureStream(fps);
      const bitrate = Math.max(1, Number($("bitrate").value) || 16) * 1000000;
      activeRecorder = new MediaRecorder(stream, {mimeType:mime, videoBitsPerSecond:bitrate});
      activeRecorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
      const stopped = new Promise((resolve, reject) => {
        activeRecorder.onstop = resolve;
        activeRecorder.onerror = event => reject(event.error || new Error("MediaRecorder gagal."));
      });
      activeRecorder.start(1000);
      logRender("Render dimulai: " + outW + "x" + outH + ", " + fps + " FPS, " + duration + " detik, " + mime + ". Mode " + selectedMode + ".");
      $("exportStatus").textContent = "Merekam frame secara berurutan...";
      const frameDelay = 1000 / fps;
      for (let frame = 0; frame < frameCount; frame++) {
        if (exportCancelled) break;
        engine.renderAt(frame / fps);
        const progress = Math.round((frame + 1) / frameCount * 100);
        $("exportProgressBar").style.width = progress + "%";
        $("exportStatus").textContent = "Render " + progress + "% · Frame " + (frame + 1) + "/" + frameCount;
        await new Promise(resolve => setTimeout(resolve, frameDelay));
      }
      activeRecorder.stop(); await stopped;
      stream.getTracks().forEach(track => track.stop());
      if (exportCancelled) { $("exportStatus").textContent = "Render dibatalkan."; logRender("Render dibatalkan pengguna."); return; }
      const blob = new Blob(chunks, {type:mime});
      const ext = mime.startsWith("video/mp4") ? "mp4" : "webm";
      const filename = "MotionForge-" + Date.now() + "." + ext;

      await saveBlobToAndroid(blob, filename, mime);

      const link = $("downloadVideo");
      link.hidden = false;
      link.removeAttribute("href");
      link.textContent = "TERSIMPAN · " + filename;

      $("exportStatus").textContent =
        "Video berhasil disimpan ke Download/MotionForge.";
      logRender("Selesai. Output " + ext.toUpperCase() +
        ", " + (blob.size / 1048576).toFixed(2) + " MB. Tersimpan di Download/MotionForge.");
    } catch (error) {
      $("exportStatus").textContent = "Render gagal: " + error.message; logRender("ERROR: " + error.message);
    } finally {
      if (activeRecorder && activeRecorder.state !== "inactive") { try { activeRecorder.stop(); } catch (_) {} }
      activeRecorder = null;
      engine.setOutputSize(old.width, old.height);
      draw(Math.min(currentTime, duration));
      $("exportButton").disabled = false; $("cancelExportButton").disabled = true;
    }
  }

  editor.value = exampleCode;
  updateFPS();
  updateDuration();
  applyScene();
  runUserCode();
  draw(0);
})();