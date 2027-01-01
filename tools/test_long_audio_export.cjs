const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const listeners = {};
const audioFiles = {
  addEventListener(type, listener) {
    listeners["audioFiles:" + type] = listener;
  }
};
const audioTracks = {
  addEventListener(type, listener) {
    listeners["audioTracks:" + type] = listener;
  }
};
const elements = { audioFiles, audioTracks, audioCount: {}, audioStatus: {} };

class MockAudio {
  constructor() {
    this.duration = 1;
    this.paused = true;
  }
  addEventListener() {}
  pause() { this.paused = true; }
}

class MockAudioContext {
  constructor() { this.state = "running"; }
  async decodeAudioData() {
    return {
      duration: 1,
      numberOfChannels: 2,
      getChannelData: () => new Float32Array(1)
    };
  }
  async close() { this.state = "closed"; }
}

class MockOfflineAudioContext {
  constructor(channels, length, sampleRate) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.destination = {};
  }
  createBufferSource() {
    return { connect: node => node, start() {}, stop() {} };
  }
  createGain() {
    return {
      gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
      connect: node => node
    };
  }
  async startRendering() {
    const channels = Array.from({ length: this.numberOfChannels },
      () => new Float32Array(this.length));
    return {
      numberOfChannels: this.numberOfChannels,
      getChannelData: channel => channels[channel]
    };
  }
}

const window = {};
const context = {
  Audio: MockAudio,
  AudioContext: MockAudioContext,
  OfflineAudioContext: MockOfflineAudioContext,
  URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
  document: {
    getElementById: id => elements[id] || (elements[id] = {})
  },
  window
};
vm.runInNewContext(
  fs.readFileSync("app/src/main/assets/web/engine/audio-engine.js", "utf8"),
  context,
  { filename: "audio-engine.js" }
);

listeners["audioFiles:change"]({
  target: {
    files: [{ name: "tone.wav", arrayBuffer: async () => new ArrayBuffer(8) }],
    value: ""
  }
});

async function main() {
  const sampleRate = 44100;
  for (const seconds of [60, 120, 180, 300, 600]) {
    const expectedFrames = Math.ceil(seconds * sampleRate);
    let totalBytes = 0;
    let maxChunkBytes = 0;
    let header = null;
    const result = await window.MotionAudio.exportWav(seconds, sampleRate,
      async (chunk, renderedFrames, totalFrames) => {
        totalBytes += chunk.length;
        maxChunkBytes = Math.max(maxChunkBytes, chunk.length);
        if (renderedFrames === 0) {
          header = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          assert.equal(header.getUint32(24, true), sampleRate);
          assert.equal(header.getUint16(22, true), 2);
          assert.equal(header.getUint16(34, true), 16);
          assert.equal(totalFrames, expectedFrames);
        }
      });

    assert.equal(result.frames, expectedFrames, `${seconds}s frame count`);
    assert.equal(result.dataBytes, expectedFrames * 4, `${seconds}s PCM byte count`);
    assert.equal(totalBytes, 44 + expectedFrames * 4, `${seconds}s WAV byte count`);
    assert.ok(maxChunkBytes <= sampleRate * 5 * 4, `${seconds}s bounded chunk size`);
    assert.ok(header, `${seconds}s WAV header`);
    assert.equal(header.getUint32(40, true), expectedFrames * 4);
  }

  await assert.rejects(
    window.MotionAudio.exportWav(7 * 60 * 60, sampleRate, async () => {}),
    /WAV PCM stereo 16-bit/
  );
  console.log("Long audio export durations and WAV bounds passed.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
