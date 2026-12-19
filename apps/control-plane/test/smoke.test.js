const test = require("node:test");
const assert = require("node:assert/strict");

test("control-plane package is named mitosis-control-plane (Graftcode upload rejects scoped names)", () => {
  assert.equal(require("../package.json").name, "mitosis-control-plane");
});
