const test = require("node:test");
const assert = require("node:assert/strict");

test("worker package is named @mitosis/worker", () => {
  assert.equal(require("../package.json").name, "@mitosis/worker");
});
