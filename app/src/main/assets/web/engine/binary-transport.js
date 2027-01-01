(function (global) {
  "use strict";

  let port = null;
  let ready = false;
  let nextSequence = 0;
  let resolveReady;
  let readyPromise = new Promise(resolve => { resolveReady = resolve; });
  const pendingAcks = new Map();

  function handlePortMessage(event) {
    if (typeof event.data !== "string") return;
    const parts = event.data.split("|");
    if (event.data === "READY_ACK") {
      ready = true;
      resolveReady(true);
      return;
    }

    const type = parts[0];
    const sequence = Number(parts[1]);
    const pending = pendingAcks.get(sequence);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingAcks.delete(sequence);

    if (type === "ACK") {
      const count = Number(parts[2]);
      if (count !== pending.expectedCount) {
        pending.reject(new Error("ACK jumlah sample tidak cocok untuk paket " + sequence + "."));
      } else {
        pending.resolve(count);
      }
    } else if (type === "ERR") {
      pending.reject(new Error(parts.slice(2).join("|") || "Native binary transfer gagal."));
    }
  }

  global.addEventListener("message", event => {
    if (event.data !== "MOTIONFORGE_BINARY_V1" || !event.ports || !event.ports[0]) return;
    try {
      if (port) port.close();
      port = event.ports[0];
      ready = false;
      nextSequence = 0;
      readyPromise = new Promise(resolve => { resolveReady = resolve; });
      port.onmessage = handlePortMessage;
      if (typeof port.start === "function") port.start();
      port.postMessage("READY");
    } catch (_) {
      ready = false;
      port = null;
    }
  });

  global.MotionForgeBinaryTransport = {
    async waitUntilReady(timeoutMs) {
      if (ready) return true;
      let timer = 0;
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      });
      const result = await Promise.race([readyPromise, timeout]);
      clearTimeout(timer);
      return result === true && ready;
    },

    reset() {
      nextSequence = 0;
    },

    async sendBatch(packet, expectedCount) {
      if (!ready || !port) throw new Error("Kanal ArrayBuffer belum siap.");
      // The application intentionally uses a single outstanding packet. Enforce
      // that limit here as well so future call sites cannot silently grow a queue.
      if (pendingAcks.size !== 0) throw new Error("Masih ada paket binary yang menunggu ACK.");
      const sequence = nextSequence++;
      const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
      if (bytes.byteLength < 6 || expectedCount < 1 || expectedCount > 64) {
        throw new Error("Paket binary tidak valid.");
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      view.setUint32(0, sequence, true);
      view.setUint16(4, expectedCount, true);

      let resolveAck;
      let rejectAck;
      const acknowledgement = new Promise((resolve, reject) => {
        resolveAck = resolve;
        rejectAck = reject;
      });
      const timer = setTimeout(() => {
        pendingAcks.delete(sequence);
        rejectAck(new Error("Timeout ACK paket binary " + sequence + "."));
      }, 30000);
      pendingAcks.set(sequence, { resolve: resolveAck, reject: rejectAck, timer, expectedCount });

      try {
        // Transfer ownership of the ArrayBuffer instead of converting it to Base64.
        port.postMessage(bytes.buffer, [bytes.buffer]);
      } catch (error) {
        clearTimeout(timer);
        pendingAcks.delete(sequence);
        rejectAck(error);
      }
      return acknowledgement;
    }
  };
})(window);
