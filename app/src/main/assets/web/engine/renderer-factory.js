(function (global) {
  "use strict";

  const MODES = ["auto", "webgl2", "webgl1", "2d"];

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Tidak dapat membuat shader.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader) || "Shader tidak dapat dikompilasi.";
      gl.deleteShader(shader);
      throw new Error(message);
    }
    return shader;
  }

  function createProgram(gl, webgl2) {
    const vertexSource = webgl2
      ? "#version 300 es\nin vec2 a_position; in vec2 a_texCoord; uniform vec2 u_scale; uniform vec2 u_translate; out vec2 v_texCoord; void main(){ gl_Position=vec4(a_position*u_scale+u_translate,0.0,1.0); v_texCoord=a_texCoord; }"
      : "attribute vec2 a_position; attribute vec2 a_texCoord; uniform vec2 u_scale; uniform vec2 u_translate; varying vec2 v_texCoord; void main(){ gl_Position=vec4(a_position*u_scale+u_translate,0.0,1.0); v_texCoord=a_texCoord; }";
    const fragmentSource = webgl2
      ? "#version 300 es\nprecision mediump float; uniform sampler2D u_image; uniform float u_opacity; uniform float u_brightness; uniform float u_contrast; in vec2 v_texCoord; out vec4 outColor; void main(){ vec4 color=texture(u_image,v_texCoord); color.rgb=(color.rgb-0.5)*u_contrast+0.5+u_brightness; outColor=vec4(color.rgb,color.a*u_opacity); }"
      : "precision mediump float; uniform sampler2D u_image; uniform float u_opacity; uniform float u_brightness; uniform float u_contrast; varying vec2 v_texCoord; void main(){ vec4 color=texture2D(u_image,v_texCoord); color.rgb=(color.rgb-0.5)*u_contrast+0.5+u_brightness; gl_FragColor=vec4(color.rgb,color.a*u_opacity); }";
    const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    const program = gl.createProgram();
    if (!program) throw new Error("Tidak dapat membuat program WebGL.");
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(program) || "Program WebGL tidak dapat ditautkan.";
      gl.deleteProgram(program);
      throw new Error(message);
    }
    return program;
  }

  function createGlRenderer(mode) {
    const webgl2 = mode === "webgl2";
    const surface = document.createElement("canvas");
    const attributes = {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true
    };
    const gl = surface.getContext(webgl2 ? "webgl2" : "webgl", attributes) ||
      surface.getContext(webgl2 ? "experimental-webgl2" : "experimental-webgl", attributes);
    if (!gl) throw new Error(mode + " context tidak tersedia.");

    let program;
    let texture;
    let buffer;
    let uniforms;
    let lost = false;
    let initialized = false;
    let textureWidth = 0;
    let textureHeight = 0;
    let maxTextureSize = 0;
    let maxRenderbufferSize = 0;
    let maxViewportWidth = 0;
    let maxViewportHeight = 0;
    let timerExtension = null;
    let activeTimer = null;
    let gpuTimingEnabled = false;
    let metricsEnabled = false;
    const pendingTimers = [];
    let effects = {
      opacity: 1, brightness: 0, contrast: 1,
      scaleX: 1, scaleY: 1, translateX: 0, translateY: 0
    };

    function initialize() {
      if (lost) throw new Error("WebGL context sedang hilang.");
      const nextProgram = createProgram(gl, webgl2);
      const nextTexture = gl.createTexture();
      const nextBuffer = gl.createBuffer();
      if (!nextTexture || !nextBuffer) throw new Error("Resource WebGL tidak dapat dibuat.");
      if (program) gl.deleteProgram(program);
      if (texture) gl.deleteTexture(texture);
      if (buffer) gl.deleteBuffer(buffer);
      program = nextProgram;
      texture = nextTexture;
      buffer = nextBuffer;
      maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      maxRenderbufferSize = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
      const viewportLimits = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      maxViewportWidth = viewportLimits[0];
      maxViewportHeight = viewportLimits[1];
      timerExtension = gl.getExtension(webgl2 ? "EXT_disjoint_timer_query_webgl2" : "EXT_disjoint_timer_query");

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.clearColor(0, 0, 0, 0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      uniforms = {
        image: gl.getUniformLocation(program, "u_image"),
        opacity: gl.getUniformLocation(program, "u_opacity"),
        brightness: gl.getUniformLocation(program, "u_brightness"),
        contrast: gl.getUniformLocation(program, "u_contrast"),
        scale: gl.getUniformLocation(program, "u_scale"),
        translate: gl.getUniformLocation(program, "u_translate")
      };
      gl.uniform1i(uniforms.image, 0);
      const vertices = new Float32Array([
        -1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1,
        -1, 1, 0, 1, 1, -1, 1, 0, 1, 1, 1, 1
      ]);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, "a_position");
      const texCoord = gl.getAttribLocation(program, "a_texCoord");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(texCoord);
      gl.vertexAttribPointer(texCoord, 2, gl.FLOAT, false, 16, 8);
      textureWidth = 0;
      textureHeight = 0;
      initialized = true;
    }

    surface.addEventListener("webglcontextlost", event => {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      lost = true;
      initialized = false;
    });
    surface.addEventListener("webglcontextrestored", () => {
      lost = false;
      program = null;
      texture = null;
      buffer = null;
      textureWidth = 0;
      textureHeight = 0;
      activeTimer = null;
      pendingTimers.length = 0;
      try { initialize(); } catch (_) { initialized = false; }
    });
    try {
      initialize();
    } catch (error) {
      const extension = gl.getExtension("WEBGL_lose_context");
      if (extension) extension.loseContext();
      throw error;
    }

    return {
      mode,
      surface,
      setEffects(value) {
        const input = value || {};
        effects = {
          opacity: Number.isFinite(input.opacity) ? Math.min(1, Math.max(0, input.opacity)) : 1,
          brightness: Number.isFinite(input.brightness) ? Math.min(1, Math.max(-1, input.brightness)) : 0,
          contrast: Number.isFinite(input.contrast) ? Math.min(2, Math.max(0, input.contrast)) : 1,
          scaleX: Number.isFinite(input.scaleX) ? Math.min(4, Math.max(0.05, input.scaleX)) : 1,
          scaleY: Number.isFinite(input.scaleY) ? Math.min(4, Math.max(0.05, input.scaleY)) : 1,
          translateX: Number.isFinite(input.translateX) ? Math.min(2, Math.max(-2, input.translateX)) : 0,
          translateY: Number.isFinite(input.translateY) ? Math.min(2, Math.max(-2, input.translateY)) : 0
        };
      },
      present(source, target, width, height) {
        if (!initialized || lost) throw new Error("WebGL context tidak siap.");
        if (width > maxTextureSize || height > maxTextureSize) {
          throw new Error("Ukuran frame melampaui MAX_TEXTURE_SIZE (" + maxTextureSize + ").");
        }
        const maxWidth = Math.min(maxRenderbufferSize, maxViewportWidth);
        const maxHeight = Math.min(maxRenderbufferSize, maxViewportHeight);
        if (width > maxWidth || height > maxHeight) {
          throw new Error("Ukuran frame melampaui batas framebuffer/viewport WebGL (" + maxWidth + "x" + maxHeight + ").");
        }
        if (surface.width !== width || surface.height !== height) {
          surface.width = width;
          surface.height = height;
        }
        if (surface.width !== width || surface.height !== height) {
          throw new Error("WebGL canvas tidak dapat mengalokasikan ukuran output yang diminta.");
        }
        if (gl.drawingBufferWidth < width || gl.drawingBufferHeight < height) {
          throw new Error("WebGL drawing buffer tidak mendukung ukuran output yang diminta.");
        }
        gl.viewport(0, 0, width, height);
        const uploadStarted = metricsEnabled ? performance.now() : 0;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        if (textureWidth !== width || textureHeight !== height) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          textureWidth = width;
          textureHeight = height;
          if (gl.getError() !== gl.NO_ERROR) {
            textureWidth = 0;
            textureHeight = 0;
            throw new Error("Alokasi texture WebGL gagal.");
          }
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
        const uploadCallMs = metricsEnabled ? performance.now() - uploadStarted : 0;
        const drawStarted = metricsEnabled ? performance.now() : 0;
        gl.useProgram(program);
        gl.uniform1f(uniforms.opacity, effects.opacity);
        gl.uniform1f(uniforms.brightness, effects.brightness);
        gl.uniform1f(uniforms.contrast, effects.contrast);
        gl.uniform2f(uniforms.scale, effects.scaleX, effects.scaleY);
        gl.uniform2f(uniforms.translate, effects.translateX, effects.translateY);
        if (gpuTimingEnabled) this.beginGpuTimer();
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.flush();
        if (gpuTimingEnabled) this.endGpuTimer();
        const drawSubmitMs = metricsEnabled ? performance.now() - drawStarted : 0;
        const copyStarted = metricsEnabled ? performance.now() : 0;
        const targetContext = target.getContext("2d");
        if (!targetContext) throw new Error("Canvas 2D output tidak tersedia.");
        targetContext.clearRect(0, 0, width, height);
        targetContext.drawImage(surface, 0, 0, width, height);
        return metricsEnabled
          ? { uploadCallMs, drawSubmitMs, outputCopyMs: performance.now() - copyStarted }
          : undefined;
      },
      beginGpuTimer() {
        if (!timerExtension || activeTimer) return false;
        if (webgl2) {
          activeTimer = gl.createQuery();
          gl.beginQuery(timerExtension.TIME_ELAPSED_EXT, activeTimer);
        } else {
          activeTimer = timerExtension.createQueryEXT();
          timerExtension.beginQueryEXT(timerExtension.TIME_ELAPSED_EXT, activeTimer);
        }
        return !!activeTimer;
      },
      setGpuTimingEnabled(enabled) {
        gpuTimingEnabled = !!enabled && !!timerExtension;
        return gpuTimingEnabled;
      },
      setMetricsEnabled(enabled) {
        metricsEnabled = !!enabled;
        return metricsEnabled;
      },
      endGpuTimer() {
        if (!timerExtension || !activeTimer) return false;
        if (webgl2) gl.endQuery(timerExtension.TIME_ELAPSED_EXT);
        else timerExtension.endQueryEXT(timerExtension.TIME_ELAPSED_EXT);
        pendingTimers.push(activeTimer);
        activeTimer = null;
        return true;
      },
      pollGpuTimers() {
        if (!timerExtension) return [];
        const results = [];
        for (let i = pendingTimers.length - 1; i >= 0; i--) {
          const query = pendingTimers[i];
          const available = webgl2
            ? gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)
            : timerExtension.getQueryObjectEXT(query, timerExtension.QUERY_RESULT_AVAILABLE_EXT);
          if (!available) continue;
          pendingTimers.splice(i, 1);
          const disjoint = gl.getParameter(timerExtension.GPU_DISJOINT_EXT);
          const nanoseconds = webgl2
            ? gl.getQueryParameter(query, gl.QUERY_RESULT)
            : timerExtension.getQueryObjectEXT(query, timerExtension.QUERY_RESULT_EXT);
          if (!disjoint) results.push(nanoseconds / 1000000);
          if (webgl2) gl.deleteQuery(query);
          else timerExtension.deleteQueryEXT(query);
        }
        return results;
      },
      dispose(releaseContext) {
        if (!lost) {
          if (activeTimer && timerExtension) {
            if (webgl2) {
              gl.endQuery(timerExtension.TIME_ELAPSED_EXT);
              gl.deleteQuery(activeTimer);
            } else {
              timerExtension.endQueryEXT(timerExtension.TIME_ELAPSED_EXT);
              timerExtension.deleteQueryEXT(activeTimer);
            }
          }
          for (const query of pendingTimers) {
            if (webgl2) gl.deleteQuery(query);
            else if (timerExtension) timerExtension.deleteQueryEXT(query);
          }
          if (program) gl.deleteProgram(program);
          if (texture) gl.deleteTexture(texture);
          if (buffer) gl.deleteBuffer(buffer);
        }
        activeTimer = null;
        pendingTimers.length = 0;
        initialized = false;
        if (releaseContext) {
          const extension = gl.getExtension("WEBGL_lose_context");
          if (extension) extension.loseContext();
        }
      },
      getInfo() {
        const textureBytes = textureWidth * textureHeight * 4;
        const framebufferBytes = surface.width * surface.height * 4;
        return {
          mode,
          maxTextureSize,
          maxRenderbufferSize,
          maxViewportWidth,
          maxViewportHeight,
          textureBytes,
          framebufferBytes,
          estimatedGpuBytes: textureBytes + framebufferBytes,
          gpuTimerQuery: !!timerExtension
        };
      }
    };
  }

  function createRenderer(target, initialMode) {
    let renderer = null;
    if (initialMode != null && !MODES.includes(initialMode)) {
      throw new Error("Mode renderer tidak dikenal: " + initialMode);
    }
    let requestedMode = initialMode || "2d";
    let activeMode = "2d";
    let lastFallbackReason = "";
    let effects = null;
    let metricsEnabled = false;
    const context2d = target.getContext("2d");
    if (!context2d) throw new Error("Canvas 2D output tidak tersedia.");

    function present2d(source, width, height) {
      const started = metricsEnabled ? performance.now() : 0;
      context2d.save();
      try {
        context2d.clearRect(0, 0, width, height);
        context2d.globalAlpha = effects ? effects.opacity : 1;
        if (effects) {
          const brightness = 1 + effects.brightness * 2;
          if ((effects.brightness !== 0 || effects.contrast !== 1) &&
              typeof context2d.filter !== "string") {
            throw new Error("Canvas 2D filter tidak tersedia pada perangkat ini.");
          }
          if (typeof context2d.filter === "string") {
            context2d.filter = "brightness(" + brightness + ") contrast(" +
              (effects.contrast / brightness * 100) + "%)";
          }
          context2d.translate(width / 2 + effects.translateX * width / 2, height / 2 + effects.translateY * height / 2);
          context2d.scale(effects.scaleX, effects.scaleY);
          context2d.drawImage(source, -width / 2, -height / 2, width, height);
        } else {
          context2d.drawImage(source, 0, 0, width, height);
        }
      } finally {
        context2d.restore();
      }
      return metricsEnabled
        ? { uploadCallMs: 0, drawSubmitMs: 0, outputCopyMs: performance.now() - started }
        : undefined;
    }

    function select(mode) {
      if (!MODES.includes(mode)) throw new Error("Mode renderer tidak dikenal: " + mode);
      const requested = mode;
      const candidates = requested === "auto" ? ["webgl2", "webgl1", "2d"] : [requested];
      let failure = "";
      for (const candidate of candidates) {
        if (candidate === "2d") {
          if (renderer && renderer.dispose) renderer.dispose(true);
          renderer = null;
          activeMode = "2d";
          requestedMode = requested;
          lastFallbackReason = failure;
          return activeMode;
        }
        try {
          const next = createGlRenderer(candidate);
          if (effects) next.setEffects(effects);
          if (renderer && renderer.dispose) renderer.dispose(true);
          renderer = next;
          activeMode = candidate;
          requestedMode = requested;
          lastFallbackReason = failure;
          return activeMode;
        } catch (error) {
          failure = error && error.message ? error.message : String(error);
          if (requested !== "auto") throw new Error(candidate + " tidak dapat digunakan: " + failure);
        }
      }
      activeMode = "2d";
      requestedMode = requested;
      lastFallbackReason = failure;
      return activeMode;
    }

    select(requestedMode);
    return {
      present(source, width, height) {
        if (!renderer) {
          return present2d(source, width, height);
        }
        try {
          return renderer.present(source, target, width, height);
        } catch (error) {
          lastFallbackReason = error && error.message ? error.message : String(error);
          renderer.dispose(true);
          renderer = null;
          activeMode = "2d";
          present2d(source, width, height);
          return { uploadCallMs: 0, drawSubmitMs: 0, outputCopyMs: 0, fallbackReason: lastFallbackReason };
        }
      },
      beginGpuTimer() {
        return !!(renderer && renderer.beginGpuTimer && renderer.beginGpuTimer());
      },
      setGpuTimingEnabled(enabled) {
        return !!(renderer && renderer.setGpuTimingEnabled && renderer.setGpuTimingEnabled(enabled));
      },
      setMetricsEnabled(enabled) {
        metricsEnabled = !!enabled;
        if (renderer && renderer.setMetricsEnabled) renderer.setMetricsEnabled(metricsEnabled);
        return metricsEnabled;
      },
      endGpuTimer() {
        return !!(renderer && renderer.endGpuTimer && renderer.endGpuTimer());
      },
      pollGpuTimers() {
        return renderer && renderer.pollGpuTimers ? renderer.pollGpuTimers() : [];
      },
      select,
      setEffects(value) {
        const input = value || {};
        effects = {
          opacity: Number.isFinite(input.opacity) ? Math.min(1, Math.max(0, input.opacity)) : 1,
          brightness: Number.isFinite(input.brightness) ? Math.min(1, Math.max(-1, input.brightness)) : 0,
          contrast: Number.isFinite(input.contrast) ? Math.min(2, Math.max(0, input.contrast)) : 1,
          scaleX: Number.isFinite(input.scaleX) ? Math.min(4, Math.max(0.05, input.scaleX)) : 1,
          scaleY: Number.isFinite(input.scaleY) ? Math.min(4, Math.max(0.05, input.scaleY)) : 1,
          translateX: Number.isFinite(input.translateX) ? Math.min(2, Math.max(-2, input.translateX)) : 0,
          translateY: Number.isFinite(input.translateY) ? Math.min(2, Math.max(-2, input.translateY)) : 0
        };
        if (renderer) renderer.setEffects(effects);
      },
      getInfo() {
        return {
          requestedMode,
          activeMode,
          fallbackReason: lastFallbackReason,
          ...(renderer ? renderer.getInfo() : {
            textureBytes: 0,
            framebufferBytes: 0,
            estimatedGpuBytes: 0,
            maxTextureSize: 0,
            maxRenderbufferSize: 0,
            gpuTimerQuery: false
          })
        };
      },
      dispose() {
        if (renderer) renderer.dispose(true);
        renderer = null;
        activeMode = "2d";
      }
    };
  }

  let cachedCapabilities = null;
  function probe(mode) {
    let backend;
    try {
      backend = createGlRenderer(mode);
      return { supported: true, ...backend.getInfo() };
    } catch (error) {
      return { supported: false, reason: error && error.message ? error.message : String(error) };
    } finally {
      if (backend) backend.dispose(true);
    }
  }

  global.MotionRenderers = {
    createRenderer,
    getCapabilities() {
      if (!cachedCapabilities) {
        cachedCapabilities = {
          webgl2: probe("webgl2"),
          webgl1: probe("webgl1"),
          canvas2d: true,
          modes: MODES.slice()
        };
      }
      return cachedCapabilities;
    }
  };
})(window);
