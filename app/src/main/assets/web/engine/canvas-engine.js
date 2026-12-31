(function () {
  "use strict";

  const previewCanvas = document.getElementById("previewCanvas");
  let canvas = previewCanvas;
  let ctx = canvas.getContext("2d", { alpha: false });

  let width = 640;
  let height = 360;
  let scene = "particles";
  let title = "MOTION FORGE";
  let userDraw = null;
  let userCode = "";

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

    canvas.width = width;
    canvas.height = height;
    invalidateUserCache();
    renderAt(0);
  }

  function setOutputSize(w, h) {
    width = Math.max(1, Math.floor(w)); height = Math.max(1, Math.floor(h));
    canvas.width = width; canvas.height = height; invalidateUserCache(); renderAt(0);
  }
  function getOutputSize() { return { width, height }; }

  // Render ke canvas terpisah agar preview editor tidak ikut berubah ukuran
  // selama ekspor resolusi tinggi.
  function setRenderTarget(targetCanvas) {
    if (!targetCanvas || typeof targetCanvas.getContext !== "function") {
      throw new Error("Render target Canvas tidak valid.");
    }
    canvas = targetCanvas;
    ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!ctx) throw new Error("Canvas 2D tidak tersedia pada render target.");
    invalidateUserCache();
    return true;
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
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#11152b");
    gradient.addColorStop(1, "#28134b");
    ctx.fillStyle = gradient;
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
    for (let i = 0; i < 65; i++) {
      const seed = i * 12.9898;
      const xBase = (Math.sin(seed) * 0.5 + 0.5) * width;
      const yBase = (Math.cos(seed * 1.7) * 0.5 + 0.5) * height;
      const speed = 12 + (i % 7) * 5;
      const x = (xBase + Math.sin(t * 0.7 + i) * 25 + width) % width;
      const y = (yBase - t * speed + height * 3) % height;
      ctx.beginPath();
      ctx.arc(x, y, 1.5 + (i % 4), 0, Math.PI * 2);
      ctx.fillStyle = "rgba(174,155,255," + (0.25 + (i % 5) * 0.12) + ")";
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
      return;
    }
    if (scene === "text") drawText(t);
    else if (scene === "orbit") drawOrbit(t);
    else drawParticles(t);
  }

  function getCapabilities() {
    let webgl2 = false;
    let offscreen = typeof OffscreenCanvas !== "undefined";
    try {
      const test = document.createElement("canvas");
      webgl2 = !!test.getContext("webgl2");
    } catch (_) {}
    return { webgl2, offscreenCanvas: offscreen };
  }

  window.MotionEngine = {
    renderAt,
    setRatio,
    setOutputSize,
    getOutputSize,
    setRenderTarget,
    setScene,
    compileUserCode,
    getCanvas: function () { return canvas; },
    getCapabilities,
    getUserCode: function () { return userCode; }
  };

  setRatio("16:9");
})();