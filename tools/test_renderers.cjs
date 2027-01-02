const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const sourcePath = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web', 'engine', 'renderer-factory.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function createEnvironment(options = {}) {
  const canvases = [];
  const counters = { uploads: 0, allocations: 0, draws: 0, restoredResources: 0 };
  const create2dContext = () => ({
    clearRect() {},
    save() {},
    restore() {},
    createLinearGradient() { return { addColorStop() {} }; },
    fillRect() {},
    beginPath() {},
    moveTo() {},
    arc() {},
    fill() {},
    stroke() {},
    fillText() {},
    drawImage() { this.lastDraw = Array.from(arguments); }
  });

  class FakeCanvas {
    constructor() {
      this.width = 300;
      this.height = 150;
      this.listeners = new Map();
      this.contexts = new Map();
      canvases.push(this);
    }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    getContext(name) {
      if (name === '2d') {
        if (!this.contexts.has(name)) {
          this.contexts.set(name, create2dContext());
        }
        return this.contexts.get(name);
      }
      if (name === 'webgl2' && !options.webgl2) return null;
      if ((name === 'webgl' || name === 'experimental-webgl') && !options.webgl1) return null;
      if (name === 'experimental-webgl2' && !options.webgl2) return null;
      if (!name.startsWith('webgl') && !name.startsWith('experimental-webgl')) return null;
      if (!this.contexts.has(name)) this.contexts.set(name, createGl());
      return this.contexts.get(name);
    }
  }

  function createGl() {
    let id = 0;
    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      MAX_TEXTURE_SIZE: 5, MAX_RENDERBUFFER_SIZE: 23, MAX_VIEWPORT_DIMS: 24,
      TEXTURE_2D: 6, TEXTURE_MIN_FILTER: 7, TEXTURE_MAG_FILTER: 8,
      TEXTURE_WRAP_S: 9, TEXTURE_WRAP_T: 10, LINEAR: 11, CLAMP_TO_EDGE: 12,
      UNPACK_FLIP_Y_WEBGL: 13, TEXTURE0: 14, ARRAY_BUFFER: 15, STATIC_DRAW: 16,
      FLOAT: 17, RGBA: 18, UNSIGNED_BYTE: 19, NO_ERROR: 0, TRIANGLES: 20,
      COLOR_BUFFER_BIT: 25,
      QUERY_RESULT_AVAILABLE: 21, QUERY_RESULT: 22,
      createShader() { return { id: ++id }; },
      shaderSource() {},
      compileShader() {},
      getShaderParameter() { return true; },
      getShaderInfoLog() { return ''; },
      deleteShader() {},
      createProgram() { return { id: ++id }; },
      attachShader() {},
      linkProgram() {},
      getProgramParameter() { return true; },
      getProgramInfoLog() { return ''; },
      deleteProgram() {},
      createTexture() { return { id: ++id }; },
      createBuffer() { counters.restoredResources++; return { id: ++id }; },
      deleteTexture() {},
      deleteBuffer() {},
      getParameter(parameter) {
        if (parameter === gl.MAX_TEXTURE_SIZE) return options.maxTextureSize || 4096;
        if (parameter === gl.MAX_RENDERBUFFER_SIZE) return options.maxRenderbufferSize || 4096;
        if (parameter === gl.MAX_VIEWPORT_DIMS) return options.maxViewportDims || [4096, 4096];
        return false;
      },
      getExtension(name) { return name === 'EXT_disjoint_timer_query_webgl2' ? options.timerExtension || null : null; },
      bindTexture() {},
      texParameteri() {},
      pixelStorei() {},
      clearColor() {},
      clear() {},
      useProgram() {},
      activeTexture() {},
      getUniformLocation(_program, name) { return name; },
      uniform1i() {},
      uniform1f() {},
      uniform2f() {},
      drawingBufferWidth: 4096,
      drawingBufferHeight: 4096,
      bindBuffer() {},
      bufferData() {},
      getAttribLocation(_program, name) { return name === 'a_position' ? 0 : 1; },
      enableVertexAttribArray() {},
      vertexAttribPointer() {},
      viewport() {},
      texImage2D() { counters.allocations++; },
      texSubImage2D() { counters.uploads++; },
      getError() { return gl.NO_ERROR; },
      drawArrays() { counters.draws++; },
      flush() {},
      createQuery() { return { id: ++id }; },
      beginQuery() {},
      endQuery() {},
      getQueryParameter(_query, parameter) { return parameter === gl.QUERY_RESULT_AVAILABLE ? true : 1000000; },
      deleteQuery() {}
    };
    return gl;
  }

  const window = {};
  const previewCanvas = new FakeCanvas();
  const context = {
    window,
    document: {
      createElement: tag => tag === 'canvas' ? new FakeCanvas() : null,
      getElementById: id => id === 'previewCanvas' ? previewCanvas : null
    },
    performance: { now: () => 0 },
    setTimeout: (callback) => { callback(); return 1; },
    navigator: { gpu: undefined },
    Float32Array,
    Number,
    Map
  };
  vm.runInNewContext(source, context);
  return { api: window.MotionRenderers, canvases, counters, window, context, createCanvas: () => new FakeCanvas() };
}

{
  const environment = createEnvironment();
  const context = { clearRect() {}, save() {}, restore() {}, drawImage() { this.count = (this.count || 0) + 1; } };
  const target = { getContext: () => context };
  const renderer = environment.api.createRenderer(target, '2d');
  const sourceCanvas = {};
  renderer.present(sourceCanvas, 640, 360);
  assert.equal(renderer.getInfo().activeMode, '2d');
  assert.equal(context.count, 1, 'Canvas 2D should receive the unchanged source frame');
}

{
  const environment = createEnvironment({ webgl2: true, webgl1: true });
  const target = { getContext: () => ({ clearRect() {}, save() {}, restore() {}, drawImage() {} }) };
  const renderer = environment.api.createRenderer(target, 'auto');
  assert.equal(renderer.getInfo().activeMode, 'webgl2', 'auto should prefer functional WebGL 2');
  renderer.setEffects({ opacity: 0.5, brightness: 0.1, contrast: 1.2 });
  renderer.present({}, 640, 360);
  renderer.present({}, 640, 360);
  assert.equal(environment.counters.allocations, 1, 'same-size frames should reuse texture storage');
  assert.equal(environment.counters.uploads, 2, 'each frame should update the reused texture');
  assert.equal(environment.counters.draws, 2);
  assert.equal(renderer.getInfo().textureBytes, 640 * 360 * 4);
  assert.equal(renderer.getInfo().estimatedGpuBytes, 640 * 360 * 8);
  renderer.dispose();
}

{
  const environment = createEnvironment({ webgl1: true });
  const target = { getContext: () => ({ clearRect() {}, save() {}, restore() {}, drawImage() {} }) };
  const renderer = environment.api.createRenderer(target, 'auto');
  assert.equal(renderer.getInfo().activeMode, 'webgl1', 'auto should use WebGL 1 if WebGL 2 is unavailable');
  renderer.dispose();
}

{
  const environment = createEnvironment({ webgl2: true, maxTextureSize: 1024 });
  let drawnWidth = 0;
  const target = { getContext: () => ({
    clearRect() {},
    save() {},
    restore() {},
    drawImage(_source, _x, _y, width, height) { drawnWidth = width; }
  }) };
  const renderer = environment.api.createRenderer(target, 'webgl2');
  renderer.present({}, 2048, 1080);
  assert.equal(renderer.getInfo().activeMode, '2d', 'oversized frames should fall back instead of downscaling');
  assert.equal(drawnWidth, 2048, 'fallback should preserve output resolution');
  assert.match(renderer.getInfo().fallbackReason, /MAX_TEXTURE_SIZE/);
}

{
  const environment = createEnvironment({ webgl2: true, maxViewportDims: [1024, 1024] });
  let drawnWidth = 0;
  const target = { getContext: () => ({
    clearRect() {},
    save() {},
    restore() {},
    drawImage(_source, _x, _y, width) { drawnWidth = width; }
  }) };
  const renderer = environment.api.createRenderer(target, 'webgl2');
  renderer.present({}, 2048, 1080);
  assert.equal(renderer.getInfo().activeMode, '2d', 'framebuffer limits should trigger a safe fallback');
  assert.equal(drawnWidth, 2048, 'framebuffer fallback must retain the full requested resolution');
}

{
  const environment = createEnvironment({ webgl2: true });
  const target = { getContext: () => ({ clearRect() {}, save() {}, restore() {}, drawImage() {} }) };
  const renderer = environment.api.createRenderer(target, 'webgl2');
  const surface = environment.canvases.at(-1);
  let prevented = false;
  surface.listeners.get('webglcontextlost')({ preventDefault() { prevented = true; } });
  renderer.present({}, 320, 180);
  assert.equal(prevented, true, 'context loss should be allowed to restore');
  assert.equal(renderer.getInfo().activeMode, '2d', 'context loss should fall back without dropping the frame');
  assert.match(renderer.getInfo().fallbackReason, /context/);
}

{
  const environment = createEnvironment({ webgl2: true });
  const target = { getContext: () => ({ clearRect() {}, save() {}, restore() {}, drawImage() {} }) };
  const renderer = environment.api.createRenderer(target, 'webgl2');
  const surface = environment.canvases.at(-1);
  const buffersBeforeRestore = environment.counters.restoredResources;
  surface.listeners.get('webglcontextlost')({ preventDefault() {} });
  surface.listeners.get('webglcontextrestored')();
  assert.ok(environment.counters.restoredResources > buffersBeforeRestore, 'restored contexts should recreate GPU resources');
  renderer.present({}, 320, 180);
  assert.equal(renderer.getInfo().activeMode, 'webgl2');
}

{
  const environment = createEnvironment();
  const target = { getContext: () => ({ clearRect() {}, save() {}, restore() {}, drawImage() {} }) };
  const renderer = environment.api.createRenderer(target, 'auto');
  assert.equal(renderer.getInfo().activeMode, '2d', 'unsupported WebGL should retain Canvas 2D');
  assert.throws(() => renderer.select('webgl2'), /tidak dapat digunakan/);
  const capabilities = environment.api.getCapabilities();
  assert.equal(capabilities.canvas2d, true);
  assert.equal(capabilities.webgl2.supported, false);
}

{
  const environment = createEnvironment({
    webgl2: true,
    timerExtension: { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }
  });
  const target = { getContext: () => ({ clearRect() {}, save() {}, restore() {}, drawImage() {} }) };
  const renderer = environment.api.createRenderer(target, 'webgl2');
  assert.equal(renderer.setGpuTimingEnabled(true), true, 'GPU timer is enabled only with its extension');
  renderer.present({}, 320, 180);
  assert.deepEqual(Array.from(renderer.pollGpuTimers()), [1], 'timer query results are polled without blocking');
}

{
  const environment = createEnvironment();
  const engineSource = fs.readFileSync(
    path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web', 'engine', 'canvas-engine.js'),
    'utf8'
  );
  vm.runInContext(engineSource, vm.createContext(environment.context));
  const engine = environment.window.MotionEngine;
  const capabilities = engine.getCapabilities();
  assert.equal(typeof capabilities.webgl2, 'boolean', 'legacy WebGL2 capability shape should remain boolean');
  assert.equal(capabilities.rendererCapabilities.webgl2.supported, false);
  engine.compileUserCode('function draw(ctx, time, width, height) { ctx.fillRect(0, 0, width, height); }');
  engine.setOutputSize(100, 80);
  engine.renderAt(0.5);
  assert.equal(engine.getOutputSize().width, 100);
  assert.equal(engine.getOutputSize().height, 80);
  assert.throws(() => engine.setOutputSize(NaN, 80), /angka finite/);
  assert.equal(engine.getOutputSize().width, 100, 'invalid dimensions should not corrupt the current target');
  assert.equal(engine.getCanvas(), environment.canvases[0]);
  const exportCanvas = environment.createCanvas();
  engine.setRenderTarget(exportCanvas);
  engine.setOutputSize(128, 96);
  engine.renderAt(1);
  assert.equal(engine.getCanvas(), exportCanvas, 'separate export target should remain supported');
  assert.equal(exportCanvas.width, 128, 'target dimensions should follow requested resolution');
  assert.ok(exportCanvas.getContext('2d').lastDraw, 'Canvas 2D fallback should present rendered frames');
}

{
  const environment = createEnvironment({ webgl2: true });
  const engineSource = fs.readFileSync(
    path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web', 'engine', 'canvas-engine.js'),
    'utf8'
  );
  vm.runInContext(engineSource, vm.createContext(environment.context));
  const engine = environment.window.MotionEngine;
  assert.equal(engine.setRenderer('auto'), 'webgl2', 'automatic renderer selection should prefer working WebGL 2');
  engine.renderAt(0.25);
  assert.ok(environment.counters.draws > 0, 'engine rendering should reach the WebGL backend');
  assert.throws(() => engine.setRenderer('unknown'), /Mode renderer tidak dikenal/);
}

console.log('PASS: renderer selection, Canvas fallback, texture reuse, resolution safety, and optional GPU timing');
