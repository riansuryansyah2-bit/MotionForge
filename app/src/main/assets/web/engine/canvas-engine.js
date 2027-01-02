(function () {
  "use strict";

  const previewCanvas = document.getElementById("previewCanvas");
  let canvas = previewCanvas;
  let drawingCanvas = document.createElement("canvas");
  let ctx = drawingCanvas.getContext("2d", { alpha: false });
  let renderer = window.MotionRenderers.createRenderer(canvas, "auto");

  let width = 640;
  let height = 360;
  let scene = "particles";
  let title = "MOTION FORGE";
  let userDraw = null;
  let userCode = "";
  let cachedGradient = null;
  let cachedGradientContext = null;
  let cachedGradientWidth = 0;
  let cachedGradientHeight = 0;

  const PARTICLE_COUNT = 65;
  const particleX = new Float32Array(PARTICLE_COUNT);
  const particleY = new Float32Array(PARTICLE_COUNT);
  const particleSpeed = new Float32Array(PARTICLE_COUNT);
  const particleRadius = new Float32Array(PARTICLE_COUNT);
  const particleGroup = new Uint8Array(PARTICLE_COUNT);
  const particleAlpha = [0.25, 0.37, 0.49, 0.61, 0.73];
  const particleStyles = particleAlpha.map(alpha => "rgba(174,155,255," + alpha + ")");
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const seed = i * 12.9898;
    particleX[i] = Math.sin(seed) * 0.5 + 0.5;
    particleY[i] = Math.cos(seed * 1.7) * 0.5 + 0.5;
    particleSpeed[i] = 12 + (i % 7) * 5;
    particleRadius[i] = 1.5 + (i % 4);
    particleGroup[i] = i % particleAlpha.length;
  }

  function invalidateCanvasCache() {
    cachedGradient = null;
    cachedGradientContext = null;
    cachedGradientWidth = 0;
    cachedGradientHeight = 0;
  }

  function invalidateUserCache() {
    if (userDraw) userDraw.cache = undefined;
  }

  function setRatio(ratio) {
    if (ratio === "9:16") {
      width = 360;
      height = 640;
    } else if (ratio === "1:1") {
      width = 540;
      height = 540;
    } else {
      width = 640;
      height = 360;
    }

    resizeCanvases();
    invalidateCanvasCache();
    invalidateUserCache();
    renderAt(0);
  }

  function setOutputSize(w, h) {
    const outputWidth = Math.floor(Number(w));
    const outputHeight = Math.floor(Number(h));
    if (!Number.isFinite(outputWidth) || !Number.isFinite(outputHeight)) {
      throw new Error("Ukuran output harus berupa angka finite.");
    }
    width = Math.max(1, outputWidth);
    height = Math.max(1, outputHeight);
    resizeCanvases();
    invalidateCanvasCache(); invalidateUserCache();
  }
  function getOutputSize() { return { width, height }; }

  function resizeCanvases() {
    canvas.width = width;
    canvas.height = height;
    drawingCanvas.width = width;
    drawingCanvas.height = height;
    if (canvas.width !== width || canvas.height !== height ||
        drawingCanvas.width !== width || drawingCanvas.height !== height) {
      throw new Error("Canvas tidak dapat mengalokasikan ukuran output " + width + "x" + height + ".");
    }
  }

  // Render ke canvas terpisah agar preview editor tidak ikut berubah ukuran
  // selama ekspor resolusi tinggi.
  function setRenderTarget(targetCanvas) {
    if (!targetCanvas || typeof targetCanvas.getContext !== "function") {
      throw new Error("Render target Canvas tidak valid.");
    }
    canvas = targetCanvas;
    renderer.setTarget(targetCanvas);
    resizeCanvases();
    invalidateCanvasCache();
    invalidateUserCache();
    return true;
  }

  function setRenderer(mode) {
    let selected;
    if (mode === "auto") {
      selected = renderer.select("auto");
      renderer.initializeAuto();
    } else if (mode === "webgpu" || mode === "three-webgl") {
      return renderer.initializeAsync(mode).then(result => {
        selected = result;
        renderAt(0);
        return selected;
      });
    } else {
      selected = renderer.select(mode);
    }
    renderAt(0);
    return selected;
  }

  function setScene(name, text) {
    userDraw = null;
    userCode = "";
    scene = name;
    title = text || "MOTION FORGE";
  }

  function compileUserCode(source) {
    const code = String(source || "");
    if (!code.trim()) throw new Error("Editor masih kosong.");

    // Kode berasal dari editor lokal pengguna. Jangan jalankan kode yang tidak dikenal.
    let factory;
    try {
      factory = new Function(
        '"use strict";\n' + code + '\n' +
        '\nif (typeof draw !== "function") {' +
        ' throw new Error("Fungsi draw(ctx, time, width, height) tidak ditemukan.");' +
        ' }\nreturn draw;'
      );
    } catch (error) {
      throw new Error("Syntax error: " + error.message);
    }

    const candidate = factory();
    if (typeof candidate !== "function") {
      throw new Error("Kode harus mendefinisikan function draw(ctx, time, width, height).");
    }

    userDraw = candidate;
    userCode = code;
    scene = "custom";
    return true;
  }

  function background() {
    if (!cachedGradient || cachedGradientContext !== ctx ||
        cachedGradientWidth !== width || cachedGradientHeight !== height) {
      cachedGradient = ctx.createLinearGradient(0, 0, width, height);
      cachedGradient.addColorStop(0, "#11152b");
      cachedGradient.addColorStop(1, "#28134b");
      cachedGradientContext = ctx;
      cachedGradientWidth = width;
      cachedGradientHeight = height;
    }
    ctx.fillStyle = cachedGradient;
    ctx.fillRect(0, 0, width, height);
  }

  function drawTitle(t) {
    const scale = Math.min(width / 640, height / 360);
    const fontSize = Math.max(20, 35 * scale);
    const fade = Math.min(1, Math.max(0, t * 2));
    const movement = Math.max(0, 1 - t * 2) * 35;

    ctx.save();
    ctx.globalAlpha = fade;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold " + fontSize + "px Arial";
    ctx.shadowColor = "#8c70ff";
    ctx.shadowBlur = 18 * scale;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(title, width / 2, height / 2 + movement, width * 0.85);
    ctx.restore();
  }

  function drawParticles(t) {
    background();
    // Kelompokkan lingkaran dengan alpha sama agar Canvas melakukan 5 fill,
    // bukan 65 fill terpisah pada setiap frame.
    for (let group = 0; group < particleAlpha.length; group++) {
      ctx.beginPath();
      for (let i = group; i < PARTICLE_COUNT; i += particleAlpha.length) {
        const xBase = particleX[i] * width;
        const yBase = particleY[i] * height;
        const x = (xBase + Math.sin(t * 0.7 + i) * 25 + width) % width;
        const y = (yBase - t * particleSpeed[i] + height * 3) % height;
        const radius = particleRadius[i];
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
      ctx.fillStyle = particleStyles[group];
      ctx.fill();
    }
    drawTitle(t);
  }

  function drawText(t) {
    background();
    const scale = Math.min(width / 640, height / 360);
    const progress = Math.min(1, Math.max(0, t / 1.5));
    const eased = 1 - Math.pow(1 - progress, 3);
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.globalAlpha = progress;
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "#9c80ff";
    ctx.shadowBlur = 22 * scale;
    ctx.font = "bold " + Math.max(20, 43 * scale) + "px Arial";
    ctx.fillText(title, width / 2, height / 2 + (1 - eased) * 100, width * 0.85);
    ctx.restore();
    ctx.fillStyle = "rgba(180,160,255,.8)";
    ctx.fillRect(width * 0.25, height * 0.65, width * 0.5 * eased, 3);
  }

  function drawOrbit(t) {
    background();
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.27;
    ctx.strokeStyle = "rgba(175,155,255,.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 3; i++) {
      const angle = t * (0.8 + i * 0.25) + i * 2.1;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, 9 + i * 3, 0, Math.PI * 2);
      ctx.fillStyle = ["#a58aff", "#56d9ff", "#ff8bd4"][i];
      ctx.fill();
    }
    drawTitle(t);
  }

  function renderAt(time) {
    const t = Math.max(0, Number(time) || 0);
    if (userDraw) {
      // draw() harus menggambar seluruh frame; clear agar frame sebelumnya tidak tertinggal.
      ctx.clearRect(0, 0, width, height);
      userDraw(ctx, t, width, height);
    } else if (scene === "text") drawText(t);
    else if (scene === "orbit") drawOrbit(t);
    else drawParticles(t);
    return renderer.present(drawingCanvas, width, height);
  }

  function getCapabilities() {
    const caps = window.MotionRenderers.getCapabilities();
    return {
      webgl2: caps.webgl2.supported,
      webgl1: caps.webgl1.supported,
      rendererCapabilities: caps,
      offscreenCanvas: typeof OffscreenCanvas !== "undefined",
      activeRenderer: renderer.getInfo()
    };
  }

  function setEffects(effects) {
    renderer.setEffects(effects);
    renderAt(0);
  }

  window.MotionEngine = {
    renderAt,
    waitForRenderer: function () { return renderer.ready(); },
    setRatio,
    setOutputSize,
    getOutputSize,
    setRenderTarget,
    setRenderer,
    setEffects,
    setScene,
    compileUserCode,
    getCanvas: function () { return canvas; },
    getCapabilities,
    getRendererInfo: function () { return renderer.getInfo(); },
    getUserCode: function () { return userCode; }
  };

  setRatio("16:9");
})();