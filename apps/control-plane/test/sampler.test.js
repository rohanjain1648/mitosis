const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSamplerLine, parsePsLine, cpuPercent } = require("../src/sampler");

test("parseSamplerLine handles valid and invalid lines", () => {
  assert.deepEqual(parseSamplerLine('{"pid":1234,"cpuSeconds":12.5,"workingSet":104857600}'), { pid: 1234, cpuSeconds: 12.5, workingSet: 104857600 });
  assert.equal(parseSamplerLine(""), null);
  assert.equal(parseSamplerLine("not json"), null);
  assert.equal(parseSamplerLine('{"pid":"x","cpuSeconds":1,"workingSet":2}'), null);
  assert.equal(parseSamplerLine('{"pid":5,"cpuSeconds":1}'), null);
  assert.equal(parseSamplerLine("[1,2]"), null);
});

test("parsePsLine reads pid, cpu time and rss", () => {
  assert.deepEqual(parsePsLine("  4242  01:02:03  2048"), { pid: 4242, cpuSeconds: 3723, workingSet: 2048 * 1024 });
  assert.deepEqual(parsePsLine("7 1-00:00:01 10"), { pid: 7, cpuSeconds: 86401, workingSet: 10240 });
  assert.deepEqual(parsePsLine("9 00:05 1"), { pid: 9, cpuSeconds: 5, workingSet: 1024 });
  assert.equal(parsePsLine("garbage"), null);
});

test("cpuPercent: 0.5 s of CPU over 1000 ms on 12 cores ≈ 4.17", () => {
  const v = cpuPercent({ cpuSeconds: 10 }, { cpuSeconds: 10.5 }, 1000, 12);
  assert.ok(Math.abs(v - 4.1667) < 0.01, String(v));
  assert.equal(cpuPercent({ cpuSeconds: 10 }, { cpuSeconds: 9 }, 1000, 12), 0, "a restarted tree never reports negative cpu");
  assert.equal(cpuPercent({ cpuSeconds: 1 }, { cpuSeconds: 2 }, 0, 12), 0);
});
