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

  let duration = 10;
  let fps = 30;
  let currentTime = 0;
  let playing = false;
  let previewRendering = false;
  let animationId = 0;
  let lastFrameTime = 0;
  let previewRunId = 0;

  const engine = window.MotionEngine;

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
    updateUI();
  }

  function applyScene() {
    engine.setScene(templateInput.value, titleInput.value.trim() || "MOTION FORGE");
    engine.setRatio(ratioInput.value);
    draw(currentTime);
  }

  function playLoop(timestamp) {
    if (!playing) return;

    const frameInterval = 1000 / Math.min(60, fps);

    if (!lastFrameTime) lastFrameTime = timestamp;

    if (timestamp - lastFrameTime >= frameInterval) {
      const delta = Math.min((timestamp - lastFrameTime) / 1000, 0.1);
      lastFrameTime = timestamp;
      draw(currentTime + delta);

      if (currentTime >= duration) {
        stopPlayback();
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
    const frameCount = Math.ceil(duration * fps);
    const frameInterval = 1000 / fps;
    const start = performance.now();

    $("previewRenderButton").disabled = true;
    $("playButton").disabled = true;
    $("previewStatus").textContent = "RENDERING PREVIEW";
    $("renderInfo").textContent =
      "Menyiapkan preview " + duration + " detik · " + fps +
      " FPS · " + frameCount + " frame.";

    // Simulasi render berurutan pada canvas preview beresolusi rendah.
    // Frame tidak dikumpulkan di RAM dan belum menjadi file video.
    for (let frame = 0; frame <= frameCount; frame++) {
      if (runId !== previewRunId) break;

      const time = Math.min(duration, frame / fps);
      draw(time);

      const progress = Math.min(100, Math.round(frame / frameCount * 100));
      $("renderInfo").textContent =
        "Preview render: " + progress + "% · Frame " +
        frame + "/" + frameCount;

      await new Promise(resolve => {
        setTimeout(resolve, Math.max(0, frameInterval));
      });
    }

    if (runId === previewRunId) {
      draw(0);
      const elapsed = ((performance.now() - start) / 1000).toFixed(1);
      $("renderInfo").textContent =
        "Preview selesai diperiksa. Simulasi: " + elapsed +
        " detik. Belum menghasilkan MP4.";
      $("previewStatus").textContent = "PREVIEW READY";
    }

    previewRendering = false;
    $("previewRenderButton").disabled = false;
    $("playButton").disabled = false;
  }

  $("playButton").addEventListener("click", startPlayback);

  $("pauseButton").addEventListener("click", function () {
    stopPlayback();
    $("previewStatus").textContent = "PAUSED";
  });

  $("stopButton").addEventListener("click", function () {
    stopPlayback();
    draw(0);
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
    draw(Number(timeline.value));
    $("previewStatus").textContent = "SCRUB";
  });

  durationInput.addEventListener("change", updateDuration);
  fpsInput.addEventListener("change", updateFPS);

  $("applyButton").addEventListener("click", applyScene);
  $("previewRenderButton").addEventListener("click", renderPreview);

  templateInput.addEventListener("change", applyScene);
  titleInput.addEventListener("change", applyScene);
  ratioInput.addEventListener("change", applyScene);

  // Resolusi target disimpan sebagai pengaturan proyek.
  // Preview tetap menggunakan canvas ringan untuk menjaga performa HP.
  resolutionInput.addEventListener("change", function () {
    $("renderInfo").textContent =
      "Target ekspor dipilih: " + resolutionInput.value +
      ". Resolusi ekspor final akan digunakan oleh encoder MP4.";
  });

  updateFPS();
  updateDuration();
  applyScene();
  draw(0);
})();
