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
  let width = 640;
  let height = 360;

  async function loadThree() {
    if (three) return three;

    try {
      const gpu = await import("../vendor/three/three.webgpu.js");
      if (gpu.WebGPURenderer) {
        three = gpu;
        revision = gpu.REVISION;
        return three;
      }
    } catch (error) {
      console.warn("[GPU] WebGPU module gagal:", error);
    }

    three = await import("../vendor/three/three.module.js");
    revision = three.REVISION;
    return three;
  }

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
    let gpuLib = null;

    // Prioritas pertama: Three.js WebGPU.
    try {
      gpuLib = await import("../vendor/three/three.webgpu.js");

      if (gpuLib.WebGPURenderer && navigator.gpu) {
        const candidateCanvas = document.createElement("canvas");

        try {
          const candidate = new gpuLib.WebGPURenderer({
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

          console.info("[GPU] Three.js WebGPU berhasil diinisialisasi.");
          return;
        } catch (error) {
          console.warn("[GPU] WebGPU gagal, mencoba WebGL2:", error);
          try { candidateCanvas.remove(); } catch (_) {}
        }
      } else {
        console.warn("[GPU] WebGPU tidak tersedia pada perangkat ini.");
      }
    } catch (error) {
      console.warn("[GPU] Modul WebGPU gagal dimuat:", error);
    }

    // Fallback: muat modul Three.js standar yang memiliki WebGLRenderer.
    const glLib = await import("../vendor/three/three.module.js");

    if (glLib.WebGLRenderer) {
      const candidateCanvas = document.createElement("canvas");

      try {
        const candidate = new glLib.WebGLRenderer({
          canvas: candidateCanvas,
          antialias: false,
          alpha: false,
          powerPreference: "high-performance",
          preserveDrawingBuffer: true
        });

        three = glLib;
        revision = glLib.REVISION;
        renderer = candidate;
        gpuCanvas = candidateCanvas;
        activeMode = "Three.js WebGL2";

        console.info("[GPU] Three.js WebGL2 berhasil diinisialisasi.");
        return;
      } catch (error) {
        console.warn("[GPU] WebGL2 gagal:", error);
        try { candidateCanvas.remove(); } catch (_) {}
      }
    }

    activeMode = "Canvas 2D";
    throw new Error("Three.js WebGPU dan WebGL2 tidak dapat diinisialisasi.");
  }

  async function initialize(sourceCanvas, outputWidth, outputHeight) {
    disposeRenderer();

    width = Math.max(2, outputWidth | 0);
    height = Math.max(2, outputHeight | 0);

    await createRenderer();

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

    mesh = new three.Mesh(new three.PlaneGeometry(2, 2), material);
    scene.add(mesh);

    return getInfo();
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

    const ctx = outputCanvas.getContext("2d", {
      alpha: false
    });

    if (!ctx) {
      throw new Error("Tidak dapat menyalin hasil GPU ke canvas output.");
    }

    if (outputCanvas.width !== width || outputCanvas.height !== height) {
      outputCanvas.width = width;
      outputCanvas.height = height;
    }

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(gpuCanvas, 0, 0, width, height);
  }

  function getInfo() {
    return {
      activeMode,
      threeRevision: revision,
      initialized: !!renderer,
      width,
      height
    };
  }

  window.MotionRenderer = {
    initialize,
    present,
    dispose: disposeRenderer,
    getInfo,
    isInitialized: function () {
      return !!renderer;
    }
  };
})();
