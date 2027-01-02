(function () {
  "use strict";

  let three = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let texture = null;
  let material = null;
  let mesh = null;
  let gpuCanvas = null;
  let activeMode = "Canvas 2D";
  let revision = null;
  let lastError = null;
  let width = 640;
  let height = 360;

  function disposeRenderer() {
    if (renderer) {
      try { renderer.dispose(); } catch (_) {}
    }
    if (texture) texture.dispose();
    if (material) material.dispose();
    if (mesh && mesh.geometry) mesh.geometry.dispose();

    renderer = null;
    texture = null;
    material = null;
    mesh = null;
    scene = null;
    camera = null;
    gpuCanvas = null;
  }

  async function createRenderer() {
    // PRIORITAS 1: WebGPU
    try {
      const gpuLib = await import("../vendor/three/three.webgpu.js");

      if (gpuLib.WebGPURenderer && navigator.gpu) {
        const candidateCanvas = document.createElement("canvas");
        let candidate = null;

        try {
          candidate = new gpuLib.WebGPURenderer({
            canvas: candidateCanvas,
            antialias: false,
            alpha: false,
            powerPreference: "high-performance"
          });

          await candidate.init();

          three = gpuLib;
          revision = gpuLib.REVISION;
          renderer = candidate;
          gpuCanvas = candidateCanvas;
          activeMode = "Three.js WebGPU";
          lastError = null;

          console.info("[GPU] WebGPU aktif.");
          return;
        } catch (error) {
          lastError = "WebGPU: " + (error.message || String(error));
          console.warn("[GPU] WebGPU gagal:", error);
          if (candidate) {
            try { candidate.dispose(); } catch (_) {}
          }
          candidateCanvas.remove();
        }
      } else {
        lastError = "WebGPU tidak tersedia pada WebView.";
        console.warn("[GPU]", lastError);
      }
    } catch (error) {
      lastError = "Modul WebGPU: " + (error.message || String(error));
      console.warn("[GPU]", lastError);
    }

    // PRIORITAS 2: Three.js WebGL2
    try {
      const glLib = await import("../vendor/three/three.module.js");

      if (!glLib.WebGLRenderer) {
        throw new Error("WebGLRenderer tidak ditemukan dalam modul Three.js.");
      }

      const candidateCanvas = document.createElement("canvas");
      let candidate = null;

      try {
        candidate = new glLib.WebGLRenderer({
          canvas: candidateCanvas,
          antialias: false,
          alpha: false,
          powerPreference: "high-performance",
          preserveDrawingBuffer: true
        });

        const gl = candidate.getContext();

        if (!gl || typeof gl.texStorage2D !== "function") {
          throw new Error("Konteks WebGL2 tidak berhasil dibuat.");
        }

        three = glLib;
        revision = glLib.REVISION;
        renderer = candidate;
        gpuCanvas = candidateCanvas;
        activeMode = "Three.js WebGL2";
        lastError = null;

        console.info("[GPU] Three.js WebGL2 aktif.");
        console.info("[GPU] WebGL:", gl.getParameter(gl.VERSION));
        console.info("[GPU] Vendor:", gl.getParameter(gl.VENDOR));

        return;
      } catch (error) {
        lastError = "WebGL2: " + (error.message || String(error));
        console.error("[GPU] Inisialisasi WebGL2 gagal:", error);

        if (candidate) {
          try { candidate.dispose(); } catch (_) {}
        }
        candidateCanvas.remove();
      }
    } catch (error) {
      lastError = "Modul Three.js WebGL: " + (error.message || String(error));
      console.error("[GPU]", lastError);
    }

    activeMode = "Canvas 2D";
    throw new Error(lastError || "WebGPU dan WebGL2 gagal diinisialisasi.");
  }

  async function initialize(sourceCanvas, outputWidth, outputHeight) {
    disposeRenderer();

    width = Math.max(2, outputWidth | 0);
    height = Math.max(2, outputHeight | 0);

    await createRenderer();

    try {
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);

      scene = new three.Scene();
      camera = new three.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 1;

      texture = new three.CanvasTexture(sourceCanvas);
      texture.colorSpace = three.SRGBColorSpace;
      texture.minFilter = three.LinearFilter;
      texture.magFilter = three.LinearFilter;

      material = new three.MeshBasicMaterial({
        map: texture,
        toneMapped: false
      });

      mesh = new three.Mesh(
        new three.PlaneGeometry(2, 2),
        material
      );

      scene.add(mesh);

      return getInfo();
    } catch (error) {
      lastError = "Persiapan scene: " + (error.message || String(error));
      disposeRenderer();
      activeMode = "Canvas 2D";
      throw error;
    }
  }

  async function present(sourceCanvas, outputCanvas, outputWidth, outputHeight) {
    if (!renderer || !texture) {
      throw new Error("Renderer GPU belum siap.");
    }

    width = Math.max(2, outputWidth | 0);
    height = Math.max(2, outputHeight | 0);

    if (gpuCanvas.width !== width || gpuCanvas.height !== height) {
      renderer.setSize(width, height, false);
    }

    texture.image = sourceCanvas;
    texture.needsUpdate = true;

    if (typeof renderer.renderAsync === "function") {
      await renderer.renderAsync(scene, camera);
    } else {
      renderer.render(scene, camera);
    }

    const ctx = outputCanvas.getContext("2d", { alpha: false });

    if (!ctx) {
      throw new Error("Canvas output tidak dapat menerima hasil GPU.");
    }

    if (outputCanvas.width !== width || outputCanvas.height !== height) {
      outputCanvas.width = width;
      outputCanvas.height = height;
    }

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(gpuCanvas, 0, 0, width, height);
  }

  function disable(error) {
    lastError = error
      ? (error.message || String(error))
      : "Renderer GPU dinonaktifkan.";

    disposeRenderer();
    activeMode = "Canvas 2D";

    console.error("[GPU] Beralih ke Canvas 2D:", lastError);
  }

  function getInfo() {
    return {
      activeMode,
      threeRevision: revision,
      initialized: !!renderer,
      width,
      height,
      error: lastError
    };
  }

  window.MotionRenderer = {
    initialize,
    present,
    dispose: disposeRenderer,
    disable,
    getInfo,
    isInitialized: function () {
      return !!renderer;
    }
  };
})();
