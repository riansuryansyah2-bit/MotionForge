(function () {
  "use strict";

  const previewCanvas = document.getElementById("previewCanvas");
  let outputCanvas = previewCanvas;
  let gpuPreviewCanvas = null;
  let rendererReady = Promise.resolve(null);
  let canvas = previewCanvas;
  let ctx = canvas.getContext("2d", { alpha: false });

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

    canvas.width = width;
    canvas.height = height;
    invalidateCanvasCache();
    invalidateUserCache();
    renderAt(0);
  }

  function setOutputSize(w, h) {
    width = Math.max(1, Math.floor(w)); height = Math.max(1, Math.floor(h));
    canvas.width = width; canvas.height = height;
    invalidateCanvasCache(); invalidateUserCache(); renderAt(0);
  }
  function getOutputSize() { return { width, height }; }

  // Render ke canvas terpisah agar preview editor tidak ikut berubah ukuran
  // selama ekspor resolusi tinggi.
  async function setRenderTarget(targetCanvas) {
    if (!targetCanvas || typeof targetCanvas.getContext !== "function") {
      throw new Error("Target render tidak valid.");
    }

    if (targetCanvas === canvas && gpuPreviewCanvas &&
        window.MotionRenderer && MotionRenderer.isInitialized()) {
      outputCanvas = gpuPreviewCanvas;
      return true;
    }

    outputCanvas = targetCanvas;

    if (outputCanvas === canvas) {
      return true;
    }

    if (window.MotionRenderer) {
      try {
        rendererReady = MotionRenderer.initialize(canvas, width, height);
        await rendererReady;
        console.info("[Renderer] Siap:", MotionRenderer.getInfo());
        return true;
      } catch (error) {
        rendererReady = Promise.resolve(null);
        console.warn("[Renderer] GPU tidak tersedia, memakai Canvas 2D:", error);
      }
    }

    // Fallback: output canvas tetap menggunakan Canvas 2D.
    const outputContext = outputCanvas.getContext("2d", { alpha: false });
    if (!outputContext) {
      outputCanvas = canvas;
      throw new Error("Canvas 2D fallback tidak tersedia.");
    }

    outputCanvas.width = width;
    outputCanvas.height = height;
    outputContext.drawImage(canvas, 0, 0, width, height);
    return true;
  }

  function setScene(name, text) {
    if (window.MotionRenderer && MotionRenderer.isProjectActive()) {
      MotionRenderer.disposeProject();
    }
    userDraw = null;
    userCode = "";
    scene = name;
    title = text || "MOTION FORGE";
  }

  function compileUserCode(source) {
    if (window.MotionRenderer && MotionRenderer.isProjectActive()) {
      MotionRenderer.disposeProject();
    }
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

  async function renderAt(time) {
    const t = Math.max(0, Number(time) || 0);

    // Scene proyek 3D menggunakan renderer yang sama untuk preview dan export.
    if (
      outputCanvas !== canvas &&
      window.MotionRenderer &&
      MotionRenderer.isInitialized() &&
      MotionRenderer.isProjectActive()
    ) {
      await MotionRenderer.renderProject(t, outputCanvas, width, height);
      return;
    }

    // Scene bawaan partikel dan orbit digambar langsung oleh Three.js.
    // Custom Canvas dan template teks tetap memakai jalur legacy.
    if (
      !userDraw &&
      outputCanvas !== canvas &&
      window.MotionRenderer &&
      MotionRenderer.isInitialized() &&
      (scene === "particles" || scene === "orbit") &&
      typeof MotionRenderer.renderNative === "function"
    ) {
      try {
        await MotionRenderer.renderNative(
          scene, t, outputCanvas, width, height, canvas
        );
        return;
      } catch (error) {
        console.warn("[Renderer] Native scene gagal, mencoba legacy:", error);
      }
    }

    if (userDraw) {
      ctx.clearRect(0, 0, width, height);
      userDraw(ctx, t, width, height);
    } else if (scene === "text") {
      drawText(t);
    } else if (scene === "orbit") {
      drawOrbit(t);
    } else {
      drawParticles(t);
    }

    if (outputCanvas !== canvas) {
      if (window.MotionRenderer && MotionRenderer.isInitialized()) {
        try {
          await MotionRenderer.present(canvas, outputCanvas, width, height);
          return;
        } catch (error) {
          console.error("[Renderer] Present GPU gagal:", error);

          if (typeof MotionRenderer.disable === "function") {
            MotionRenderer.disable(error);
          }
        }
      }

      const outputContext = outputCanvas.getContext("2d", { alpha: false });
      if (outputContext) {
        if (outputCanvas.width !== width || outputCanvas.height !== height) {
          outputCanvas.width = width;
          outputCanvas.height = height;
        }
        outputContext.clearRect(0, 0, width, height);
        outputContext.drawImage(canvas, 0, 0, width, height);
      }
    }
  }

  function getCapabilities() {
    let webgl2 = false;
    let offscreen = typeof OffscreenCanvas !== "undefined";
    try {
      const test = document.createElement("canvas");
      webgl2 = !!test.getContext("webgl2");
    } catch (_) {}
    let webgpu = false;
    try {
      webgpu = !!(navigator.gpu);
    } catch (_) {}

    return {
      webgl2,
      webgl1: false,
      webgpu,
      offscreenCanvas: offscreen,
      activeRenderer: window.MotionRenderer
        ? window.MotionRenderer.getInfo()
        : {
            activeMode: "Canvas 2D",
            initialized: false
          }
    };
  }

  window.MotionEngine = {
    renderAt,
    setRatio,
    setOutputSize,
    getOutputSize,
    setRenderTarget,
    setScene,
    compileUserCode,
    getCanvas: function () { return outputCanvas; },
    getCapabilities,

    waitForRenderer: async function () {
      try {
        await rendererReady;
      } catch (error) {
        console.warn("[Renderer] Inisialisasi GPU gagal:", error);
      }
      return window.MotionRenderer
        ? window.MotionRenderer.getInfo()
        : {
            activeMode: "Canvas 2D",
            threeRevision: null,
            initialized: false
          };
    },

    getRendererInfo: function () {
      if (window.MotionRenderer &&
          typeof window.MotionRenderer.getInfo === "function") {
        return window.MotionRenderer.getInfo();
      }

      return {
        activeMode: "Canvas 2D",
        threeRevision: null,
        initialized: false
      };
    },

    create3DProject: function (options) {
      return MotionRenderer.createProject(options);
    },
    add3DObject: function (type, options) {
      return MotionRenderer.addObject(type, options);
    },
    add3DLight: function (type, options) {
      return MotionRenderer.addLight(type, options);
    },
    load3DTexture: function (url, objectId, options) {
      return MotionRenderer.loadTexture(url, objectId, options);
    },
    load3DModel: function (url, options) {
      return MotionRenderer.loadGLTF(url, options);
    },
    set3DTransform: function (id, transform) {
      return MotionRenderer.setTransform(id, transform);
    },
    set3DCamera: function (options) {
      return MotionRenderer.setCamera(options);
    },
    set3DMaterial: function (id, values) {
      return MotionRenderer.setMaterial(id, values);
    },
    control3DAnimation: function (id, command, options) {
      return MotionRenderer.controlAnimation(id, command, options);
    },
    set3DEnvironment: function (options) {
      return MotionRenderer.setEnvironment(options);
    },
    add3DGroup: function (options) {
      return MotionRenderer.addGroup(options);
    },
    set3DParent: function (childId, parentId) {
      return MotionRenderer.setParent(childId, parentId);
    },
    remove3DObject: function (id) {
      return MotionRenderer.removeObject(id);
    },
    get3DObjectInfo: function (id) {
      return MotionRenderer.getObjectInfo(id);
    },
    get3DAssetManagerInfo: function () {
      return MotionRenderer.getAssetManagerInfo();
    },
    get3DCompressionInfo: function () {
      if (!MotionRenderer.getGLTFCompressionInfo) {
        return {
          draco: false,
          meshopt: false,
          ktx2: false,
          errors: ["API kompresi GLTF belum tersedia."]
        };
      }

      const info = MotionRenderer.getGLTFCompressionInfo();

      return {
        draco: !!info.draco,
        meshopt: !!info.meshopt,
        ktx2: !!info.ktx2,
        errors: Array.isArray(info.errors) ? info.errors.slice() : []
      };
    },
    clear3DAssetCache: function (options) {
      return MotionRenderer.clearAssetCache(options);
    },
    getUserCode: function () { return userCode; }
  };

  setRatio("16:9");

  // Siapkan target GPU preview secara asynchronous.
  // Jika GPU gagal, preview Canvas 2D tetap berjalan.
  (function initializePreviewRenderer() {
    const wrap = previewCanvas.parentElement;
    if (!wrap) return;

    const gpuPreview = document.createElement("canvas");
    gpuPreviewCanvas = gpuPreview;
    gpuPreview.id = "motionGpuPreview";
    gpuPreview.width = previewCanvas.width;
    gpuPreview.height = previewCanvas.height;
    gpuPreview.style.position = "absolute";
    gpuPreview.style.inset = "0";
    gpuPreview.style.width = "100%";
    gpuPreview.style.height = "100%";
    gpuPreview.style.display = "block";
    gpuPreview.style.pointerEvents = "none";

    if (getComputedStyle(wrap).position === "static") {
      wrap.style.position = "relative";
    }

    wrap.appendChild(gpuPreview);
    outputCanvas = gpuPreview;

    setRenderTarget(gpuPreview).then(function () {
      renderAt(0);
      console.info("[Renderer]", MotionRenderer.getInfo());
    }).catch(function (error) {
      console.warn("[Renderer] Preview memakai fallback:", error);
      outputCanvas = canvas;
      gpuPreview.remove();
    });
  })();
})();