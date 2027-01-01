const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const appSource = fs.readFileSync("app/src/main/assets/web/app.js", "utf8");
const helper = appSource.match(/  function frameCountFor\(seconds, rate\) \{[\s\S]*?\n  \}/);
assert.ok(helper, "frameCountFor helper exists");

const context = {};
vm.runInNewContext(helper[0] + "\nglobalThis.frameCountFor = frameCountFor;", context);

for (const seconds of [60, 120, 180, 300, 600]) {
  for (const fps of [24, 30, 48, 60]) {
    const count = context.frameCountFor(seconds, fps);
    assert.equal(count, seconds * fps, `${seconds}s at ${fps} FPS`);
    let previousTimestamp = -1;
    for (let frame = 0; frame < count; frame++) {
      const timestamp = Math.round(frame * 1_000_000 / fps);
      assert.ok(Number.isSafeInteger(timestamp));
      assert.ok(timestamp > previousTimestamp, `${seconds}s at ${fps} FPS has unique timestamps`);
      previousTimestamp = timestamp;
    }
  }
}

assert.equal(context.frameCountFor(1.01, 30), 31);
assert.throws(() => context.frameCountFor(Number.MAX_VALUE, 60), /terlalu besar/);
console.log("Frame counts and unique timestamps passed for 60, 120, 180, 300, and 600 seconds.");
