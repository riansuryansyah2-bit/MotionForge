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
  let lastClearedCode = null;

  $("clearCodeButton").addEventListener("click", function () {
    if (!editor.value) {
      $("codeStatus").textContent = "Editor kode sudah kosong.";
      return;
    }
    if (!window.confirm("Hapus seluruh kode animasi dari editor?")) return;

    lastClearedCode = editor.value;
    editor.value = "";
    $("undoClearButton").disabled = false;
    $("codeStatus").textContent = "Kode animasi dihapus. Tekan UNDO CLEAR untuk mengembalikannya.";
    $("codeStatus").style.color = "";
    editor.focus();
  });

  $("undoClearButton").addEventListener("click", function () {
    if (lastClearedCode === null) return;
    editor.value = lastClearedCode;
    lastClearedCode = null;
    $("undoClearButton").disabled = true;
    $("codeStatus").textContent = "Kode sebelum Clear berhasil dipulihkan. Tekan RUN CODE untuk menjalankannya.";
    $("codeStatus").style.color = "";
    editor.focus();
  });

  $("pasteCodeButton").addEventListener("click", async function () {
    let pastedText = "";
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.getClipboardText === "function") {
        pastedText = window.AndroidBridge.getClipboardText() || "";
      } else if (navigator.clipboard && navigator.clipboard.readText) {
        pastedText = await navigator.clipboard.readText();
      } else {
        throw new Error("Akses clipboard tidak tersedia.");
      }

      if (!pastedText) {
        $("codeStatus").textContent = "Clipboard kosong atau tidak berisi teks.";
        return;
      }

      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      if (typeof editor.setRangeText === "function") {
        editor.setRangeText(pastedText, start, end, "end");
      } else {
        editor.value = editor.value.slice(0, start) + pastedText + editor.value.slice(end);
        const cursor = start + pastedText.length;
        editor.setSelectionRange(cursor, cursor);
      }
      editor.focus();
      $("codeStatus").textContent = "Kode dari clipboard berhasil ditempel. Tekan RUN CODE untuk menjalankannya.";
      $("codeStatus").style.color = "";
    } catch (error) {
      $("codeStatus").textContent = "Paste gagal: " + (error && error.message ? error.message : String(error)) +
        ". Coba tempel melalui keyboard Android.";
      $("codeStatus").style.color = "#ffb0a8";
    }
  });

  $("resetCodeButton").addEventListener("click", function () {
    editor.value = exampleCode;
    lastClearedCode = null;
    $("undoClearButton").disabled = true;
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

  editor.value = exampleCode;
  updateFPS();
  updateDuration();
  applyScene();
  runUserCode();
  draw(0);
})();