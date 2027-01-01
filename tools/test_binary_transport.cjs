const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const modulePath = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web', 'engine', 'binary-transport.js');
const source = fs.readFileSync(modulePath, 'utf8');
const listeners = new Map();
const timers = new Map();
let nextTimer = 0;
const fakeWindow = {
  addEventListener(name, callback) { listeners.set(name, callback); }
};
const fakeSetTimeout = (callback, delay) => {
  const id = ++nextTimer;
  timers.set(id, { callback, delay });
  return id;
};
const fakeClearTimeout = id => timers.delete(id);
vm.runInNewContext(source, {
  window: fakeWindow,
  setTimeout: fakeSetTimeout,
  clearTimeout: fakeClearTimeout,
  Map,
  Promise,
  Uint8Array,
  DataView
});

const transport = fakeWindow.MotionForgeBinaryTransport;
assert.ok(transport, 'transport module should expose its API');
assert.equal(transport.maxOutstandingPackets, 2);
assert.equal(transport.maxOutstandingBytes, 2 * 1024 * 1024);

const received = [];
const transfers = [];
let autoAck = true;
const port = {
  onmessage: null,
  start() {},
  close() {},
  postMessage(message, transferList) {
    if (message === 'READY') {
      queueMicrotask(() => this.onmessage({ data: 'READY_ACK' }));
      return;
    }
    const data = new Uint8Array(message);
    const view = new DataView(message);
    const sequence = view.getUint32(0, true);
    const count = view.getUint16(4, true);
    const timestamp = Number(view.getBigUint64(6, true));
    const keyFrame = data[14] === 1;
    const payloadLength = view.getUint32(15, true);
    const payload = Array.from(data.slice(19, 19 + payloadLength));
    received.push({ sequence, count, timestamp, keyFrame, payload });
    transfers.push(transferList);
    if (autoAck) queueMicrotask(() => this.onmessage({ data: `ACK|${sequence}|${count}` }));
  }
};

listeners.get('message')({ data: 'MOTIONFORGE_BINARY_V1', ports: [port] });

function createRecordPacket(timestamp, keyFrame, payload) {
  const packet = new Uint8Array(6 + 13 + payload.length);
  const view = new DataView(packet.buffer);
  view.setBigUint64(6, BigInt(timestamp), true);
  packet[14] = keyFrame ? 1 : 0;
  view.setUint32(15, payload.length, true);
  packet.set(payload, 19);
  return packet;
}

function acknowledge(sequence, count = 1, timings = [0, 0, 0, 0]) {
  port.onmessage({ data: `ACK|${sequence}|${count}|${timings.join('|')}` });
}

(async () => {
  assert.equal(await transport.waitUntilReady(500), true, 'READY handshake should complete');
  transport.reset();
  autoAck = false;

  let observedNativeTimings = null;
  const firstPromise = transport.sendBatch(
    createRecordPacket(0, true, [0, 0, 0, 1, 0x65]),
    1,
    timings => { observedNativeTimings = timings; }
  );
  const secondPromise = transport.sendBatch(createRecordPacket(16667, false, [0, 0, 0, 1, 0x41]), 1);
  await assert.rejects(
    transport.sendBatch(createRecordPacket(33333, false, [0, 0, 0, 1, 0x41]), 1),
    /Batas paket binary outstanding/
  );
  assert.equal(received.length, 2, 'two packets may be outstanding, but no third packet may be sent');
  assert.deepEqual(received.map(packet => packet.sequence), [0, 1], 'sequence numbers must be assigned in send order');
  assert.deepEqual(transfers.map(items => items.length), [1, 1], 'ArrayBuffers should be transferred, not copied');

  let firstResolved = false;
  firstPromise.then(() => { firstResolved = true; });
  acknowledge(1);
  assert.equal(await secondPromise, 1, 'out-of-order ACK should resolve its matching packet');
  acknowledge(1);
  await Promise.resolve();
  assert.equal(firstResolved, false, 'duplicate ACK must not resolve another packet');
  acknowledge(0, 1, [1000000, 2000000, 3000000, 4000000]);
  assert.equal(await firstPromise, 1, 'first packet should resolve after its own ACK');
  assert.equal(observedNativeTimings.lockWaitMs, 1);
  assert.equal(observedNativeTimings.validationMs, 2);
  assert.equal(observedNativeTimings.muxerWriteMs, 3);
  assert.equal(observedNativeTimings.callbackMs, 4);

  const oversized = new Uint8Array(transport.maxOutstandingBytes + 1);
  await assert.rejects(transport.sendBatch(oversized, 1), /Batas paket binary outstanding/);
  const largePacket = new Uint8Array(transport.maxOutstandingBytes / 2 + 1);
  const largeView = new DataView(largePacket.buffer);
  largeView.setUint32(15, 0, true);
  const largeFirst = transport.sendBatch(largePacket, 1);
  await assert.rejects(transport.sendBatch(largePacket, 1), /Batas paket binary outstanding/);
  acknowledge(2);
  assert.equal(await largeFirst, 1, 'ACK should release byte capacity');

  const timedOut = transport.sendBatch(createRecordPacket(50000, false, [0, 0, 0, 1, 0x41]), 1);
  const timeout = [...timers.entries()].find(([, timer]) => timer.delay === 30000);
  assert.ok(timeout, 'packet ACK timeout should be scheduled');
  timers.delete(timeout[0]);
  timeout[1].callback();
  await assert.rejects(timedOut, /Timeout ACK paket binary 3/);
  acknowledge(3);

  autoAck = true;
  assert.equal(await transport.sendBatch(createRecordPacket(66667, false, [0, 0, 0, 1, 0x41]), 1), 1);
  autoAck = false;
  const badCount = transport.sendBatch(createRecordPacket(83333, false, [0, 0, 0, 1, 0x41]), 1);
  acknowledge(5, 2);
  await assert.rejects(badCount, /jumlah sample tidak cocok/);
  autoAck = true;
  assert.equal(await transport.sendBatch(createRecordPacket(100000, false, [0, 0, 0, 1, 0x41]), 1), 1);
  assert.deepEqual(received.map(packet => packet.sequence), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(received.slice(0, 2).map(packet => packet.timestamp), [0, 16667]);
  assert.equal(received[0].keyFrame, true);
  assert.equal(received[0].payload[4], 0x65);
  console.log('PASS: handshake, two-packet/byte backpressure, out-of-order and duplicate ACKs, timeout, and sequence order');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
