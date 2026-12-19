const test = require("node:test");
const assert = require("node:assert/strict");
const { allocatePort } = require("../src/ports");

test("allocatePort skips busy ports", async () => {
  const busy = new Set([7101]);
  assert.equal(await allocatePort(7101, 6, async (p) => !busy.has(p), new Set()), 7102);
});

test("allocatePort skips ports already taken by this process", async () => {
  assert.equal(await allocatePort(7101, 6, async () => true, new Set([7101, 7102])), 7103);
});

test("allocatePort throws when the range is exhausted", async () => {
  await assert.rejects(allocatePort(7101, 3, async () => false, new Set()), (e) => e instanceof RangeError && /no free port in 7101\.\.7103/.test(e.message));
});

test("default isFree reports a listening port as busy", async () => {
  const net = require("node:net");
  const { isPortFree } = require("../src/ports");
  const srv = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const port = srv.address().port;
  assert.equal(await isPortFree(port), false);
  await new Promise((r) => srv.close(r));
  assert.equal(await isPortFree(port), true);
});
