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
  let textureWidth = 0;
  let textureHeight = 0;
  let width = 640;
  let height = 360;

  let nativeSceneType = null;
  let nativePoints = null;
  let nativeOrbitObjects = [];
  let nativePositionArray = null;

  // Scene proyek 3D terpisah dari scene CanvasTexture legacy.
  let projectScene = null;
  let projectCamera = null;
  let projectActive = false;
  let projectObjects = new Map();
  let projectMixers = [];
  let projectAnimationRecords = new Map();
  let projectAssetCache = new Map();
  let projectAssetLoads = new Map();
  let projectModelInstances = new Map();
  let projectAssetStats = {
    textureHits: 0,
    textureLoads: 0,
    modelHits: 0,
    modelLoads: 0,
    failures: 0
  };
  let projectLoader = null;
  let projectDracoLoader = null;
  let projectKTX2Loader = null;
  let projectMeshoptDecoder = null;
  let projectCompressionReady = false;
  let projectCompressionStatus = {
    draco: false,
    ktx2: false,
    meshopt: false,
    errors: []
  };
  let projectTextureLoader = null;
  let projectNextId = 1;


  function disposeScene() {
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();

    if (texture) textures.add(texture);
    if (material) materials.add(material);

    if (scene && typeof scene.traverse === "function") {
      scene.traverse(function (object) {
        if (object.geometry) geometries.add(object.geometry);

        const list = Array.isArray(object.material)
          ? object.material
          : (object.material ? [object.material] : []);

        for (const item of list) {
          if (!item) continue;
          materials.add(item);

          for (const value of Object.values(item)) {
            if (value && value.isTexture) textures.add(value);
          }
        }
      });
    }

    for (const item of materials) {
      for (const value of Object.values(item)) {
        if (value && value.isTexture) textures.add(value);
      }
      try { item.dispose(); } catch (_) {}
    }

    for (const item of textures) {
      try { item.dispose(); } catch (_) {}
    }

    for (const item of geometries) {
      try { item.dispose(); } catch (_) {}
    }

    texture = null;
    material = null;
    mesh = null;
    scene = null;
    camera = null;
    textureWidth = 0;
    textureHeight = 0;

    nativeSceneType = null;
    nativePoints = null;
    nativeOrbitObjects = [];
    nativePositionArray = null;
  }

  function disposeRenderer(preserveProject = false) {
    disposeScene();

    if (!preserveProject) {
      disposeProject();
    }

    if (renderer) {
      try { renderer.dispose(); } catch (_) {}
    }

    renderer = null;
    gpuCanvas = null;
  }

  function createScene(sourceCanvas) {
    scene = new three.Scene();

    camera = new three.OrthographicCamera(
      -1, 1, 1, -1, 0.1, 10
    );
    camera.position.z = 1;

    texture = new three.CanvasTexture(sourceCanvas);
    texture.colorSpace = three.SRGBColorSpace;
    texture.minFilter = three.LinearFilter;
    texture.magFilter = three.LinearFilter;
    texture.generateMipmaps = false;

    textureWidth = sourceCanvas.width;
    textureHeight = sourceCanvas.height;

    material = new three.MeshBasicMaterial({
      map: texture,
      toneMapped: false
    });

    mesh = new three.Mesh(
      new three.PlaneGeometry(2, 2),
      material
    );

    scene.add(mesh);
  }

  function updateTexture(sourceCanvas) {
    const sourceWidth = sourceCanvas.width;
    const sourceHeight = sourceCanvas.height;

    if (
      !texture ||
      textureWidth !== sourceWidth ||
      textureHeight !== sourceHeight
    ) {
      if (texture) texture.dispose();

      texture = new three.CanvasTexture(sourceCanvas);
      texture.colorSpace = three.SRGBColorSpace;
      texture.minFilter = three.LinearFilter;
      texture.magFilter = three.LinearFilter;
      texture.generateMipmaps = false;

      textureWidth = sourceWidth;
      textureHeight = sourceHeight;

      material.map = texture;
      material.needsUpdate = true;
    } else {
      texture.image = sourceCanvas;
      texture.needsUpdate = true;
    }
  }

  async function createWebGPU() {
    const gpuLib = await import("../vendor/three/three.webgpu.js");

    if (!gpuLib.WebGPURenderer || !navigator.gpu) {
      throw new Error("WebGPU tidak tersedia.");
    }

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
      if (renderer.shadowMap) {
        renderer.shadowMap.enabled = true;
      }
      activeMode = "Three.js WebGPU";

      console.info("[GPU] WebGPU initialized.");
    } catch (error) {
      if (candidate) {
        try { candidate.dispose(); } catch (_) {}
      }
      candidateCanvas.remove();
      throw error;
    }
  }

  async function createWebGL2() {
    const glLib = await import("../vendor/three/three.module.js");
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
        throw new Error("Konteks WebGL2 tidak valid.");
      }

      three = glLib;
      revision = glLib.REVISION;
      renderer = candidate;
      gpuCanvas = candidateCanvas;
      if (renderer.shadowMap) {
        renderer.shadowMap.enabled = true;
      }
      activeMode = "Three.js WebGL2";

      console.info("[GPU] WebGL2 initialized.");
      console.info("[GPU] Context:", gl.getParameter(gl.VERSION));
    } catch (error) {
      if (candidate) {
        try { candidate.dispose(); } catch (_) {}
      }
      candidateCanvas.remove();
      throw error;
    }
  }

  async function switchToWebGL2(sourceCanvas) {
    console.warn("[GPU] Beralih dari WebGPU ke WebGL2.");

    const keepProject = !!(projectActive && projectScene);

    // Preserve 3D project objects, materials, textures and animation mixers.
    disposeRenderer(keepProject);

    await createWebGL2();

    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);

    if (keepProject) {
      if (projectCamera) {
        projectCamera.aspect = width / height;
        projectCamera.updateProjectionMatrix();
      }

      console.info("[GPU] Scene 3D proyek dipertahankan pada WebGL2.");
    } else {
      createScene(sourceCanvas);
    }

    console.info("[GPU] WebGL2 fallback siap.");

    return getInfo();
  }
  async function initialize(sourceCanvas, outputWidth, outputHeight) {
    width = Math.max(2, outputWidth | 0);
    height = Math.max(2, outputHeight | 0);

    // Jangan membuang scene proyek saat berpindah dari preview ke export.
    if (renderer) {
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      if (!projectActive && !scene) createScene(sourceCanvas);
      return getInfo();
    }

    disposeRenderer();

    width = Math.max(2, outputWidth | 0);
    height = Math.max(2, outputHeight | 0);

    try {
      await createWebGPU();
    } catch (error) {
      lastError = "WebGPU init: " + (error.message || String(error));
      console.warn("[GPU]", lastError);

      await createWebGL2();
    }

    try {
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);

      createScene(sourceCanvas);

      lastError = null;

      return getInfo();
    } catch (error) {
      lastError = "Scene initialization: " +
        (error.message || String(error));

      disposeRenderer();
      activeMode = "Canvas 2D";

      throw error;
    }
  }

  async function renderGPU(sourceCanvas) {
    updateTexture(sourceCanvas);

    if (typeof renderer.renderAsync === "function") {
      await renderer.renderAsync(scene, camera);
    } else {
      renderer.render(scene, camera);
    }
  }

  async function present(
    sourceCanvas,
    outputCanvas,
    outputWidth,
    outputHeight
  ) {
    if (!renderer) {
      throw new Error("Renderer GPU belum siap.");
    }

    if (!texture) {
      createScene(sourceCanvas);
      nativeSceneType = null;
      nativePoints = null;
      nativeOrbitObjects = [];
      nativePositionArray = null;
    }

    width = Math.max(2, outputWidth | 0);
    height = Math.max(2, outputHeight | 0);

    try {
      if (
        gpuCanvas.width !== width ||
        gpuCanvas.height !== height
      ) {
        renderer.setSize(width, height, false);
      }

      await renderGPU(sourceCanvas);

    } catch (error) {
      lastError = activeMode + ": " +
        (error.message || String(error));

      console.error("[GPU] Render gagal:", error);

      if (activeMode !== "Three.js WebGPU") {
        throw error;
      }

      // WebGPU gagal saat render: coba WebGL2,
      // jangan langsung menyerah ke Canvas 2D.
      await switchToWebGL2(sourceCanvas);

      await renderGPU(sourceCanvas);
    }

    const ctx = outputCanvas.getContext("2d", {
      alpha: false
    });

    if (!ctx) {
      throw new Error("Canvas output tidak tersedia.");
    }

    if (
      outputCanvas.width !== width ||
      outputCanvas.height !== height
    ) {
      outputCanvas.width = width;
      outputCanvas.height = height;
    }

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(gpuCanvas, 0, 0, width, height);

    lastError = null;
  }


  function createNativeScene(type) {
    disposeScene();

    scene = new three.Scene();
    camera = new three.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 5;

    nativeSceneType = type;
    nativePoints = null;
    nativeOrbitObjects = [];
    nativePositionArray = null;

    if (type === "particles") {
      const count = 65;
      nativePositionArray = new Float32Array(count * 3);

      const geometry = new three.BufferGeometry();
      geometry.setAttribute(
        "position",
        new three.BufferAttribute(nativePositionArray, 3)
      );

      const pointsMaterial = new three.PointsMaterial({
        color: 0xae9bff,
        size: 5,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0.8,
        depthTest: false
      });

      nativePoints = new three.Points(geometry, pointsMaterial);
      scene.add(nativePoints);
    } else if (type === "orbit") {
      const ring = new three.Mesh(
        new three.RingGeometry(0.535, 0.545, 96),
        new three.MeshBasicMaterial({
          color: 0xaf9bff,
          transparent: true,
          opacity: 0.35,
          side: three.DoubleSide
        })
      );
      scene.add(ring);
      nativeOrbitObjects.push(ring);

      const colors = [0xa58aff, 0x56d9ff, 0xff8bd4];

      for (let i = 0; i < 3; i++) {
        const radius = 0.035 + i * 0.012;
        const object = new three.Mesh(
          new three.SphereGeometry(radius, 16, 12),
          new three.MeshBasicMaterial({ color: colors[i] })
        );

        scene.add(object);
        nativeOrbitObjects.push(object);
      }
    }
  }

  async function renderNative(type, time, outputCanvas, w, h, sourceCanvas) {
    if (!renderer) {
      throw new Error("Three.js renderer belum siap.");
    }

    if (type !== "particles" && type !== "orbit") {
      throw new Error("Native scene tidak didukung: " + type);
    }

    width = Math.max(2, w | 0);
    height = Math.max(2, h | 0);

    if (
      !gpuCanvas ||
      gpuCanvas.width !== width ||
      gpuCanvas.height !== height
    ) {
      renderer.setSize(width, height, false);
    }

    if (nativeSceneType !== type || !scene) {
      createNativeScene(type);
    }

    const t = Math.max(0, Number(time) || 0);

    if (type === "particles" && nativePoints) {
      const count = 65;

      for (let i = 0; i < count; i++) {
        const seed = i * 12.9898;
        const baseX = Math.sin(seed) * 0.5 + 0.5;
        const baseY = Math.cos(seed * 1.7) * 0.5 + 0.5;

        const x = ((baseX + Math.sin(t * 0.7 + i) * 0.07) % 1) * 1.9 - 0.95;
        const y = ((baseY - t * (0.035 + (i % 7) * 0.012) + 100) % 1) * 1.9 - 0.95;

        nativePositionArray[i * 3] = x;
        nativePositionArray[i * 3 + 1] = y;
        nativePositionArray[i * 3 + 2] = 0;
      }

      nativePoints.geometry.attributes.position.needsUpdate = true;
    }

    if (type === "orbit" && nativeOrbitObjects.length === 4) {
      const radius = 0.54;

      for (let i = 0; i < 3; i++) {
        const angle = t * (0.8 + i * 0.25) + i * 2.1;
        const object = nativeOrbitObjects[i + 1];

        object.position.set(
          Math.cos(angle) * radius,
          Math.sin(angle) * radius,
          0.1
        );
      }
    }

    try {
      if (typeof renderer.renderAsync === "function") {
        await renderer.renderAsync(scene, camera);
      } else {
        renderer.render(scene, camera);
      }
    } catch (error) {
      lastError = activeMode + " native render: " +
        (error.message || String(error));

      console.error("[GPU] Native render gagal:", error);

      if (activeMode !== "Three.js WebGPU" || !sourceCanvas) {
        throw error;
      }

      await switchToWebGL2(sourceCanvas);
      createNativeScene(type);

      if (typeof renderer.renderAsync === "function") {
        await renderer.renderAsync(scene, camera);
      } else {
        renderer.render(scene, camera);
      }
    }

    const ctx = outputCanvas.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("Canvas output native tidak tersedia.");
    }

    if (outputCanvas.width !== width || outputCanvas.height !== height) {
      outputCanvas.width = width;
      outputCanvas.height = height;
    }

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(gpuCanvas, 0, 0, width, height);
  }


  function disposeProject() {
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();

    if (projectScene) {
      projectScene.traverse(function (object) {
        if (object.geometry) geometries.add(object.geometry);
        const list = Array.isArray(object.material)
          ? object.material : (object.material ? [object.material] : []);
        for (const mat of list) {
          if (!mat) continue;
          materials.add(mat);
          for (const value of Object.values(mat)) {
            if (value && value.isTexture) textures.add(value);
          }
        }
      });
    }

    for (const record of projectMixers) {
      const mixer = record && record.mixer ? record.mixer : record;
      try { mixer.stopAllAction(); } catch (_) {}
    }
    projectAnimationRecords.clear();
    for (const assetPromise of projectAssetCache.values()) {
      Promise.resolve(assetPromise)
        .then(texture => {
          if (texture && texture.dispose) texture.dispose();
        })
        .catch(() => {});
    }

    projectAssetCache.clear();
    projectAssetLoads.clear();
    projectModelInstances.clear();

    for (const mat of materials) {
      try { mat.dispose(); } catch (_) {}
    }
    for (const tex of textures) {
      try { tex.dispose(); } catch (_) {}
    }
    for (const geo of geometries) {
      try { geo.dispose(); } catch (_) {}
    }

    projectScene = null;
    projectCamera = null;
    projectObjects.clear();
    projectMixers = [];
    projectActive = false;
  }

  function requireProject() {
    if (!renderer || !three) {
      throw new Error("Renderer Three.js belum siap.");
    }
    if (!projectScene) {
      throw new Error("Buat proyek 3D terlebih dahulu.");
    }
  }

  function createProject(options) {
    requireRenderer();
    options = options || {};

    disposeScene();
    disposeProject();

    projectScene = new three.Scene();
    projectScene.background = new three.Color(
      options.background === undefined ? 0x11152b : options.background
    );

    const aspect = width / Math.max(1, height);
    projectCamera = new three.PerspectiveCamera(
      Number(options.fov) || 45,
      aspect,
      0.1,
      2000
    );

    const position = options.cameraPosition || [0, 2, 7];
    projectCamera.position.set(
      position[0] === undefined ? 0 : Number(position[0]),
      position[1] === undefined ? 2 : Number(position[1]),
      position[2] === undefined ? 7 : Number(position[2])
    );
    projectCamera.lookAt(0, 0, 0);

    projectScene.add(new three.HemisphereLight(0xffffff, 0x39415c, 1.4));

    const key = new three.DirectionalLight(0xffffff, 2.2);
    key.position.set(4, 7, 5);
    projectScene.add(key);

    projectActive = true;
    nativeSceneType = null;

    return { active: true, camera: projectCamera };
  }

  function addLight(type, options) {
    requireProject();
    options = options || {};
    const color = options.color === undefined ? 0xffffff : options.color;
    const intensity = Number(options.intensity ?? 1);

    let light;
    if (type === "ambient") {
      light = new three.AmbientLight(color, intensity);
    } else if (type === "hemisphere") {
      light = new three.HemisphereLight(
        color, options.groundColor || 0x444466, intensity
      );
    } else if (type === "point") {
      light = new three.PointLight(color, intensity,
        Number(options.distance) || 0, Number(options.decay) || 2);
    } else if (type === "spot") {
      light = new three.SpotLight(color, intensity);
    } else {
      light = new three.DirectionalLight(color, intensity);
    }

    const p = options.position || [3, 5, 4];
    light.position.set(Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0);

    if (options.castShadow) {
      light.castShadow = true;
      light.shadow.mapSize.set(1024, 1024);
    }

    projectScene.add(light);
    return light;
  }


  function createProjectMaterial(options) {
    options = options || {};
    const values = Object.assign({
      color: options.color === undefined ? 0xffffff : options.color,
      roughness: options.roughness ?? 0.65,
      metalness: options.metalness ?? 0
    }, options.material || {});
    const kind = String(options.materialType || values.type ||
      (options.unlit ? "basic" : "standard")).toLowerCase();
    delete values.type;
    if (kind === "basic" || options.unlit) return new three.MeshBasicMaterial(values);
    if (kind === "physical") return new three.MeshPhysicalMaterial(values);
    if (kind === "phong") return new three.MeshPhongMaterial(values);
    return new three.MeshStandardMaterial(values);
  }

  function addObject(type, options) {
    requireProject();
    options = options || {};
    const w = Number(options.width) || 1;
    const h = Number(options.height) || 1;
    const d = Number(options.depth) || 1;
    let geometry;

    switch (String(type).toLowerCase()) {
      case "box":
      case "cube":
        geometry = new three.BoxGeometry(w, h, d,
          options.widthSegments || 1, options.heightSegments || 1,
          options.depthSegments || 1);
        break;
      case "sphere":
        geometry = new three.SphereGeometry(Number(options.radius) || 0.5,
          options.widthSegments || 32, options.heightSegments || 24);
        break;
      case "plane":
        geometry = new three.PlaneGeometry(w, h,
          options.widthSegments || 1, options.heightSegments || 1);
        break;
      case "cylinder":
        geometry = new three.CylinderGeometry(
          Number(options.radiusTop ?? 0.5),
          Number(options.radiusBottom ?? 0.5), h,
          options.radialSegments || 32);
        break;
      case "cone":
        geometry = new three.ConeGeometry(Number(options.radius) || 0.5,
          h, options.radialSegments || 32);
        break;
      case "torus":
        geometry = new three.TorusGeometry(Number(options.radius) || 0.5,
          Number(options.tube) || 0.15, options.radialSegments || 12,
          options.tubularSegments || 48);
        break;
      default:
        throw new Error("Jenis objek 3D tidak dikenal: " + type);
    }

    const object = new three.Mesh(geometry, createProjectMaterial(options));
    object.name = options.name || String(type);
    object.castShadow = options.castShadow !== false;
    object.receiveShadow = options.receiveShadow !== false;
    object.position.fromArray(options.position || [0, 0, 0]);
    object.rotation.fromArray(options.rotation || [0, 0, 0]);
    object.scale.fromArray(options.scale || [1, 1, 1]);

    const id = "mf3d-" + projectNextId++;
    object.userData.motionForgeId = id;
    projectObjects.set(id, object);
    projectScene.add(object);
    return { id, object };
  }

  function setMaterial(id, values) {
    const object = getProjectObject(id);
    values = values || {};
    const list = Array.isArray(object.material) ? object.material : [object.material];
    const targets = values.materialIndex === undefined
      ? list : [list[Number(values.materialIndex)]].filter(Boolean);
    if (!targets.length || !targets[0]) throw new Error("Material tidak ditemukan.");

    const allowed = ["color", "roughness", "metalness", "opacity",
      "transparent", "alphaTest", "wireframe", "emissive",
      "emissiveIntensity", "ior", "transmission", "thickness",
      "clearcoat", "clearcoatRoughness"];
    for (const mat of targets) {
      for (const key of allowed) {
        if (values[key] === undefined) continue;
        if (key === "color" || key === "emissive") mat[key].set(values[key]);
        else mat[key] = values[key];
      }
      mat.needsUpdate = true;
    }
    return object;
  }

  function getProjectObject(id) {
    requireProject();
    const object = projectObjects.get(String(id));
    if (!object) throw new Error("Objek 3D tidak ditemukan: " + id);
    return object;
  }


  function reportAssetProgress(options, type, url, loaded, total) {
    const progress = {
      type,
      url: String(url),
      loaded: Number(loaded) || 0,
      total: Number(total) || 0,
      progress: total > 0 ? Math.min(1, loaded / total) : null
    };

    if (options && typeof options.onProgress === "function") {
      try { options.onProgress(progress); } catch (error) {
        console.warn("[AssetManager] Progress callback:", error);
      }
    }

    return progress;
  }

  function loadTextureSource(url, options) {
    const key = String(url);
    if (projectAssetCache.has(key)) {
      projectAssetStats.textureHits++;
      return projectAssetCache.get(key);
    }

    projectAssetStats.textureLoads++;

    const promise = new Promise((resolve, reject) => {
      projectTextureLoader.load(
        key,
        resolve,
        event => reportAssetProgress(
          options, "texture", key, event.loaded, event.total
        ),
        reject
      );
    }).catch(error => {
      projectAssetCache.delete(key);
      projectAssetStats.failures++;
      throw error;
    });

    projectAssetCache.set(key, promise);
    return promise;
  }

  async function loadTexture(url, objectId, options) {
    requireProject();
    options = options || {};

    if (!projectTextureLoader) {
      projectTextureLoader = new three.TextureLoader();
    }

    const source = await loadTextureSource(url, options);
    const tex = source.clone();
    tex.needsUpdate = true;

    const mapType = String(options.mapType || "map").toLowerCase();
    tex.colorSpace = ["map", "emissive", "emissivemap"].includes(mapType)
      ? three.SRGBColorSpace : three.NoColorSpace;
    tex.flipY = options.flipY === undefined ? true : !!options.flipY;

    const wrap = options.repeat
      ? three.RepeatWrapping : three.ClampToEdgeWrapping;

    tex.wrapS = options.wrapS === "mirror"
      ? three.MirroredRepeatWrapping : wrap;
    tex.wrapT = options.wrapT === "mirror"
      ? three.MirroredRepeatWrapping : wrap;

    if (options.repeat) {
      tex.repeat.set(
        Number(options.repeat[0]) || 1,
        Number(options.repeat[1]) || 1
      );
    }
    if (options.offset) {
      tex.offset.set(
        Number(options.offset[0]) || 0,
        Number(options.offset[1]) || 0
      );
    }
    if (options.rotation !== undefined) {
      tex.rotation = Number(options.rotation) || 0;
    }
    if (options.center) {
      tex.center.set(
        Number(options.center[0]) || 0,
        Number(options.center[1]) || 0
      );
    }

    if (objectId) {
      const object = getProjectObject(objectId);
      const list = Array.isArray(object.material)
        ? object.material : [object.material];

      const mat = options.materialIndex === undefined
        ? list[0] : list[Number(options.materialIndex)];

      if (!mat || !mat.isMaterial) {
        tex.dispose();
        throw new Error("Material target tidak ditemukan.");
      }

      const slots = {
        map: "map",
        normal: "normalMap",
        normalmap: "normalMap",
        roughness: "roughnessMap",
        roughnessmap: "roughnessMap",
        metalness: "metalnessMap",
        metalnessmap: "metalnessMap",
        ao: "aoMap",
        aomap: "aoMap",
        emissive: "emissiveMap",
        emissivemap: "emissiveMap",
        alpha: "alphaMap",
        alphamap: "alphaMap",
        bump: "bumpMap",
        bumpmap: "bumpMap",
        displacement: "displacementMap",
        displacementmap: "displacementMap"
      };

      const slot = slots[mapType];
      if (!slot || !(slot in mat)) {
        tex.dispose();
        throw new Error("Jenis texture tidak didukung: " + mapType);
      }

      const previous = mat[slot];
      mat[slot] = tex;
      mat.needsUpdate = true;

      // Texture lama tidak langsung di-dispose karena mungkin dipakai bersama.
      if (previous && previous !== tex) {
        tex.userData.motionForgeReplacedTexture = previous;
      }
    }

    return tex;
  }
  async function configureGLTFCompression() {
    if (!projectLoader) {
      throw new Error("GLTFLoader belum dibuat.");
    }

    if (projectCompressionReady) {
      return Object.assign({}, projectCompressionStatus);
    }

    projectCompressionStatus.errors = [];

    // DRACO geometry decoder.
    try {
      const module = await import(
        "../vendor/three/addons/loaders/DRACOLoader.js"
      );

      projectDracoLoader = new module.DRACOLoader();
      projectDracoLoader.setDecoderPath(
        "./vendor/three/addons/libs/draco/"
      );
      projectDracoLoader.setDecoderConfig({ type: "wasm" });
      projectLoader.setDRACOLoader(projectDracoLoader);

      projectCompressionStatus.draco = true;
    } catch (error) {
      projectCompressionStatus.errors.push(
        "DRACO: " + (error.message || String(error))
      );
      console.warn("[AssetManager] DRACO tidak tersedia:", error);
    }

    // Meshopt geometry and animation decoder.
    try {
      const module = await import(
        "../vendor/three/addons/libs/meshopt_decoder.module.js"
      );

      projectMeshoptDecoder = module.MeshoptDecoder;

      if (!projectMeshoptDecoder) {
        throw new Error("MeshoptDecoder export tidak ditemukan.");
      }

      if (projectMeshoptDecoder.ready) {
        await projectMeshoptDecoder.ready;
      }

      projectLoader.setMeshoptDecoder(projectMeshoptDecoder);
      projectCompressionStatus.meshopt = true;
    } catch (error) {
      projectCompressionStatus.errors.push(
        "Meshopt: " + (error.message || String(error))
      );
      console.warn("[AssetManager] Meshopt tidak tersedia:", error);
    }

    // KTX2/Basis GPU texture transcoder.
    try {
      const module = await import(
        "../vendor/three/addons/loaders/KTX2Loader.js"
      );

      projectKTX2Loader = new module.KTX2Loader();
      projectKTX2Loader.setTranscoderPath(
        "./vendor/three/addons/libs/basis/"
      );

      if (!renderer) {
        throw new Error("Renderer GPU belum tersedia untuk KTX2.");
      }

      projectKTX2Loader.detectSupport(renderer);
      projectLoader.setKTX2Loader(projectKTX2Loader);

      projectCompressionStatus.ktx2 = true;
    } catch (error) {
      projectCompressionStatus.errors.push(
        "KTX2: " + (error.message || String(error))
      );
      console.warn("[AssetManager] KTX2 tidak tersedia:", error);

      if (projectKTX2Loader) {
        try { projectKTX2Loader.dispose(); } catch (_) {}
        projectKTX2Loader = null;
      }
    }

    projectCompressionReady = true;
    return Object.assign({}, projectCompressionStatus, {
      errors: projectCompressionStatus.errors.slice()
    });
  }

  function getGLTFCompressionInfo() {
    return Object.assign({}, projectCompressionStatus, {
      errors: projectCompressionStatus.errors.slice()
    });
  }

  async function loadGLTF(url, options) {
    requireProject();
    options = options || {};

    const key = String(url);
    const reuseExisting = options.reuseExisting !== false;

    // Reuse an already-instantiated model with the same URL.
    if (reuseExisting && projectModelInstances.has(key)) {
      const existingId = projectModelInstances.get(key);
      const existing = projectObjects.get(existingId);

      if (existing) {
        projectAssetStats.modelHits++;
        const record = projectAnimationRecords.get(existingId);
        return {
          id: existingId,
          object: existing,
          reused: true,
          animations: record ? record.clips.length : 0,
          clips: record ? record.clips.map((clip, index) => ({
            index,
            name: clip.name,
            duration: clip.duration
          })) : []
        };
      }

      projectModelInstances.delete(key);
    }

    if (!projectLoader) {
      const module = await import(
        "../vendor/three/addons/loaders/GLTFLoader.js"
      );
      projectLoader = new module.GLTFLoader();
    }

    await configureGLTFCompression();

    let gltf;

    if (reuseExisting && projectAssetLoads.has(key)) {
      projectAssetStats.modelHits++;
      gltf = await projectAssetLoads.get(key);
    } else {
      projectAssetStats.modelLoads++;

      const loadPromise = new Promise((resolve, reject) => {
        projectLoader.load(
          key,
          resolve,
          event => reportAssetProgress(
            options, "model", key, event.loaded, event.total
          ),
          reject
        );
      });

      if (reuseExisting) projectAssetLoads.set(key, loadPromise);

      try {
        gltf = await loadPromise;
      } catch (error) {
        projectAssetLoads.delete(key);
        projectAssetStats.failures++;
        throw error;
      }
    }

    // Hapus pending cache setelah GLTF selesai dimuat.
    // Permintaan paralel berikutnya akan memakai instance yang sudah dibuat.
    if (reuseExisting) {
      projectAssetLoads.delete(key);

      const existingId = projectModelInstances.get(key);
      const existing = existingId
        ? projectObjects.get(existingId)
        : null;

      if (existing) {
        const existingRecord = projectAnimationRecords.get(existingId);
        const existingClips = existingRecord
          ? existingRecord.clips : [];

        projectAssetStats.modelHits++;

        return {
          id: existingId,
          object: existing,
          reused: true,
          animations: existingClips.length,
          clips: existingClips.map((clip, index) => ({
            index,
            name: clip.name,
            duration: clip.duration
          }))
        };
      }
    }

    const root = gltf.scene;
    root.name = options.name || root.name || "GLTF Model";

    if (options.position) root.position.fromArray(options.position);
    if (options.rotation) root.rotation.fromArray(options.rotation);
    if (options.scale) root.scale.fromArray(options.scale);

    root.traverse(function (object) {
      if (object.isMesh || object.isSkinnedMesh) {
        object.castShadow = options.castShadow !== false;
        object.receiveShadow = options.receiveShadow !== false;
      }
    });

    projectScene.add(root);

    const id = "mf3d-" + projectNextId++;
    root.userData.motionForgeId = id;
    root.userData.motionForgeAssetUrl = key;
    projectObjects.set(id, root);

    if (reuseExisting) {
      projectModelInstances.set(key, id);
    }

    const clips = gltf.animations || [];

    if (clips.length) {
      const mixer = new three.AnimationMixer(root);
      const actions = clips.map(function (clip) {
        const action = mixer.clipAction(clip);
        if (options.autoPlay !== false) action.play();
        return action;
      });

      const record = {
        id,
        root,
        mixer,
        actions,
        clips,
        speed: Number(options.animationSpeed) || 1,
        paused: options.autoPlay === false,
        pausedAt: 0,
        offset: 0,
        lastTimelineTime: 0
      };

      projectMixers.push(record);
      projectAnimationRecords.set(id, record);
    }

    return {
      id,
      object: root,
      reused: false,
      animations: clips.length,
      clips: clips.map(function (clip, index) {
        return {
          index,
          name: clip.name,
          duration: clip.duration
        };
      }),
      metadata: {
        url: key,
        name: root.name,
        animations: clips.length,
        children: root.children.length
      }
    };
  }
  function controlAnimation(id, command, options) {
    requireProject();
    options = options || {};
    const record = projectAnimationRecords.get(String(id));
    if (!record) throw new Error("Animasi GLTF tidak ditemukan: " + id);
    const cmd = String(command || "").toLowerCase();

    if (cmd === "pause") {
      record.pausedAt = record.lastTimelineTime * record.speed + record.offset;
      record.paused = true;
    } else if (cmd === "play" || cmd === "resume") {
      record.offset = record.pausedAt - record.lastTimelineTime * record.speed;
      record.paused = false;
    } else if (cmd === "stop") {
      record.paused = true;
      record.pausedAt = 0;
      record.offset = 0;
    } else if (cmd === "clip") {
      const i = Number(options.index);
      if (!Number.isInteger(i) || !record.actions[i]) throw new Error("Clip tidak valid.");
      record.actions.forEach(a => a.stop());
      record.actions[i].reset().play();
      record.paused = false;
      record.pausedAt = 0;
      record.offset = 0;
    } else if (cmd === "speed") {
      const speed = Number(options.speed);
      if (!Number.isFinite(speed)) throw new Error("Speed tidak valid.");
      const current = record.paused ? record.pausedAt :
        record.lastTimelineTime * record.speed + record.offset;
      record.speed = speed;
      record.offset = current - record.lastTimelineTime * speed;
      record.pausedAt = current;
    } else {
      throw new Error("Perintah animasi tidak dikenal: " + command);
    }
    return { id, command: cmd, paused: record.paused, speed: record.speed };
  }

  function setTransform(id, transform) {
    const object = getProjectObject(id);
    transform = transform || {};
    if (transform.position) object.position.set(...transform.position);
    if (transform.rotation) object.rotation.set(...transform.rotation);
    if (transform.scale) object.scale.set(...transform.scale);
    return object;
  }


  function setCamera(options) {
    requireProject();
    options = options || {};
    const type = String(options.type || "").toLowerCase();

    if (type === "orthographic" && !projectCamera.isOrthographicCamera) {
      const size = Number(options.viewSize) || 5;
      const aspect = width / Math.max(1, height);
      const old = projectCamera;
      projectCamera = new three.OrthographicCamera(
        -size * aspect, size * aspect, size, -size, 0.1, 2000);
      projectCamera.position.copy(old.position);
      projectCamera.quaternion.copy(old.quaternion);
    } else if (type === "perspective" && !projectCamera.isPerspectiveCamera) {
      const old = projectCamera;
      projectCamera = new three.PerspectiveCamera(
        Number(options.fov) || 45, width / Math.max(1, height),
        Number(options.near) || 0.1, Number(options.far) || 2000);
      projectCamera.position.copy(old.position);
      projectCamera.quaternion.copy(old.quaternion);
    }

    if (projectCamera.isPerspectiveCamera) {
      if (options.fov !== undefined) projectCamera.fov = Number(options.fov);
      if (options.near !== undefined) projectCamera.near = Number(options.near);
      if (options.far !== undefined) projectCamera.far = Number(options.far);
    } else {
      if (options.viewSize !== undefined) {
        const size = Number(options.viewSize);
        const aspect = width / Math.max(1, height);
        projectCamera.top = size;
        projectCamera.bottom = -size;
        projectCamera.left = -size * aspect;
        projectCamera.right = size * aspect;
      }
      if (options.zoom !== undefined) projectCamera.zoom = Number(options.zoom);
    }
    if (options.position) projectCamera.position.fromArray(options.position);
    if (options.lookAt) projectCamera.lookAt(...options.lookAt);
    if (options.up) projectCamera.up.fromArray(options.up);
    projectCamera.updateProjectionMatrix();
    return projectCamera;
  }

  async function setEnvironment(options) {
    requireProject();
    options = options || {};
    if (options.background !== undefined) {
      projectScene.background = options.background === null
        ? null : new three.Color(options.background);
    }
    if (!options.fog) {
      if (options.fog === false || options.fog === null) projectScene.fog = null;
    } else {
      const f = options.fog;
      projectScene.fog = f.type === "exp"
        ? new three.FogExp2(f.color ?? 0xaaaaaa, Number(f.density) || 0.02)
        : new three.Fog(f.color ?? 0xaaaaaa,
            Number(f.near) || 1, Number(f.far) || 100);
    }
    if (options.environmentUrl) {
      if (!projectTextureLoader) projectTextureLoader = new three.TextureLoader();
      const env = await projectTextureLoader.loadAsync(String(options.environmentUrl));
      env.mapping = three.EquirectangularReflectionMapping;
      env.colorSpace = three.SRGBColorSpace;
      projectScene.environment = env;
      if (options.useAsBackground) projectScene.background = env;
    }
    if (options.environmentIntensity !== undefined) {
      projectScene.environmentIntensity = Number(options.environmentIntensity);
    }
    return { fog: projectScene.fog, environment: !!projectScene.environment };
  }

  async function renderProject(time, outputCanvas, w, h) {
    requireProject();
    width = Math.max(2, w | 0);
    height = Math.max(2, h | 0);

    if (gpuCanvas.width !== width || gpuCanvas.height !== height) {
      renderer.setSize(width, height, false);
    }

    if (projectCamera.isPerspectiveCamera) {
      projectCamera.aspect = width / height;
      projectCamera.updateProjectionMatrix();
    } else if (projectCamera.isOrthographicCamera) {
      const centerX = (projectCamera.left + projectCamera.right) / 2;
      const centerY = (projectCamera.top + projectCamera.bottom) / 2;
      const halfHeight = Math.abs(projectCamera.top - projectCamera.bottom) / 2;
      const halfWidth = halfHeight * width / height;
      projectCamera.left = centerX - halfWidth;
      projectCamera.right = centerX + halfWidth;
      projectCamera.top = centerY + halfHeight;
      projectCamera.bottom = centerY - halfHeight;
      projectCamera.updateProjectionMatrix();
    }

    const t = Math.max(0, Number(time) || 0);
    for (const record of projectMixers) {
      record.lastTimelineTime = t;
      const animationTime = record.paused ? record.pausedAt :
        Math.max(0, t * record.speed + record.offset);
      record.mixer.setTime(animationTime);
    }

    if (typeof renderer.renderAsync === "function") {
      await renderer.renderAsync(projectScene, projectCamera);
    } else {
      renderer.render(projectScene, projectCamera);
    }

    if (outputCanvas.width !== width || outputCanvas.height !== height) {
      outputCanvas.width = width;
      outputCanvas.height = height;
    }

    const ctx = outputCanvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas output proyek 3D tidak tersedia.");
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(gpuCanvas, 0, 0, width, height);
  }


  function addGroup(options) {
    requireProject();
    options = options || {};
    const group = new three.Group();
    group.name = options.name || "MotionForge Group";

    if (options.position) group.position.fromArray(options.position);
    if (options.rotation) group.rotation.fromArray(options.rotation);
    if (options.scale) group.scale.fromArray(options.scale);

    const id = "mf3d-" + projectNextId++;
    group.userData.motionForgeId = id;
    projectObjects.set(id, group);
    projectScene.add(group);
    return { id, object: group };
  }

  function setParent(childId, parentId) {
    const child = getProjectObject(childId);
    const parent = parentId ? getProjectObject(parentId) : projectScene;

    if (child === parent || child === projectScene) {
      throw new Error("Hierarki objek tidak valid.");
    }

    let ancestor = parent;
    while (ancestor) {
      if (ancestor === child) {
        throw new Error("Parent tidak boleh menjadi turunan child.");
      }
      ancestor = ancestor.parent;
    }

    parent.attach(child);
    return child;
  }

  function removeObject(id) {
    const object = getProjectObject(id);
    if (!object) return false;

    const removedNodes = new Set();
    object.traverse(node => removedNodes.add(node));

    // Catat ID sebelum menghapusnya dari registry.
    const removedIds = new Set();
    for (const [key, value] of projectObjects) {
      if (removedNodes.has(value)) removedIds.add(String(key));
    }

    // Kumpulkan resource yang dimiliki subtree yang akan dihapus.
    const removedGeometries = new Set();
    const removedMaterials = new Set();
    const removedTextures = new Set();

    const collectMaterial = material => {
      if (!material) return;
      const list = Array.isArray(material) ? material : [material];

      for (const mat of list) {
        if (!mat || removedMaterials.has(mat)) continue;
        removedMaterials.add(mat);

        for (const value of Object.values(mat)) {
          if (value && value.isTexture) removedTextures.add(value);
        }
      }
    };

    object.traverse(node => {
      if (node.geometry) removedGeometries.add(node.geometry);
      if (node.material) collectMaterial(node.material);
    });

    // Hentikan seluruh animasi yang root-nya berada di subtree.
    const removedAnimationRecords = new Set();

    for (const [key, record] of projectAnimationRecords) {
      const root = record && record.root;
      if (removedIds.has(String(key)) || (root && removedNodes.has(root))) {
        if (record) removedAnimationRecords.add(record);

        if (record && record.mixer) {
          record.mixer.stopAllAction();
          if (root && record.mixer.uncacheRoot) {
            record.mixer.uncacheRoot(root);
          }
        }
        projectAnimationRecords.delete(key);
      }
    }

    projectMixers = projectMixers.filter(
      record => !removedAnimationRecords.has(record)
    );

    // Lepaskan objek dari scene.
    if (object.parent) object.parent.remove(object);

    // Cari resource yang masih digunakan oleh objek lain.
    const usedGeometries = new Set();
    const usedMaterials = new Set();
    const usedTextures = new Set();

    if (projectScene) {
      projectScene.traverse(node => {
        if (node.geometry) usedGeometries.add(node.geometry);

        const material = node.material;
        if (!material) return;

        const list = Array.isArray(material) ? material : [material];
        for (const mat of list) {
          if (!mat) continue;
          usedMaterials.add(mat);

          for (const value of Object.values(mat)) {
            if (value && value.isTexture) usedTextures.add(value);
          }
        }
      });
    }

    // Hapus registry setelah ID animasi berhasil diproses.
    for (const key of removedIds) {
      projectObjects.delete(key);

      for (const [url, modelId] of projectModelInstances) {
        if (String(modelId) === String(key)) {
          projectModelInstances.delete(url);
        }
      }

    }

    // Dispose hanya resource yang tidak lagi dipakai scene.
    for (const geometry of removedGeometries) {
      if (!usedGeometries.has(geometry) && geometry.dispose) {
        geometry.dispose();
      }
    }

    for (const material of removedMaterials) {
      if (!usedMaterials.has(material) && material.dispose) {
        material.dispose();
      }
    }

    for (const texture of removedTextures) {
      if (!usedTextures.has(texture) && texture.dispose) {
        texture.dispose();
      }
    }

    return true;
  }
  function getAssetManagerInfo() {
    return {
      cache: {
        textures: projectAssetCache.size,
        pendingModels: projectAssetLoads.size,
        modelInstances: projectModelInstances.size
      },
      stats: Object.assign({}, projectAssetStats),
      models: Array.from(projectModelInstances.entries()).map(
        ([url, id]) => ({
          url,
          id,
          loaded: projectObjects.has(id)
        })
      )
    };
  }

  function clearAssetCache(options) {
    options = options || {};
    let texturesDisposed = 0;

    for (const [key, promise] of projectAssetCache) {
      promise.then(texture => {
        if (texture && texture.dispose) texture.dispose();
      }).catch(() => {});
      texturesDisposed++;
      projectAssetCache.delete(key);
    }

    if (options.models === true) {
      projectAssetLoads.clear();
      projectModelInstances.clear();
    }

    return {
      texturesCleared: texturesDisposed,
      modelsCleared: options.models === true
    };
  }

  function getObjectInfo(id) {
    const object = getProjectObject(id);
    return {
      id: object.userData.motionForgeId || null,
      name: object.name,
      type: object.type,
      position: object.position.toArray(),
      rotation: object.rotation.toArray(),
      scale: object.scale.toArray(),
      visible: object.visible,
      parent: object.parent
        ? (object.parent.userData.motionForgeId || "scene")
        : null,
      children: object.children.length
    };
  }

  function requireRenderer() {
    if (!renderer || !three) {
      throw new Error("Renderer GPU belum siap.");
    }
  }

  function disable(error) {
    lastError = error
      ? (error.message || String(error))
      : "GPU dinonaktifkan.";

    disposeRenderer();
    activeMode = "Canvas 2D";

    console.error("[GPU] Canvas 2D fallback:", lastError);
  }

  function getInfo() {
    return {
      activeMode,
      threeRevision: revision,
      initialized: !!renderer,
      width,
      height,
      textureWidth,
      textureHeight,
      error: lastError
    };
  }

  window.MotionRenderer = {
    initialize,
    present,
    renderNative,
    createProject,
    addObject,
    addLight,
    loadTexture,
    loadGLTF,
    setTransform,
    setMaterial,
    controlAnimation,
    setCamera,
    setEnvironment,
    addGroup,
    setParent,
    removeObject,
    getObjectInfo,
    getAssetManagerInfo,
    getGLTFCompressionInfo,
    clearAssetCache,
    renderProject,
    disposeProject,
    isProjectActive: function () { return projectActive; },
    dispose: disposeRenderer,
    disable,
    getInfo,
    isInitialized: function () {
      return !!renderer;
    }
  };
})();
