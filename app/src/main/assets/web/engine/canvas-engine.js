(function () {
  "use strict";

  const canvas = document.getElementById("previewCanvas");
  const ctx = canvas.getContext("2d", { alpha: false });

  let width = 640;
  let height = 360;
  let scene = "particles";
  let title = "MOTION FORGE";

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
    renderAt(0);
  }

  function setScene(name, text) {
    scene = name;
    title = text || "MOTION FORGE";
  }

  function background() {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#11152b");
    gradient.addColorStop(1, "#28134b");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }

  function drawParticles(t) {
    background();

    const count = 65;
    for (let i = 0; i < count; i++) {
      const seed = i * 12.9898;
      const xBase = (Math.sin(seed) * 0.5 + 0.5) * width;
      const yBase = (Math.cos(seed * 1.7) * 0.5 + 0.5) * height;
      const speed = 12 + (i % 7) * 5;
      const x = (xBase + Math.sin(t * 0.7 + i) * 25 + width) % width;
      const y = (yBase - t * speed + height * 3) % height;
      const radius = 1.5 + (i % 4);

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(174,155,255," + (0.25 + (i % 5) * 0.12) + ")";
      ctx.fill();
    }

    drawTitle(t);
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

  function drawText(t) {
    background();

    const scale = Math.min(width / 640, height / 360);
    const progress = Math.min(1, Math.max(0, t / 1.5));
    const eased = 1 - Math.pow(1 - progress, 3);
    const fontSize = Math.max(20, 43 * scale);

    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.globalAlpha = progress;
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "#9c80ff";
    ctx.shadowBlur = 22 * scale;
    ctx.font = "bold " + fontSize + "px Arial";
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
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;

      ctx.beginPath();
      ctx.arc(x, y, 9 + i * 3, 0, Math.PI * 2);
      ctx.fillStyle = ["#a58aff", "#56d9ff", "#ff8bd4"][i];
      ctx.fill();
    }

    drawTitle(t);
  }

  function renderAt(time) {
    const t = Math.max(0, Number(time) || 0);

    if (scene === "text") drawText(t);
    else if (scene === "orbit") drawOrbit(t);
    else drawParticles(t);
  }

  window.MotionEngine = {
    renderAt,
    setRatio,
    setScene,
    getCanvas: function () { return canvas; }
  };

  setRatio("16:9");
})();
