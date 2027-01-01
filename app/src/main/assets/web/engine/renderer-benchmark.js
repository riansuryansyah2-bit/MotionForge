(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const modes = ["2d", "webgl1", "webgl2"];
  const wait = () => new Promise(resolve => setTimeout(resolve, 0));

  function parseList(value, parser) {
    const items = value.split(",").map(item => parser(item.trim())).filter(item => Number.isFinite(item) && item > 0);
    if (!items.length) throw new Error("Setiap daftar benchmark harus berisi angka yang valid.");
    return Array.from(new Set(items));
  }

  function drawLayers(context, width, height, time, count) {
    context.clearRect(0, 0, width, height);
    const gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#11152b");
    gradient.addColorStop(1, "#28134b");
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
    for (let layer = 0; layer < count; layer++) {
      const phase = time * (0.5 + layer * 0.07) + layer * 1.7;
      const x = (0.5 + Math.sin(phase) * 0.42) * width;
      const y = (0.5 + Math.cos(phase * 0.9) * 0.42) * height;
      const radius = Math.max(2, Math.min(width, height) * (0.015 + layer % 4 * 0.004));
      context.globalAlpha = 0.25 + layer % 5 * 0.12;
      context.fillStyle = ["#a58aff", "#56d9ff", "#ff8bd4", "#b7ff8a"][layer % 4];
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
    context.fillStyle = "#fff";
    context.font = "bold " + Math.max(14, Math.min(width, height) * 0.055) + "px sans-serif";
    context.textAlign = "center";
    context.fillText("MOTION FORGE · " + count + " LAYERS", width / 2, height / 2);
  }

  function comparePixels(expected, actual) {
    let total = 0;
    let samples = 0;
    let max = 0;
    for (let i = 0; i < Math.min(expected.length, actual.length); i++) {
      const difference = Math.abs(expected[i] - actual[i]);
      total += difference;
      samples++;
      max = Math.max(max, difference);
    }
    return { meanAbsoluteError: samples ? total / samples : 0, maxChannelError: max, samples };
  }

  function samplePixels(image, width, height) {
    const columns = Math.min(64, width);
    const rows = Math.min(64, height);
    const samples = new Uint8Array(columns * rows * 4);
    let offset = 0;
    for (let row = 0; row < rows; row++) {
      const y = Math.min(height - 1, Math.floor((row + 0.5) * height / rows));
      for (let column = 0; column < columns; column++) {
        const x = Math.min(width - 1, Math.floor((column + 0.5) * width / columns));
        const pixelOffset = (y * width + x) * 4;
        samples[offset++] = image[pixelOffset];
        samples[offset++] = image[pixelOffset + 1];
        samples[offset++] = image[pixelOffset + 2];
        samples[offset++] = image[pixelOffset + 3];
      }
    }
    return samples;
  }

  async function verifyVideoIntegrity(canvas, width, height, rate, frameCount) {
    if (typeof VideoEncoder === "undefined" || typeof VideoDecoder === "undefined" ||
        typeof EncodedVideoChunk === "undefined" || typeof VideoFrame === "undefined") {
      return { status: "skipped", reason: "WebCodecs encode/decode tidak tersedia." };
    }

    let failureReason = "";
    for (const codec of ["avc1.42001E", "vp8"]) {
      const config = {
        codec,
        width,
        height,
        bitrate: Math.max(250000, width * height * rate * 0.08),
        framerate: rate,
        ...(codec.startsWith("avc") ? { avc: { format: "annexb" } } : {})
      };
      try {
        const encoderSupport = await VideoEncoder.isConfigSupported(config);
        const decoderSupport = await VideoDecoder.isConfigSupported({
          codec, codedWidth: width, codedHeight: height
        });
        if (!encoderSupport.supported || !decoderSupport.supported) continue;

        const encoded = [];
        let decoderConfig = null;
        let encoderFailure = null;
        const encoder = new VideoEncoder({
          output(chunk, metadata) {
            try {
              const data = new Uint8Array(chunk.byteLength);
              chunk.copyTo(data);
              encoded.push({ type: chunk.type, timestamp: chunk.timestamp, duration: chunk.duration, data });
              if (metadata && metadata.decoderConfig) decoderConfig = metadata.decoderConfig;
            } catch (error) {
              encoderFailure = error;
            }
          },
          error(error) { encoderFailure = error; }
        });
        let decoder;
        const decoded = [];
        let decoderFailure = null;
        try {
          encoder.configure(encoderSupport.config);
          for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
            const timestamp = Math.round(frameIndex * 1000000 / rate);
            const frame = new VideoFrame(canvas, {
              timestamp,
              duration: Math.round(1000000 / rate)
            });
            try { encoder.encode(frame, { keyFrame: frameIndex === 0 }); }
            finally { frame.close(); }
          }
          await encoder.flush();
          if (encoderFailure) throw encoderFailure;
          if (encoded.length !== frameCount || encoded.some(chunk => chunk.data.byteLength === 0)) {
            throw new Error("Jumlah atau ukuran chunk hasil encode tidak valid.");
          }

          decoder = new VideoDecoder({
            output(frame) {
              decoded.push({
                width: frame.displayWidth,
                height: frame.displayHeight,
                timestamp: frame.timestamp
              });
              frame.close();
            },
            error(error) { decoderFailure = error; }
          });
          decoder.configure(decoderConfig || {
            codec,
            codedWidth: width,
            codedHeight: height
          });
          for (const chunk of encoded) decoder.decode(new EncodedVideoChunk(chunk));
          await decoder.flush();
          if (decoderFailure) throw decoderFailure;
          if (decoded.length !== frameCount || decoded.some((frame, index) =>
            frame.width !== width || frame.height !== height ||
            frame.timestamp !== Math.round(index * 1000000 / rate))) {
            throw new Error("Frame hasil decode tidak lengkap atau metadata-nya berubah.");
          }
          return { status: "passed", codec, frames: decoded.length };
        } finally {
          if (encoder.state !== "closed") encoder.close();
          if (decoder && decoder.state !== "closed") decoder.close();
        }
      } catch (error) {
        failureReason = error && error.message ? error.message : String(error);
      }
    }
    return failureReason
      ? { status: "failed", reason: failureReason }
      : { status: "skipped", reason: "Codec encoder/decoder yang cocok tidak tersedia." };
  }

  async function measureRenderer(renderer, source, target, sourceContext, targetContext,
    mode, width, height, rate, layerCount, frames, useEffects, useTransforms, baselinePixels) {
    renderer.setEffects(useEffects ? {
      brightness: 0.015,
      contrast: 1.04,
      scaleX: useTransforms ? 0.96 : 1,
      scaleY: useTransforms ? 0.94 : 1,
      translateX: useTransforms ? 0.03 : 0,
      translateY: useTransforms ? -0.02 : 0
    } : null);
    const warmupFrames = Math.min(3, frames);
    for (let frame = 0; frame < warmupFrames; frame++) {
      drawLayers(sourceContext, width, height, frame / rate, layerCount);
      renderer.present(source, width, height);
    }
    renderer.setMetricsEnabled(true);
    const timerAvailable = renderer.setGpuTimingEnabled(true);
    const metrics = { sceneRenderMs: 0, textureUploadCallMs: 0, drawSubmitMs: 0, compositeCopyMs: 0, syncReadbackMs: 0, videoFrameCreationMs: 0, gpuMs: [] };
    let integrity = { checked: 0, passed: true, reason: "" };
    let visual = null;
    const videoFrameAvailable = typeof VideoFrame !== "undefined";

    for (let frame = 0; frame < frames; frame++) {
      const renderStarted = performance.now();
      drawLayers(sourceContext, width, height, frame / rate, layerCount);
      metrics.sceneRenderMs += performance.now() - renderStarted;
      const presentMetrics = renderer.present(source, width, height) || {};
      metrics.textureUploadCallMs += presentMetrics.uploadCallMs || 0;
      metrics.drawSubmitMs += presentMetrics.drawSubmitMs || 0;
      metrics.compositeCopyMs += presentMetrics.outputCopyMs || 0;

      if (videoFrameAvailable) {
        const timestamp = Math.round(frame * 1000000 / rate);
        const frameStarted = performance.now();
        const videoFrame = new VideoFrame(target, {
          timestamp,
          duration: Math.round(1000000 / rate)
        });
        metrics.videoFrameCreationMs += performance.now() - frameStarted;
        integrity.checked++;
        if (videoFrame.displayWidth !== width || videoFrame.displayHeight !== height ||
            videoFrame.timestamp !== timestamp) {
          integrity.passed = false;
          integrity.reason = "Dimensi atau timestamp VideoFrame tidak cocok.";
        }
        videoFrame.close();
      }
    }

    renderer.setGpuTimingEnabled(false);
    for (let attempt = 0; timerAvailable && attempt < 10; attempt++) {
      metrics.gpuMs.push(...renderer.pollGpuTimers());
      if (metrics.gpuMs.length >= frames) break;
      await wait();
    }

    const syncStarted = performance.now();
    const image = targetContext.getImageData(0, 0, width, height).data;
    metrics.syncReadbackMs = performance.now() - syncStarted;
    const pixels = samplePixels(image, width, height);
    if (baselinePixels) visual = comparePixels(baselinePixels, pixels);
    const videoIntegrity = await verifyVideoIntegrity(target, width, height, rate, frames);
    const info = renderer.getInfo();
    const preview = document.createElement("canvas");
    const previewScale = Math.min(1, 480 / width, 320 / height);
    preview.width = Math.max(1, Math.round(width * previewScale));
    preview.height = Math.max(1, Math.round(height * previewScale));
    preview.getContext("2d").drawImage(target, 0, 0, preview.width, preview.height);

    return {
      mode,
      activeMode: info.activeMode,
      fallbackReason: info.fallbackReason,
      resourceInfo: {
        estimatedGpuBytes: info.estimatedGpuBytes || 0,
        maxTextureSize: info.maxTextureSize || 0
      },
      metrics,
      visual,
      videoIntegrity,
      integrity: videoFrameAvailable ? integrity : { checked: 0, passed: null, reason: "VideoFrame tidak didukung." },
      gpuTimerAvailable: timerAvailable,
      pixels,
      preview
    };
  }

  function benchmarkMode(mode, width, height, rate, layerCount, frames, useEffects, useTransforms, baselinePixels) {
    const source = document.createElement("canvas");
    const target = document.createElement("canvas");
    source.width = target.width = width;
    source.height = target.height = height;
    const sourceContext = source.getContext("2d", { alpha: false });
    const targetContext = target.getContext("2d", { willReadFrequently: true });
    if (!sourceContext || !targetContext) throw new Error("Canvas 2D tidak tersedia.");
    const renderer = window.MotionRenderers.createRenderer(target, mode);
    return measureRenderer(renderer, source, target, sourceContext, targetContext,
      mode, width, height, rate, layerCount, frames, useEffects, useTransforms, baselinePixels)
      .finally(() => renderer.dispose());
  }

  async function run() {
    $("run").disabled = true;
    $("previews").replaceChildren();
    const lines = [];
    const frameCount = Math.floor(Math.max(3, Math.min(120, Number($("samples").value) || 12)));
    const resolutions = $("resolutions").value.split(",").map(value => {
      const match = value.trim().match(/^(\d+)x(\d+)$/);
      if (!match) throw new Error("Resolusi harus memakai format WIDTHxHEIGHT.");
      const width = Number(match[1]);
      const height = Number(match[2]);
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new Error("Resolusi harus memiliki lebar dan tinggi positif yang valid.");
      }
      return [width, height];
    });
    const parsePositiveInteger = value => {
      const number = Number(value);
      return Number.isSafeInteger(number) ? number : NaN;
    };
    const rates = parseList($("rates").value, parsePositiveInteger);
    const layerCounts = parseList($("layerCounts").value, parsePositiveInteger);
    const effects = $("effects").checked;
    const transforms = $("transforms").checked;
    for (const [width, height] of resolutions) {
      for (const rate of rates) {
        for (const layers of layerCounts) {
          let baselinePixels = null;
          const scenarioPreviews = [];
          for (const mode of modes) {
            let result;
            try {
              result = await benchmarkMode(mode, width, height, rate, layers, frameCount, effects, transforms, baselinePixels);
              if (mode === "2d") baselinePixels = result.pixels;
              const msPerFrame = value => (value / frameCount).toFixed(2);
              const gpu = result.gpuTimerAvailable
                ? "GPU timer " + (result.metrics.gpuMs.length ? (result.metrics.gpuMs.reduce((sum, value) => sum + value, 0) / result.metrics.gpuMs.length).toFixed(2) + " ms" : "query pending")
                : "GPU timer unavailable";
              const visual = result.visual
                ? "visual 64x64 sample MAE " + result.visual.meanAbsoluteError.toFixed(2) + " / max " + result.visual.maxChannelError
                : "Canvas 2D reference";
              lines.push(
                width + "x" + height + " · " + rate + " FPS · " + layers + " layers · requested " + mode +
                " · transforms " + (transforms ? "on" : "off") +
                " / active " + result.activeMode + " | scene " + msPerFrame(result.metrics.sceneRenderMs) +
                " ms · GPU estimate " + (result.resourceInfo.estimatedGpuBytes / (1024 * 1024)).toFixed(1) +
                " MiB / max texture " + (result.resourceInfo.maxTextureSize || "n/a") +
                " · texture upload call " + msPerFrame(result.metrics.textureUploadCallMs) +
                " ms · draw submission " + msPerFrame(result.metrics.drawSubmitMs) +
                " ms · output composite " + msPerFrame(result.metrics.compositeCopyMs) +
                " ms · explicit readback " + result.metrics.syncReadbackMs.toFixed(2) +
                " ms · VideoFrame " + (result.integrity.checked ? msPerFrame(result.metrics.videoFrameCreationMs) + " ms (" +
                  result.integrity.checked + " checked, " + (result.integrity.passed ? "ok" : result.integrity.reason) + ")" : result.integrity.reason) +
                " · video encode/decode " + (result.videoIntegrity.status === "passed"
                  ? result.videoIntegrity.codec + " " + result.videoIntegrity.frames + " frames ok"
                  : result.videoIntegrity.reason) +
                " · " + gpu + " · " + visual
              );
              const figure = document.createElement("figure");
              const caption = document.createElement("figcaption");
              caption.textContent = width + "x" + height + " · " + rate + " FPS · " + mode + " → " + result.activeMode;
              figure.append(caption, result.preview);
              scenarioPreviews.push(figure);
            } catch (error) {
              lines.push(width + "x" + height + " · " + rate + " FPS · " + layers + " layers · " + mode + " failed: " + error.message);
              if (mode === "2d") baselinePixels = null;
            }
            $("results").textContent = lines.join("\n");
            await wait();
          }
          $("previews").replaceChildren(...scenarioPreviews);
        }
      }
    }
    $("results").textContent = lines.join("\n") +
      "\n\nCatatan: benchmark ini mengukur rasterisasi scene Canvas yang sama untuk semua backend; WebGL menguji upload, shader, dan compositing tahap akhir. Tidak memakai waktu draw-call sebagai estimasi waktu GPU. Readback dilakukan terpisah dan sengaja menimbulkan sinkronisasi.";
    $("run").disabled = false;
  }

  $("run").addEventListener("click", () => {
    run().catch(error => {
      $("results").textContent = "Benchmark gagal: " + error.message;
      $("run").disabled = false;
    });
  });
})();
