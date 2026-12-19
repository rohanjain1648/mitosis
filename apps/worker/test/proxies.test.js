const test = require("node:test");
const assert = require("node:assert/strict");
const { makeProxies } = require("../src/proxies");

function copy(tag, calls) {
  return { Echo: { hit: async (x) => { calls.push(tag); return `${tag}:${x}`; }, never: () => new Promise(() => {}) } };
}

test("round-robin across copies", async () => {
  const calls = [];
  const loaded = { echo: { classes: ["Echo"], copies: [copy("a", calls), copy("b", calls), copy("c", calls)] } };
  const g = makeProxies(loaded, {});
  for (let i = 0; i < 6; i++) await g.Echo.hit(i);
  assert.deepEqual(calls.filter((t) => t === "a").length, 2);
  assert.deepEqual(calls.filter((t) => t === "b").length, 2);
  assert.deepEqual(calls.filter((t) => t === "c").length, 2);
});

test("records per-module timings", async () => {
  const timings = {};
  const g = makeProxies({ echo: { classes: ["Echo"], copies: [copy("a", [])] } }, timings);
  assert.equal(await g.Echo.hit(1), "a:1");
  await g.Echo.hit(2);
  assert.equal(timings.echo.length, 2);
  assert.ok(timings.echo.every((ms) => typeof ms === "number" && ms >= 0));
});

test("call times out", async () => {
  const g = makeProxies({ echo: { classes: ["Echo"], copies: [copy("a", [])] } }, {}, { callTimeoutMs: 50 });
  await assert.rejects(g.Echo.never(), /timeout/);
});

test("proxies expose static methods of Graft-style classes", async () => {
  class Scorer { static score(x) { return x * 2; } }
  const g = makeProxies({ s: { classes: ["Scorer"], copies: [{ Scorer }] } }, {});
  assert.equal(await g.Scorer.score(4), 8);
  assert.equal(g.Scorer.length, undefined);
});

test("a rejected call carries its module name", async () => {
  const failing = { Boom: { go: async () => { throw new Error("replica gone"); } } };
  const g = makeProxies({ fraud: { classes: ["Boom"], copies: [failing] } }, {});
  await assert.rejects(g.Boom.go(), (e) => e.mitosisModule === "fraud" && /replica gone/.test(e.message));
  const g2 = makeProxies({ pricing: { classes: ["Echo"], copies: [copy("a", [])] } }, {}, { callTimeoutMs: 20 });
  await assert.rejects(g2.Echo.never(), (e) => e.mitosisModule === "pricing");
});
