const test = require("node:test");
const assert = require("node:assert/strict");
const { Router } = require("../src/router");

const worker = (id) => ({ id, state: "ready", sent: [], send(m) { this.sent.push(m); } });

test("router round-robins across targets", () => {
  const r = new Router({});
  const a = worker(1), b = worker(2);
  r.setTargets([a, b]);
  for (let i = 0; i < 4; i++) assert.equal(r.dispatch({ id: i }, Date.now()), "sent");
  assert.equal(a.sent.length, 2);
  assert.equal(b.sent.length, 2);
  assert.deepEqual(Object.keys(a.sent[0]).sort(), ["id", "intendedAt", "order", "type"]);
  assert.equal(r.inflight(), 4);
  assert.equal(r.inflight(1), 2);
});

test("router sheds beyond maxInflight", () => {
  const r = new Router({ maxInflight: 10 });
  r.setTargets([worker(1)]);
  const out = [];
  for (let i = 0; i < 15; i++) out.push(r.dispatch({ id: i }, 0));
  assert.equal(out.filter((x) => x === "sent").length, 10);
  assert.equal(out.filter((x) => x === "shed").length, 5);
  assert.equal(r.shed, 5);
});

test("router sheds when no worker is ready", () => {
  const r = new Router({});
  assert.equal(r.dispatch({ id: 1 }, 0), "shed");
  r.setTargets([{ ...worker(1), state: "draining" }]);
  assert.equal(r.dispatch({ id: 2 }, 0), "shed");
});

test("onResult measures latency from intendedAt and clears inflight", () => {
  let now = 1000;
  const r = new Router({ now: () => now });
  r.setTargets([worker(1)]);
  r.dispatch({ id: 7 }, 990);
  now = 1042;
  const res = r.onResult(1, { type: "result", id: 7, ok: true, decision: "approved" });
  assert.equal(res.latencyMs, 52);
  assert.equal(res.decision, "approved");
  assert.equal(r.inflight(), 0);
});

test("dropWorker forgets and counts a worker's unanswered orders", () => {
  const r = new Router({});
  r.setTargets([worker(1), worker(2)]);
  for (let i = 0; i < 4; i++) r.dispatch({ id: i }, 0);
  assert.equal(r.dropWorker(1), 2);
  assert.equal(r.inflight(), 2);
  assert.equal(r.onResult(1, { id: 0 }), null);
});
