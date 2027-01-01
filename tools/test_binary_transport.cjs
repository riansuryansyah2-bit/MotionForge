const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const modulePath = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web', 'engine', 'binary-transport.js');
const source = fs.readFileSync(modulePath, 'utf8');
const listeners = new Map();
const fakeWindow = {
  addEventListener(name, callback) { listeners.set(name, callback); }
};
vm.runInNewContext(source, { window: fakeWindow, setTimeout, clearTimeout, Map, Promise, Uint8Array, DataView });

const transport = fakeWindow.MotionForgeBinaryTransport;
assert.ok(transport, 'transport module should expose its API');

const received = [];
const transfers = [];
let autoAck = true;
let pendingPortMessage = null;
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
    else pendingPortMessage = { sequence, count };
  }
};

listeners.get('message')({ data: 'MOTIONFORGE_BINARY_V1', ports: [port] });

function createRecordPacket(timestamp, keyFrame, payload) {
  const packet = new Uint8Array(6 + 13 + payload.length);
  const view = new DataView(packet.buffer);
  // The transport module fills packet sequence and sample count in bytes 0..5.
  view.setBigUint64(6, BigInt(timestamp), true);
  packet[14] = keyFrame ? 1 : 0;
  view.setUint32(15, payload.length, true);
  packet.set(payload, 19);
  return packet;
}

(async () => {
  assert.equal(await transport.waitUntilReady(500), true, 'READY handshake should complete');
  transport.reset();

  autoAck = false;
  const firstPromise = transport.sendBatch(createRecordPacket(0, true, [0, 0, 0, 1, 0x65]), 1);
  await assert.rejects(
    transport.sendBatch(createRecordPacket(1, false, [0, 0, 0, 1, 0x41]), 1),
    /menunggu ACK/
  );
  assert.equal(received.length, 1, 'backpressure should prevent a second in-flight packet');
  assert.deepEqual(transfers[0].length, 1, 'ArrayBuffer should be transferred, not copied as Base64');
  assert.deepEqual(pendingPortMessage, { sequence: 0, count: 1 });
  port.onmessage({ data: 'ACK|0|1' });
  assert.equal(await firstPromise, 1, 'first packet should resolve after ACK');

  autoAck = true;
  assert.equal(await transport.sendBatch(createRecordPacket(33333, false, [0, 0, 0, 1, 0x41, 0x22]), 1), 1);
  assert.deepEqual(received, [
    { sequence: 0, count: 1, timestamp: 0, keyFrame: true, payload: [0, 0, 0, 1, 0x65] },
    { sequence: 1, count: 1, timestamp: 33333, keyFrame: false, payload: [0, 0, 0, 1, 0x41, 0x22] }
  ]);
  assert.ok(transfers.every(items => items.length === 1), 'every packet should use a transferable ArrayBuffer');
  console.log('PASS: handshake, transferable ArrayBuffer, packet fields, ACK count, sequence order, and one-packet backpressure');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
