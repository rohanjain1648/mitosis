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

test("round-robin continues across per-order proxy sets", async () => {
  // The worker builds a fresh proxy set for every order; one call per order must still spread over copies.
  const calls = [];
  const loaded = { echo: { classes: ["Echo"], copies: [copy("a", calls), copy("b", calls), copy("c", calls)] } };
  for (let i = 0; i < 6; i++) await makeProxies(loaded, {}).Echo.hit(i);
  assert.deepEqual(calls, ["a", "b", "c", "a", "b", "c"]);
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

test("timings of synchronous (embedded-style) calls do not include calls queued ahead of them", async () => {
  const spin = (ms) => { const end = process.hrtime.bigint() + BigInt(ms * 1e6); while (process.hrtime.bigint() < end); };
  const timings = {};
  const g = makeProxies({ pricing: { classes: ["P"], copies: [{ P: { quote: async () => { spin(5); return 1; } } }], embedded: [true] } }, timings);
  await Promise.all([g.P.quote(), g.P.quote(), g.P.quote(), g.P.quote()]);
  assert.equal(timings.pricing.length, 4);
  assert.ok(Math.max(...timings.pricing) < 9, JSON.stringify(timings.pricing));
});

test("remote copies are timed until the call settles", async () => {
  const timings = {};
  const g = makeProxies({ fraud: { classes: ["F"], copies: [{ F: { score: () => new Promise((r) => setTimeout(() => r(0.1), 30)) } }], embedded: [false] } }, timings);
  await g.F.score();
  assert.ok(timings.fraud[0] >= 25, String(timings.fraud[0]));
});
