(function (global) {
  "use strict";

  let port = null;
  let ready = false;
  let nextSequence = 0;
  let resolveReady;
  let readyPromise = new Promise(resolve => { resolveReady = resolve; });
  const pendingAcks = new Map();
  const MAX_OUTSTANDING_PACKETS = 2;
  const MAX_OUTSTANDING_BYTES = 2 * 1024 * 1024;
  let outstandingBytes = 0;

  function removePending(sequence, pending) {
    if (pendingAcks.get(sequence) !== pending) return;
    clearTimeout(pending.timer);
    pendingAcks.delete(sequence);
    outstandingBytes -= pending.byteLength;
  }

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
    removePending(sequence, pending);

    if (type === "ACK") {
      const count = Number(parts[2]);
      if (count !== pending.expectedCount) {
        pending.reject(new Error("ACK jumlah sample tidak cocok untuk paket " + sequence + "."));
      } else {
        if (pending.onAcknowledged) {
          pending.onAcknowledged({
            lockWaitMs: Number(parts[3]) / 1e6 || 0,
            validationMs: Number(parts[4]) / 1e6 || 0,
            muxerWriteMs: Number(parts[5]) / 1e6 || 0,
            callbackMs: Number(parts[6]) / 1e6 || 0
          });
        }
        pending.resolve(count);
      }
    } else if (type === "ERR") {
      pending.reject(new Error(parts.slice(2).join("|") || "Native binary transfer gagal."));
    } else {
      pending.reject(new Error("Respons ACK paket binary tidak valid."));
    }
  }

  global.addEventListener("message", event => {
    if (event.data !== "MOTIONFORGE_BINARY_V1" || !event.ports || !event.ports[0]) return;
    try {
      if (port) port.close();
      port = event.ports[0];
      ready = false;
      nextSequence = 0;
      outstandingBytes = 0;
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
    maxOutstandingPackets: MAX_OUTSTANDING_PACKETS,
    maxOutstandingBytes: MAX_OUTSTANDING_BYTES,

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

    async sendBatch(packet, expectedCount, onAcknowledged) {
      if (!ready || !port) throw new Error("Kanal ArrayBuffer belum siap.");
      const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
      if (bytes.byteLength < 6 || expectedCount < 1 || expectedCount > 64) {
        throw new Error("Paket binary tidak valid.");
      }
      if (bytes.byteLength > MAX_OUTSTANDING_BYTES ||
          pendingAcks.size >= MAX_OUTSTANDING_PACKETS ||
          outstandingBytes + bytes.byteLength > MAX_OUTSTANDING_BYTES) {
        throw new Error("Batas paket binary outstanding tercapai.");
      }
      const sequence = nextSequence++;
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
        removePending(sequence, pending);
        rejectAck(new Error("Timeout ACK paket binary " + sequence + "."));
      }, 30000);
      const pending = {
        resolve: resolveAck,
        reject: rejectAck,
        timer,
        expectedCount,
        byteLength: bytes.byteLength,
        onAcknowledged
      };
      pendingAcks.set(sequence, pending);
      outstandingBytes += bytes.byteLength;

      try {
        // Transfer ownership of the ArrayBuffer instead of converting it to Base64.
        port.postMessage(bytes.buffer, [bytes.buffer]);
      } catch (error) {
        removePending(sequence, pending);
        rejectAck(error);
      }
      return acknowledgement;
    }
  };
})(window);
